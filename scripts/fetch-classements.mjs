// Robot hebdomadaire : relève les classements FFE (https://www.ffescrime.fr/classements/)
// pour les tireurs du club et écrit classements.json (+ classements-rapport.json de diagnostic).
import * as cheerio from 'cheerio';
import fs from 'node:fs';

const START = 'https://www.ffescrime.fr/classements/';
const HOST = new URL(START).host;
const CLUB = new RegExp(process.env.CLUB_RE || 'biarritz', 'i');
const MAX_PAGES = +(process.env.MAX_PAGES || 800);
const OUT = 'classements.json', REP = 'classements-rapport.json';

const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const tkey = s => norm(s).split(' ').sort().join(' ');
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(url, init = {}) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept-Language': 'fr-FR,fr;q=0.9', 'Accept': 'text/html,application/xhtml+xml' }, redirect: 'follow' });
      if (!r.ok) { if (r.status === 404) return null; throw new Error('HTTP ' + r.status); }
      return await r.text();
    } catch (e) { if (i === 2) { report.errors.push(url + ' : ' + e.message); return null; } await sleep(1500); }
  }
}

const report = { date: new Date().toISOString(), pages: 0, pagesAvecTableau: 0, lignesClub: 0, errors: [], listes: [], exemplesEntetes: [], echantillons: [], htmlAutour: [], formulaire: [], clubDansHtml: 0, fichesTrouvees: 0 };

function scopeOf(t) {
  const n = norm(t);
  if (/international|europ|monde|coupe du monde/.test(n)) return 'international';
  if (/departement|\bcd ?\d{2}\b/.test(n)) return 'departemental';
  if (/region|ligue|zone|nouvelle aquitaine|aquitaine|\bcr\b/.test(n)) return 'regional';
  return 'national';
}
function armeOf(t) { const n = norm(t); return /sabre/.test(n) ? 'Sabre' : /epee/.test(n) ? 'Épée' : /fleuret/.test(n) ? 'Fleuret' : ''; }
function catOf(t) { const m = norm(t).match(/\b(m ?9|m ?11|m ?13|m ?15|m ?17|m ?20|senior|v ?[1-4]|vet\w*)\b/); return m ? m[1].replace(/\s/g, '').toUpperCase() : ''; }
function sexeOf(t) { const n = norm(t); return /dames?|femme|feminin|\bf\b/.test(n) ? 'Femme' : /hommes?|messieurs|masculin|\bm\b/.test(n) ? 'Homme' : ''; }


// Plan B : le classement n'est pas un <table> (div/li…) → on part de la cellule « club » et on remonte à la ligne.
function parseGeneric($) {
  const out = [], done = new Set();
  $('*').filter((_, el) => $(el).children().length === 0 && CLUB.test($(el).text())).each((_, el) => {
    let row = $(el), ok = false;
    for (let i = 0; i < 5; i++) {
      const p = row.parent(); if (!p.length) break; row = p;
      const t = clean(row.text());
      if (t.length > 300) break;
      const kids = row.children().toArray().map(c => clean($(c).text()));
      if (kids.length >= 3 && kids.some(c => /^\d{1,5}$/.test(c))) { ok = true; break; }
    }
    if (!ok) return;
    const txt = clean(row.text()); if (done.has(txt)) return; done.add(txt);
    const cells = row.children().toArray().map(c => clean($(c).text())).filter(Boolean);
    const ic = cells.findIndex(c => CLUB.test(c));
    const rang = parseInt(cells.find(c => /^\d+$/.test(c)), 10);
    const pts = [...cells].reverse().find(c => /^[\d\s.,]+$/.test(c) && c !== String(rang));
    const nom = cells.slice(0, ic < 0 ? cells.length : ic).filter(c => /[A-Za-zÀ-ÿ]/.test(c)).join(' ');
    if (!nom || !rang) return;
    out.push({ nom, club: cells[ic], rang, points: pts == null ? null : parseFloat(pts.replace(/\s/g, '').replace(',', '.')) });
  });
  return out;
}

// Structure réelle du site FFE : .section__table-row > .row__title > ul > li (Rang, Nom, Prénom, Club, Points)
function parseRows($) {
  const head = $('.section__table-head ul li').toArray().map(l => norm($(l).text()));
  const ix = (re, d) => { const i = head.findIndex(h => re.test(h)); return i >= 0 ? i : d; };
  const iR = ix(/^rang/, 0), iN = ix(/^nom/, 1), iP = ix(/^prenom/, 2), iC = ix(/^club/, 3), iPt = ix(/^point/, 4);
  const all = [], found = [];
  $('.section__table-row').each((_, r) => {
    const li = $(r).find('.row__title ul > li').toArray().map(l => { const c = $(l).clone(); c.find('span').remove(); return clean(c.text()); });
    if (li.length < 4) return;
    const rang = parseInt(li[iR], 10); if (!rang) return;
    all.push(rang);
    if (!CLUB.test(li[iC] || '')) return;
    const pts = parseFloat(String(li[iPt] || '').replace(/\s/g, '').replace(',', '.'));
    found.push({ nom: clean((li[iN] || '') + ' ' + (li[iP] || '')), club: li[iC], tir: $(r).find('ul[data-tir]').first().attr('data-tir') || '', rang, points: isNaN(pts) ? null : pts });
  });
  return { nrows: all.length, found };
}

function parsePage(html, url) {
  const $ = cheerio.load(html);
  const title = clean($('h1').first().text()) || clean($('title').text());
  const pr = parseRows($), found = pr.found.slice();
  $('table').each((_, tb) => {
    const rows = $(tb).find('tr').toArray().map(tr => $(tr).children('th,td').toArray().map(c => clean($(c).text())));
    if (rows.length < 2) return;
    report.pagesAvecTableau++;
    const hi = rows.findIndex(r => r.some(c => /club|nom|tireur/i.test(c)));
    const head = hi >= 0 ? rows[hi] : [];
    if (report.exemplesEntetes.length < 8 && head.length) report.exemplesEntetes.push({ url, title, head });
    const col = re => head.findIndex(c => re.test(norm(c)));
    let cRang = col(/^(rang|cl|clt|place|classement|n)$|^cl\b/), cNom = col(/^nom$|^nom |tireur|escrimeur/), cPre = col(/^prenom/), cClub = col(/club|structure/), cPts = col(/point|pts/);
    if (cRang < 0) cRang = 0;
    for (const r of rows.slice(hi + 1)) {
      if (!r.some(c => CLUB.test(c))) continue;
      let club = cClub >= 0 ? r[cClub] : r.find(c => CLUB.test(c));
      let nom = cNom >= 0 ? r[cNom] : r.filter(c => /[a-zA-ZÀ-ÿ]{2}/.test(c) && !CLUB.test(c) && !/^\d/.test(c)).sort((a, b) => b.length - a.length)[0];
      const rang = parseInt(String(r[cRang]).replace(/[^\d]/g, ''), 10);
      let pts = cPts >= 0 ? r[cPts] : [...r].reverse().find(c => /^\d+([.,]\d+)?$/.test(c));
      pts = pts == null ? null : parseFloat(String(pts).replace(',', '.'));
      if (nom && cPre >= 0 && r[cPre]) nom = nom + ' ' + r[cPre];
      if (!nom || !rang) continue;
      found.push({ nom, club, rang, points: isNaN(pts) ? null : pts });
    }
  });
  if (!found.length) found.push(...parseGeneric($));
  return { title, found, nrows: pr.nrows, $ };
}

const stats = { fiches: 0, fichesVides: 0, lignesMax: 0, all: new Map(), nat: new Map() };
const seen = new Set(), queue = [[START, 0]], entries = [];
while (queue.length && seen.size < MAX_PAGES) {
  const [url, depth] = queue.shift();
  if (seen.has(url)) continue; seen.add(url);
  const html = await get(url); if (!html) continue;
  report.pages++;
  if (report.echantillons.length < 4 && (url === START || /fiche-classements/.test(url))) { const $d = cheerio.load(html); report.echantillons.push({ url, longueur: html.length, titre: clean($d('title').text()), tables: $d('table').length, liensFiche: (html.match(/fiche-classements\/\d+/g) || []).length, debut: clean($d('body').text()).slice(0, 300) }); }
  const pg = parsePage(html, url), title = pg.title, found = pg.found;
  if (/fiche-classements\/\d+/.test(url)) {
    // filtre club du site : on redemande la liste filtrée sur Biarritz (au cas où la page ne livre qu'une partie des lignes)
    const opt = pg.$('option').filter((_, o) => CLUB.test(pg.$(o).text())).first();
    if (opt.length) {
      const sel = opt.closest('select'), form = sel.closest('form'), name = sel.attr('name'), val = opt.attr('value');
      const method = (form.attr('method') || 'get').toUpperCase();
      let fu = new URL(form.attr('action') || url, url); let fr = null;
      if (method === 'GET') { fu.searchParams.set(name, val); fr = await get(fu.href); }
      else fr = await get(fu.href, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ [name]: val }).toString() });
      const f2 = fr ? parseRows(cheerio.load(fr)) : { nrows: 0, found: [] };
      const have = new Set(found.map(f => f.rang + '|' + tkey(f.nom)));
      for (const f of f2.found) if (!have.has(f.rang + '|' + tkey(f.nom))) found.push(f);
      if (report.formulaire.length < 4) report.formulaire.push({ url, method, action: form.attr('action') || '', champ: name, valeur: val, lignesSansFiltre: pg.nrows, lignesAvecFiltre: f2.nrows, clubSansFiltre: pg.found.length, clubAvecFiltre: f2.found.length });
    }
  }
  if (/fiche-classements\/\d+/.test(url)) {
    const ids = new Set(); pg.$('.section__table-row ul[data-tir]').each((_, u) => ids.add(pg.$(u).attr('data-tir')));
    stats.fiches++; if (!ids.size) stats.fichesVides++;
    const nat = /national/i.test(title);
    for (const id of ids) { stats.all.set(id, (stats.all.get(id) || 0) + 1); if (nat) stats.nat.set(id, (stats.nat.get(id) || 0) + 1); }
    stats.lignesMax = Math.max(stats.lignesMax, pg.nrows);
  }
  if (/fiche-classements/.test(url)) {
    const m = html.search(CLUB);
    if (m >= 0) report.clubDansHtml++;
    if (report.htmlAutour.length < 3 && (m >= 0 || report.htmlAutour.length < 1)) { const r0 = html.indexOf('section__table-rows'), i = r0 >= 0 ? r0 : (m >= 0 ? m : 0); report.htmlAutour.push({ url, trouveClub: m >= 0, extrait: html.slice(Math.max(0, i - 200), i + 1200) }); }
  }
  if (found.length) {
    const liste = { url, title, scope: scopeOf(title + ' ' + url), arme: armeOf(title + ' ' + url), cat: catOf(title), sexe: sexeOf(title) };
    report.listes.push({ ...liste, lignes: found.length });
    for (const f of found) { entries.push({ ...liste, ...f, tkey: tkey(f.nom) }); report.lignesClub++; }
  }
  if (depth < 2) {
    const $ = cheerio.load(html);
    $('a[href]').each((_, a) => {
      let h; try { h = new URL($(a).attr('href'), url); } catch { return; }
      h.hash = '';
      if (h.host !== HOST || /\.(pdf|jpe?g|png|zip|xlsx?)$/i.test(h.pathname)) return;
      const okFiche = /\/fiche-classements\/\d+/.test(h.pathname), okListe = h.pathname.replace(/\/$/, '') === new URL(START).pathname.replace(/\/$/, '');
      if (!okFiche && !okListe) return;
      if (okFiche) { report.fichesTrouvees++; h.pathname = h.pathname.replace(/\/$/, ''); h.search = ''; }
      if (!seen.has(h.href)) queue.push([h.href, depth + 1]);
    });
  }
  await sleep(150);
}

// statistiques : combien de tireurs ont 1, 2, 3… classements (identifiant FFE du tireur)
const distrib = m => { const d = {}; for (const n of m.values()) d[n] = (d[n] || 0) + 1; return Object.fromEntries(Object.entries(d).sort((a, b) => a[0] - b[0])); };
fs.writeFileSync('stats-ffe.json', JSON.stringify({ date: new Date().toISOString().slice(0, 10), fichesLues: stats.fiches, fichesSansLigne: stats.fichesVides, plusLongueListe: stats.lignesMax,
  tousClassements: { tireurs: stats.all.size, parNombreDeClassements: distrib(stats.all) },
  classementsNationauxSeulement: { tireurs: stats.nat.size, parNombreDeClassements: distrib(stats.nat) } }, null, 1));

// historique : on reprend l'ancien fichier
let old = { entries: [] };
try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch {}
const today = new Date().toISOString().slice(0, 10);
const oldBy = new Map(old.entries.map(e => [e.tkey + '|' + e.url, e]));
for (const e of entries) {
  const o = oldBy.get(e.tkey + '|' + e.url);
  const hist = (o && o.hist) ? o.hist.slice() : [];
  if (!hist.length || hist[hist.length - 1].rang !== e.rang || hist[hist.length - 1].points !== e.points) hist.push({ d: today, rang: e.rang, points: e.points });
  e.hist = hist.slice(-60);
}
// si la page est inaccessible (aucune ligne trouvée), on garde l'ancien fichier plutôt que de tout effacer
const result = entries.length ? { updated: today, entries } : { ...old, note: 'Aucune ligne trouvée le ' + today + ' — données précédentes conservées' };
fs.writeFileSync(OUT, JSON.stringify(result, null, 1));
fs.writeFileSync(REP, JSON.stringify(report, null, 1));
console.log(`Pages: ${report.pages} · listes avec le club: ${report.listes.length} · lignes: ${report.lignesClub} · erreurs: ${report.errors.length}`);
