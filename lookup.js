// Card lookup against TCGdex (free, no key). Works in the browser and in Node 18+.
const API = 'https://api.tcgdex.net/v2/en';

let setsPromise = null;
async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// All real-card sets (Pokémon TCG Pocket digital sets left out).
export function loadSets() {
  if (!setsPromise) {
    setsPromise = Promise.all([getJSON(API + '/sets'), getJSON(API + '/series/tcgp').catch(() => ({ sets: [] }))])
      .then(([sets, pocket]) => {
        const skip = new Set((pocket.sets || []).map(s => s.id));
        return sets.filter(s => !skip.has(s.id));
      })
      .catch(e => { setsPromise = null; throw e; });
  }
  return setsPromise;
}

// Pull every "125/197"-style number (or a promo code like "SWSH050") out of OCR text.
export function parseNumbers(text) {
  const t = String(text || '').toUpperCase().replace(/[|Il]/g, '1').replace(/O(?=\d)/g, '0').replace(/(\d)O/g, '$10');
  const out = [], seen = new Set();
  const push = (num, total, promo) => { const k = num + '/' + total; if (!seen.has(k)) { seen.add(k); out.push({ num, total, promo }); } };
  for (const m of t.matchAll(/([A-Z]{0,3}\d{1,7})\s*\/\s*([A-Z]{0,3}\d{2,4})/g)) {
    const d = m[1].replace(/\D/g, ''), pre = m[1].replace(/\d/g, '');
    // A star or dot after the number often reads as an extra digit ("197*" -> "1979"): keep the first 3.
    const tot = m[2].replace(/\D/g, ''), tpre = m[2].replace(/\d/g, '');
    // A star or dot next to the total often reads as an extra digit ("185" -> "1785"): try it with each digit removed.
    const totals = tot.length === 4 ? [...new Set([0, 1, 2, 3].map(i => tot.slice(0, i) + tot.slice(i + 1)))].map(x => tpre + x) : [m[2]];
    for (const total of totals) {
    // OCR often glues nearby digits on the front ("1999" + "4/102" -> "19994/102"): try the last 1-3 digits too.
    if (d.length <= 3) push(pre + d, total);
    else for (const k of [3, 2, 1]) push(pre + d.slice(-k), total);
    }
  }
  // Slash not read at all ("125 197"): try neighbouring numbers, lowest priority.
  if (!out.length) {
    const nums = t.match(/\d+/g) || [];
    for (let i = 0; i + 1 < nums.length; i++) {
      const a = nums[i], b = nums[i + 1];
      if (a.length <= 3 && b.length >= 2 && b.length <= 3 && +a > 0 && +b >= 20 && +a <= +b + 120) push(a, b);
    }
  }
  for (const p of t.matchAll(/\b(SWSH|SVP|SV|SM|XY|BW|DP|HGSS)\s?(\d{2,3})\b/g)) push(p[1] + p[2], null, p[1]);
  return out;
}
export const parseNumber = text => parseNumbers(text)[0] || null;

const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
// Similarity 0..1 between OCR'd name text and a card name (bigram overlap).
export function nameScore(ocr, name) {
  const a = norm(ocr), b = norm(name);
  if (!a || !b) return 0;
  if (a.includes(b)) return 1;
  const grams = s => { const g = new Map(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); g.set(k, (g.get(k) || 0) + 1); } return g; };
  const A = grams(a), B = grams(b);
  let hit = 0, tot = 0;
  for (const [k, n] of B) { tot += n; hit += Math.min(n, A.get(k) || 0); }
  return tot ? hit / tot : 0;
}

async function cardIn(setId, num) {
  // Sets store numbers either padded ("009") or not ("44"), so try both spellings.
  const plain = num.replace(/^([A-Z]*)0+(?=\d)/, '$1');
  for (const n of plain === num ? [num] : [plain, num]) {
    try { return await getJSON(`${API}/sets/${encodeURIComponent(setId)}/${encodeURIComponent(n)}`); } catch {}
  }
  return null;
}
export async function getCard(id) { return getJSON(`${API}/cards/${encodeURIComponent(id)}`); }

// Find candidate cards from an OCR result. Returns best-first list of full card objects.
export async function findCards(found, nameText = '') {
  const list = (Array.isArray(found) ? found : [found]).slice(0, 6);
  const per = await Promise.all(list.map(one => findOne(one, '').catch(() => [])));
  // Nothing matched by set size: last try by the number plus the name read at the top.
  if (!per.flat().length && bestWord(nameText).length >= 4) {
    const n = list[0].num.replace(/^0+(?=\d)/, '');
    const brief = await getJSON(`${API}/cards?localId=${encodeURIComponent(n)}&name=${encodeURIComponent(bestWord(nameText))}`).catch(() => []);
    const ok = brief.filter(c => !/\/tcgp\//.test(c.image || '')).slice(0, 6);
    per.push((await Promise.all(ok.map(c => getCard(c.id).catch(() => null)))).filter(Boolean));
  }
  const seen = new Set(), all = [];
  per.flat().forEach(c => { if (!seen.has(c.id)) { seen.add(c.id); all.push(c); } });
  if (nameText) {
    const order = new Map(all.map((c, i) => [c.id, i]));
    all.sort((x, y) => (nameScore(nameText, y.name) - nameScore(nameText, x.name)) || (order.get(x.id) - order.get(y.id)));
  }
  return all;
}
async function findOne({ num, total, promo }, nameText) {
  const sets = await loadSets();
  let cands = [];
  if (total) {
    const t = parseInt(total.replace(/\D/g, ''), 10);
    const pool = sets.filter(s => s.cardCount && (s.cardCount.official === t));
    if (parseInt(num, 10) > t + 120 || parseInt(num, 10) === 0) return [];
    const found = await Promise.all(pool.slice(0, 12).map(s => cardIn(s.id, num)));
    cands = found.filter(Boolean);
  }
  if (!cands.length && num && (promo || !total)) {
    // Promo or unknown set size: search by number, then by name.
    const n = num.replace(/^0+(?=\d)/, '');
    const q = nameText && norm(nameText).length >= 3 ? `&name=${encodeURIComponent(bestWord(nameText))}` : '';
    const brief = await getJSON(`${API}/cards?localId=${encodeURIComponent(promo ? num : n)}${q}`).catch(() => []);
    const ok = brief.filter(c => !/\/tcgp\//.test(c.image || '')).slice(0, 8);
    cands = (await Promise.all(ok.map(c => getCard(c.id).catch(() => null)))).filter(Boolean);
  }
  if (nameText) cands.sort((x, y) => nameScore(nameText, y.name) - nameScore(nameText, x.name));
  return cands;
}

function bestWord(text) {
  const words = String(text).split(/[^A-Za-zÀ-ÿ'.-]+/).filter(w => w.length >= 3);
  return words.sort((a, b) => b.length - a.length)[0] || '';
}

// Manual search by typed name (and optional number).
export async function searchByName(name, number = '') {
  const n = String(number).split('/')[0].trim().replace(/^0+(?=\d)/, '');
  const brief = await getJSON(`${API}/cards?name=${encodeURIComponent(name)}${n ? '&localId=' + encodeURIComponent(n) : ''}`).catch(() => []);
  return brief.filter(c => !/\/tcgp\//.test(c.image || '')).slice(0, 30);
}

const ORDER = ['normal', 'holofoil', 'reverse-holofoil', '1st-edition-holofoil', '1st-edition', 'unlimited-holofoil', 'unlimited'];
const rank = k => { const i = ORDER.indexOf(k); return i < 0 ? 99 : i; };
const LABELS = { normal: 'Normal', holofoil: 'Holo', 'reverse-holofoil': 'Reverse Holo', '1st-edition': '1st Edition', '1st-edition-holofoil': '1st Edition Holo', unlimited: 'Unlimited', 'unlimited-holofoil': 'Unlimited Holo' };
// TCGplayer prices per printing, in USD.
export function pricesOf(card) {
  const tp = card && card.pricing && card.pricing.tcgplayer;
  if (!tp) return [];
  return Object.entries(tp)
    .filter(([k, v]) => v && typeof v === 'object')
    .map(([k, v]) => ({ key: k, label: LABELS[k] || k.replace(/-/g, ' '), market: v.marketPrice ?? v.midPrice ?? null, low: v.lowPrice ?? null, high: v.highPrice ?? null, productId: v.productId ?? null }))
    .sort((a, b) => rank(a.key) - rank(b.key));
}
export const tcgUrl = (card, p) => p && p.productId ? `https://www.tcgplayer.com/product/${p.productId}` :
  `https://www.tcgplayer.com/search/pokemon/product?productLineName=pokemon&q=${encodeURIComponent(card.name)}&view=grid`;
export const imgUrl = (card, q = 'high') => card && card.image ? `${card.image}/${q}.webp` : '';
