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

// Pull "125/197" or a promo code like "SWSH050" / "SVP 049" out of OCR text.
export function parseNumber(text) {
  const t = String(text || '').toUpperCase().replace(/[|Il]/g, '1').replace(/[Oo](?=\d)|(?<=\d)[Oo]/g, '0');
  const m = t.match(/(?<![\d])([A-Z]{0,3}\d{1,3})\s*\/\s*([A-Z]{0,3}\d{2,3})(?!\d)/);
  if (m) return { num: m[1], total: m[2] };
  const p = t.match(/\b(SWSH|SVP|SV|SM|XY|BW|DP|HGSS)\s?(\d{2,3})\b/);
  if (p) return { num: p[1] + p[2], total: null, promo: p[1] };
  return null;
}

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
  try { return await getJSON(`${API}/sets/${encodeURIComponent(setId)}/${encodeURIComponent(num)}`); }
  catch { return null; }
}
export async function getCard(id) { return getJSON(`${API}/cards/${encodeURIComponent(id)}`); }

// Find candidate cards from an OCR result. Returns best-first list of full card objects.
export async function findCards({ num, total, promo }, nameText = '') {
  const sets = await loadSets();
  let cands = [];
  if (total) {
    const t = parseInt(total.replace(/\D/g, ''), 10);
    const pool = sets.filter(s => s.cardCount && (s.cardCount.official === t));
    const found = await Promise.all(pool.slice(0, 12).map(s => cardIn(s.id, num)));
    cands = found.filter(Boolean);
  }
  if (!cands.length && num) {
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
