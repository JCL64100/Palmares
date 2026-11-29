// Robot hebdomadaire : relève les classements FFE (https://www.ffescrime.fr/classements/)
// pour les tireurs du club et écrit classements.json (+ classements-rapport.json de diagnostic).
import * as cheerio from 'cheerio';
import fs from 'node:fs';

const START = 'https://www.ffescrime.fr/classements/';
const HOST = new URL(START).host;
const CLUB = new RegExp(process.env.CLUB_RE || 'biarritz', 'i');
const MAX_PAGES = +(process.env.MAX_PAGES || 500);
const OUT = 'classements.json', REP = 'classements-rapport.json';

const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const tkey = s => norm(s).split(' ').sort().join(' ');
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(url) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept-Language': 'fr-FR,fr;q=0.9', 'Accept': 'text/html,application/xhtml+xml' }, redirect: 'follow' });
      if (!r.ok) { if (r.status === 404) return null; throw new Error('HTTP ' + r.status); }
      return await r.text();
    } catch (e) { if (i === 2) { report.errors.push(url + ' : ' + e.message); return null; } await sleep(1500); }
  }
}

const report = { date: new Date().toISOString(), pages: 0, pagesAvecTableau: 0, lignesClub: 0, errors: [], listes: [], exemplesEntetes: [], echantillons: [], fichesTrouvees: 0 };

function scopeOf(t) {
  const n = norm(t);
  if (/international|europ|monde|coupe du monde/.test(n)) return 'international';
  if (/departement|\bcd ?\d{2}\b/.test(n)) return 'departemental';
  if (/region|ligue|zone|nouvelle aquitaine|aquitaine|\bcr\b/.test(n)) return 'regional';
  return 'national';
}
function armeOf(t) { const n = norm(t); return /sabre/.test(n) ? 'Sabre' : /epee/.test(n) ? 'Épée' : /fleuret/.test(n) ? 'Fleuret' : ''; }
function catOf(t) { const m = norm(t).match(/\b(m ?9|m ?11|m ?13|m ?15|m ?17|m ?20|senior|v ?[1-4]|vet\w*)\b/); return m ? m[1].replace(/\s/g, '').toUpperCase() : ''; }
function sexeOf(t) { const n = norm(t); return /dames|femme|feminin|\bf\b/.test(n) ? 'Femme' : /hommes?|messieurs|masculin|\bm\b/.test(n) ? 'Homme' : ''; }

function parsePage(html, url) {
  const $ = cheerio.load(html);
  const title = clean($('h1').first().text()) || clean($('title').text());
  const found = [];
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
  return { title, found };
}

const seen = new Set(), queue = [[START, 0]], entries = [];
while (queue.length && seen.size < MAX_PAGES) {
  const [url, depth] = queue.shift();
  if (seen.has(url)) continue; seen.add(url);
  const html = await get(url); if (!html) continue;
  report.pages++;
  if (report.echantillons.length < 4 && (url === START || /fiche-classements/.test(url))) { const $d = cheerio.load(html); report.echantillons.push({ url, longueur: html.length, titre: clean($d('title').text()), tables: $d('table').length, liensFiche: (html.match(/fiche-classements\/\d+/g) || []).length, debut: clean($d('body').text()).slice(0, 300) }); }
  const { title, found } = parsePage(html, url);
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
      if (okFiche) report.fichesTrouvees++;
      if (!seen.has(h.href)) queue.push([h.href, depth + 1]);
    });
  }
  await sleep(300);
}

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
