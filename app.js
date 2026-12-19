import { parseNumbers, findCards, nameScore, searchByName, getCard, pricesOf, tcgUrl, imgUrl, loadSets } from './lookup.js?v=3';

const DEBUG = /[?&]debug/.test(location.search);
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => n == null || isNaN(n) ? '—' : '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

/* ---------------- storage ---------------- */
const KEY = 'cardscan.cards.v1', TKEY = 'cardscan.totals.v1';
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
let cards = load(KEY, []), totals = load(TKEY, []);
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(cards)); } catch { toast('Phone storage is full, could not save.'); }
  const t = Math.round(cards.reduce((a, c) => a + (c.price || 0) * c.qty, 0) * 100) / 100;
  totals = totals.filter(x => x.d !== today()).concat({ d: today(), v: t }).slice(-365);
  try { localStorage.setItem(TKEY, JSON.stringify(totals)); } catch {}
  renderList(); renderTotal();
}

/* ---------------- ui helpers ---------------- */
let toastT;
function toast(msg, undo) {
  clearTimeout(toastT);
  $('toast').innerHTML = `<span>${esc(msg)}</span>${undo ? '<button id="undoBtn">Undo</button>' : ''}`;
  if (undo) $('undoBtn').onclick = () => { undo(); $('toast').innerHTML = ''; };
  toastT = setTimeout(() => $('toast').innerHTML = '', undo ? 6000 : 2500);
}
function tab(t) {
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-current', b.dataset.tab === t));
  for (const k of ['scan', 'col', 'find']) $('v-' + k).hidden = k !== t;
  if (t !== 'scan') { $('result').hidden = true; } else if (current) $('result').hidden = false;
  paused = t !== 'scan';
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => tab(b.dataset.tab));

let actx;
function beep() {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = 1320; g.gain.value = 0.08; o.connect(g); g.connect(actx.destination);
    o.start(); o.stop(actx.currentTime + 0.09);
  } catch {}
}

/* ---------------- camera + auto scan ---------------- */
const video = $('video'), guide = $('guide');
const small = document.createElement('canvas'); small.width = 32; small.height = 45;
const sctx = small.getContext('2d', { willReadFrequently: true });
let prev = null, steady = 0, busy = false, paused = false, needMove = false, fails = 0, worker = null, running = false;
const hint = t => { $('hint').textContent = t; };

$('startCam').onclick = async () => {
  beep();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } } });
    video.srcObject = stream; await video.play();
    $('startCam').hidden = true;
    hint('Loading the card reader…');
    loadSets().catch(() => {});
    await ensureWorker();
    $('shutter').hidden = false;
    hint(idleHint());
    if (!running) { running = true; setInterval(tick, 220); }
  } catch (e) {
    hint(e && e.name === 'NotAllowedError' ? 'Camera blocked. Allow camera access for this site in Settings > Safari > Camera.' : 'Could not start the camera: ' + (e.message || e));
  }
};

let workerP = null;
function ensureWorker() {
  if (!workerP) {
    const base = new URL('vendor/', location.href).href;
    workerP = Tesseract.createWorker('eng', 1, { workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang', workerBlobURL: false })
      .then(w => (worker = w)).catch(e => { workerP = null; throw e; });
  }
  return workerP;
}
const idleHint = () => $('autoScan').checked ? 'Hold a card inside the frame' : 'Line up the card, then tap the button';

// Big button: grab the card right now.
$('shutter').onclick = () => {
  if (busy || !video.videoWidth) return;
  beep(); closeResult(); attempt(snap(guideRect()), true);
};
$('autoScan').onchange = () => { try { localStorage.setItem('cardscan.auto', $('autoScan').checked ? '1' : ''); } catch {} hint(idleHint()); };
try { $('autoScan').checked = localStorage.getItem('cardscan.auto') === '1'; } catch {}

// Use a photo from the camera roll: crop the middle to card shape (the card should fill the photo).
$('photoBtn').onclick = () => $('photoFile').click();
$('photoFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const img = new Image(); img.src = URL.createObjectURL(f);
  try { await img.decode(); } catch { toast("Couldn't open that photo."); return; }
  const W = img.naturalWidth, H = img.naturalHeight, A = 63 / 88;
  let w = W, h = W / A; if (h > H) { h = H; w = H * A; }
  const scale = Math.min(1, 1800 / h);
  const c = document.createElement('canvas'); c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  c.getContext('2d').drawImage(img, (W - w) / 2, (H - h) / 2, w, h, 0, 0, c.width, c.height);
  URL.revokeObjectURL(img.src);
  closeResult(); tab('scan'); attempt(c, true);
};

// Map the on-screen guide box to video pixels (video uses object-fit: cover).
function guideRect() {
  const cam = $('cam').getBoundingClientRect(), g = guide.getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  const s = Math.max(cam.width / vw, cam.height / vh);
  const ox = (cam.width - vw * s) / 2, oy = (cam.height - vh * s) / 2;
  return { x: (g.left - cam.left - ox) / s, y: (g.top - cam.top - oy) / s, w: g.width / s, h: g.height / s };
}

function tick() {
  if (paused || !video.videoWidth || busy) return;
  const r = guideRect();
  sctx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, 32, 45);
  const px = sctx.getImageData(0, 0, 32, 45).data, gray = new Uint8Array(32 * 45);
  let sum = 0, sq = 0;
  for (let i = 0; i < gray.length; i++) { const v = (px[i * 4] * 3 + px[i * 4 + 1] * 6 + px[i * 4 + 2]) / 10; gray[i] = v; sum += v; sq += v * v; }
  const mean = sum / gray.length, contrast = Math.sqrt(sq / gray.length - mean * mean);
  let diff = 0;
  if (prev) for (let i = 0; i < gray.length; i++) diff += Math.abs(gray[i] - prev[i]);
  diff = prev ? diff / gray.length : 0;
  prev = gray;
  if (diff > 14) { needMove = false; steady = 0; fails = 0; guide.className = ''; if (!current) hint(idleHint()); return; }
  if (needMove) return;
  if (diff < 5 && contrast > 18) steady++; else steady = 0;
  if (steady >= 2 && $('autoScan').checked) { steady = 0; attempt(snap(r)); }
}

// Crop a part of the card (fractions of the guide box), enlarge and clean it up for OCR.
function strip(src, fx, fy, fw, fh, outW, invert) {
  const sx = src.width * fx, sy = src.height * fy, sw = src.width * fw, sh = src.height * fh;
  const c = document.createElement('canvas'); c.width = outW; c.height = Math.round(outW * sh / sw);
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const im = x.getImageData(0, 0, c.width, c.height), d = im.data;
  let lo = 255, hi = 0;
  for (let i = 0; i < d.length; i += 4) { const v = (d[i] * 3 + d[i + 1] * 6 + d[i + 2]) / 10; d[i] = v; if (v < lo) lo = v; if (v > hi) hi = v; }
  const k = 255 / Math.max(30, hi - lo);
  for (let i = 0; i < d.length; i += 4) { let v = (d[i] - lo) * k; if (invert) v = 255 - v; d[i] = d[i + 1] = d[i + 2] = v; }
  x.putImageData(im, 0, 0);
  return c;
}

async function ocr(canvas, whitelist, psm = '11') {
  await worker.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: whitelist || '' });
  const { data } = await worker.recognize(canvas);
  return data.text || '';
}

// Freeze the frame, then try several crops and reading modes on that still image until a card is found.
async function attempt(src, manual) {
  if (busy) return;
  busy = true; guide.className = 'busy';
  const still = freeze(src);
  try { await ensureWorker(); } catch { busy = false; unfreeze(); hint("Couldn't load the card reader. Check your connection."); return; }
  try {
    const DIG = '0123456789/';
    const passes = [
      [0, 0.875, 0.6, 0.11, 900, '11', DIG], [0.4, 0.875, 0.6, 0.11, 900, '6', DIG],
      [0, 0.875, 1, 0.11, 1400, '6', DIG], [0, 0.875, 0.6, 0.11, 900, '6', DIG],
      [0, 0.875, 1, 0.11, 1400, '11', DIG], [0, 0.86, 1, 0.13, 1400, '11', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/ '],
      [0, 0.875, 0.6, 0.11, 900, '11', DIG, true], [0.4, 0.875, 0.6, 0.11, 900, '6', DIG, true]
    ];
    let found = [], fallback = null, tried = new Set();
    for (let i = 0; i < passes.length && !found.length; i++) {
      const [fx, fy, fw, fh, w, psm, wl, inv] = passes[i];
      hint(`Looking it up… ${Math.round((i + 1) / passes.length * 100)}%`);
      const text = await ocr(strip(still, fx, fy, fw, fh, w, inv), wl, psm);
      const nums = parseNumbers(text).filter(n => !tried.has(n.num + '/' + n.total));
      if (DEBUG) console.log('pass', i, JSON.stringify(text), JSON.stringify(nums));
      if (!nums.length) continue;
      nums.forEach(n => tried.add(n.num + '/' + n.total));
      const nameText = await ocr(strip(still, 0.04, 0.025, 0.72, 0.09, 1000), '', '11');
      if (DEBUG) console.log('name', JSON.stringify(nameText));
      const res = await findCards(nums, nameText);
      if (!res.length) continue;
      // If the name at the top clearly says something else, the number was probably misread: keep looking.
      const letters = nameText.replace(/[^A-Za-z]/g, '').length;
      if (letters >= 5 && nameScore(nameText, res[0].name) < 0.34) { if (!fallback) fallback = res; continue; }
      found = res;
    }
    if (!found.length && fallback) found = fallback;
    if (!found.length) { manual ? manualFail() : fail(); return; }
    fails = 0; needMove = true; guide.className = 'hit'; beep();
    if ($('autoAdd').checked) {
      addToCollection(found[0], pricesOf(found[0])[0], 1, true);
      hint(`Added ${found[0].name}. Next card!`);
    } else {
      showResult(found);
      hint(manual ? 'Got it! Line up the next card and tap the button.' : 'Got it! Swap in the next card any time.');
    }
  } catch (e) {
    if (DEBUG) console.log('error', e && e.message);
    hint('Network trouble. Hold it there and I\'ll try again.');
  } finally { unfreeze(); busy = false; prev = null; }
}
// Snapshot the card area at full resolution and show it frozen on screen.
function snap(r) {
  const c = document.createElement('canvas'); c.width = Math.round(r.w); c.height = Math.round(r.h);
  c.getContext('2d').drawImage(video, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
  return c;
}
function freeze(c) {
  const f = $('frozen'); f.width = c.width; f.height = c.height; f.getContext('2d').drawImage(c, 0, 0);
  f.hidden = false; $('cam').classList.add('frozen');
  return c;
}
function unfreeze() { $('frozen').hidden = true; $('cam').classList.remove('frozen'); }
function manualFail() {
  guide.className = '';
  hint("Couldn't read that one. Fill the corners with the card, keep the number at the bottom sharp and glare-free, and tap again. Or use Search.");
}
function fail() {
  fails++; guide.className = '';
  needMove = fails >= 2; // after two full tries, wait for the card to move before trying again
  hint(fails >= 2 ? "Couldn't read the number at the bottom. Move a bit closer or tilt to stop glare, or use Search." : 'Not found yet, trying once more…');
}

/* ---------------- result sheet ---------------- */
let current = null; // {cands, idx, variant}
function showResult(cands, idx = 0) {
  const card = cands[idx], ps = pricesOf(card);
  current = { cands, idx, variant: ps[0]?.key || null, qty: 1 };
  renderResult();
}
function renderResult() {
  const { cands, idx } = current, card = cands[idx], ps = pricesOf(card);
  const sel = ps.find(p => p.key === current.variant) || ps[0];
  const el = $('result'); el.hidden = false;
  el.innerHTML = `<div class="res">
    <img src="${esc(imgUrl(card, 'low'))}" alt="${esc(card.name)}">
    <div>
      <h2 style="font-size:26px">${esc(card.name)}</h2>
      <div class="mute small">${esc(card.set?.name || '')} · #${esc(card.localId)}${card.rarity ? ' · ' + esc(card.rarity) : ''}</div>
      ${sel ? `<div class="small mute" style="font-weight:800;margin-top:8px">TCGplayer market price</div><div class="price">${money(sel.market)}</div>
        <div class="small mute">Low ${money(sel.low)}</div>` : '<p class="mute">No TCGplayer price listed for this card.</p>'}
    </div></div>
    <div style="max-width:760px;margin:0 auto">
    ${ps.length > 1 ? `<div class="chips">${ps.map(p => `<button class="chip" data-v="${esc(p.key)}" aria-pressed="${p.key === sel.key}">${esc(p.label)} ${money(p.market)}</button>`).join('')}</div>` : ''}
    ${cands.length > 1 ? `<div class="small mute" style="margin-top:6px">Not this one? Tap the right card:</div><div class="others">${cands.map((c, i) => i === idx ? '' : `<button data-c="${i}"><img class="thumb" src="${esc(imgUrl(c, 'low'))}" alt="${esc(c.name)}"><span class="small">${esc(c.set?.name || '')}</span></button>`).join('')}</div>` : ''}
    <div class="row">
      <button class="pri grow" id="addBtn">Add to my cards</button>
      <a class="sec" href="${esc(tcgUrl(card, sel))}" target="_blank" rel="noopener">TCGplayer ↗</a>
      <button class="ghost" id="closeRes">Close</button>
    </div></div>`;
  el.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { current.variant = b.dataset.v; renderResult(); });
  el.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { current.idx = +b.dataset.c; current.variant = pricesOf(cands[current.idx])[0]?.key || null; renderResult(); });
  $('addBtn').onclick = () => { addToCollection(card, sel, 1); closeResult(); };
  $('closeRes').onclick = closeResult;
}
function closeResult() { current = null; $('result').hidden = true; $('result').innerHTML = ''; }

/* ---------------- collection ---------------- */
function addToCollection(card, p, qty = 1, quiet) {
  const variant = p?.key || 'normal';
  const ex = cards.find(c => c.id === card.id && c.variant === variant);
  const before = JSON.stringify(cards);
  if (ex) ex.qty += qty;
  else cards.push({
    uid: card.id + '|' + variant + '|' + Date.now(), id: card.id, name: card.name, set: card.set?.name || '', number: card.localId,
    image: card.image || '', variant, variantLabel: p?.label || 'Normal', qty, price: p?.market ?? null, productId: p?.productId ?? null,
    hist: p?.market != null ? [{ d: today(), p: p.market }] : [], added: Date.now(), checked: Date.now()
  });
  save();
  if (quiet) {
    const s = $('session'), im = document.createElement('img');
    im.src = imgUrl(card, 'low'); im.alt = ''; s.prepend(im); while (s.children.length > 12) s.lastChild.remove();
  }
  toast(`Added ${card.name}${p?.market != null ? ' · ' + money(p.market) : ''}`, () => { cards = JSON.parse(before); save(); });
}

const lineVal = c => (c.price || 0) * c.qty;
const prevP = c => c.hist && c.hist.length > 1 ? c.hist[c.hist.length - 2].p : null;
function renderList() {
  const q = $('q').value.trim().toLowerCase(), s = $('sort').value;
  const chg = c => { const p = prevP(c); return p == null || c.price == null ? 0 : Math.abs(c.price - p); };
  const rows = cards.filter(c => !q || [c.name, c.set, c.number].join(' ').toLowerCase().includes(q))
    .sort(s === 'val' ? (a, b) => lineVal(b) - lineVal(a) : s === 'new' ? (a, b) => b.added - a.added : s === 'name' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => chg(b) - chg(a));
  if (!cards.length) { $('list').innerHTML = '<p class="mute">No cards yet. Go to Scan and hold a card up to the camera.</p>'; return; }
  if (!rows.length) { $('list').innerHTML = `<p class="mute">Nothing matches "${esc(q)}".</p>`; return; }
  $('list').innerHTML = rows.map(c => {
    const p = prevP(c), d = p != null && c.price != null ? c.price - p : 0;
    return `<button class="item" data-u="${esc(c.uid)}"><img class="thumb" src="${esc(c.image ? c.image + '/low.webp' : '')}" alt="" loading="lazy">
      <span><b>${esc(c.name)}</b><span class="small mute">${esc([c.set, '#' + c.number, c.variantLabel, c.qty > 1 && '×' + c.qty].filter(Boolean).join(' · '))}</span></span>
      <span><div class="v">${money(lineVal(c))}</div>${d ? `<div class="small" style="font-weight:800;color:var(${d > 0 ? '--up' : '--down'})">${d > 0 ? '▲' : '▼'} ${money(Math.abs(d))}</div>` : ''}</span></button>`;
  }).join('');
  $('list').querySelectorAll('.item').forEach(b => b.onclick = () => openCard(b.dataset.u));
}
$('q').oninput = renderList; $('sort').onchange = renderList;

function renderTotal() {
  const t = cards.reduce((a, c) => a + lineVal(c), 0), n = cards.reduce((a, c) => a + c.qty, 0);
  $('tot').textContent = money(t); $('cnt').textContent = n + (n === 1 ? ' card' : ' cards');
  const pr = totals.filter(x => x.d !== today()).slice(-1)[0];
  $('totchg').textContent = pr ? (t >= pr.v ? '▲ ' : '▼ ') + money(Math.abs(t - pr.v)) + ' since ' + pr.d.slice(5).replace('-', '/') : '';
  spark($('spark'), [...totals.filter(x => x.d !== today()).map(x => x.v), t], '#1d1610');
}
function spark(svg, vals, color) {
  const w = svg.clientWidth || 300, h = svg.clientHeight || 50;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  if (vals.length < 2) { svg.innerHTML = `<text x="0" y="${h - 8}" font-size="13" font-weight="800" fill="${color}" opacity=".6">Value history fills in as days go by</text>`; return; }
  const mn = Math.min(...vals), mx = Math.max(...vals), r = mx - mn || 1;
  const pts = vals.map((v, i) => [i * (w - 8) / (vals.length - 1) + 4, h - 6 - (v - mn) / r * (h - 12)]);
  svg.innerHTML = `<polyline fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" points="${pts.map(p => p.join(',')).join(' ')}"/>`;
}
new ResizeObserver(() => renderTotal()).observe($('spark'));

/* card detail */
const dlg = document.createElement('dialog'); document.body.append(dlg);
dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
function openCard(uid) {
  const c = cards.find(x => x.uid === uid); if (!c) return;
  dlg.innerHTML = `<div class="res"><img src="${esc(c.image ? c.image + '/high.webp' : '')}" alt="">
    <div><h2 style="font-size:24px">${esc(c.name)}</h2><div class="small mute">${esc(c.set)} · #${esc(c.number)} · ${esc(c.variantLabel)}</div>
    <div class="small mute" style="font-weight:800;margin-top:8px">TCGplayer market</div><div class="price">${money(c.price)}</div>
    <div class="small mute">Checked ${new Date(c.checked).toLocaleDateString()}</div></div></div>
    <svg id="dspark" style="width:100%;height:90px;display:block;margin-top:10px"></svg>
    <div class="row"><button class="sec" id="dMinus" aria-label="One less">−</button><b id="dQty">×${c.qty}</b><button class="sec" id="dPlus" aria-label="One more">+</button>
      <a class="sec" href="${esc(c.productId ? 'https://www.tcgplayer.com/product/' + c.productId : tcgUrl(c))}" target="_blank" rel="noopener">TCGplayer ↗</a></div>
    <div class="row"><button class="ghost" id="dDel">Remove</button><button class="pri" id="dClose" style="margin-left:auto">Done</button></div>`;
  dlg.showModal();
  requestAnimationFrame(() => spark(dlg.querySelector('#dspark'), (c.hist || []).map(x => x.p), '#d92b12'));
  dlg.querySelector('#dPlus').onclick = () => { c.qty++; save(); dlg.querySelector('#dQty').textContent = '×' + c.qty; };
  dlg.querySelector('#dMinus').onclick = () => { if (c.qty > 1) { c.qty--; save(); dlg.querySelector('#dQty').textContent = '×' + c.qty; } };
  dlg.querySelector('#dClose').onclick = () => dlg.close();
  dlg.querySelector('#dDel').onclick = () => {
    const before = JSON.stringify(cards); cards = cards.filter(x => x.uid !== uid); save(); dlg.close();
    toast(`Removed ${c.name}`, () => { cards = JSON.parse(before); save(); });
  };
}

/* refresh prices: TCGdex is free and quick, so update 4 at a time */
$('refreshAll').onclick = async () => {
  if (!cards.length) return;
  const ids = [...new Set(cards.map(c => c.id))];
  let i = 0, done = 0, failed = 0; $('refreshAll').disabled = true;
  const work = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try {
        const card = await getCard(id), ps = pricesOf(card);
        for (const c of cards.filter(x => x.id === id)) {
          const p = ps.find(x => x.key === c.variant) || ps[0];
          if (p && p.market != null) { c.price = p.market; c.productId = p.productId; c.hist = (c.hist || []).filter(x => x.d !== today()).concat({ d: today(), p: p.market }).slice(-180); }
          c.checked = Date.now();
        }
      } catch { failed++; }
      $('refreshMsg').textContent = `Updated ${++done} of ${ids.length}…`;
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  save(); $('refreshAll').disabled = false;
  $('refreshMsg').textContent = failed ? `Done, ${failed} couldn't update (check your connection).` : 'All prices are up to date.';
};

/* backup */
$('exportBtn').onclick = () => {
  const blob = new Blob([JSON.stringify({ app: 'cardscan', v: 1, cards, totals }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `card-collection-${today()}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$('importFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!Array.isArray(d.cards)) throw 0;
    const before = JSON.stringify(cards);
    cards = d.cards.filter(c => c && c.id && c.name).map(c => ({ ...c, qty: Math.max(1, +c.qty || 1) }));
    if (Array.isArray(d.totals)) totals = d.totals;
    save(); toast(`Restored ${cards.length} cards`, () => { cards = JSON.parse(before); save(); });
  } catch { toast("That file isn't a Card Scan backup."); }
};

/* manual search */
$('findForm').onsubmit = async e => {
  e.preventDefault();
  const out = $('findOut'); out.innerHTML = '<p class="mute">Searching…</p>';
  const res = await searchByName($('fName').value.trim(), $('fNum').value.trim());
  if (!res.length) { out.innerHTML = '<p class="mute">No cards found. Check the spelling.</p>'; return; }
  out.innerHTML = res.map(c => `<button type="button" data-id="${esc(c.id)}"><img class="thumb" src="${esc(c.image ? c.image + '/low.webp' : '')}" alt="" loading="lazy">${esc(c.name)} <span class="mute">#${esc(c.localId)}</span></button>`).join('');
  out.querySelectorAll('[data-id]').forEach(b => b.onclick = async () => {
    try { const card = await getCard(b.dataset.id); tab('scan'); showResult([card]); } catch { toast('Could not load that card.'); }
  });
};

renderList(); renderTotal();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
