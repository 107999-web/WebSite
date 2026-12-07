// 註記：每一頁的圖層（筆、螢光筆、形狀、文字框、便利貼）、文字書劃重點、索引標籤、
//       上課用雷射筆／簡報筆（不存）、復原／重做
// 座標：頁寬＝1000 單位，頁高＝1000／頁面比例 → 放大縮小、翻頁都跟著頁面走
// 文字書：圖層綁「排版」（字型｜字級｜行距｜橫直排），換排版時隱藏、換回來就出現；
//         劃重點綁「第幾章第幾個字」，換字級也不會跑掉；索引標籤綁 {章, 章內比例}
import { db } from './db.js';
import { FONTS, textPos } from './sources/flow.js';

const $ = id => document.getElementById(id);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const r1 = v => Math.round(v * 10) / 10;

export const PEN_COLORS = ['#222222', '#868e96', '#e03131', '#f76707', '#fab005', '#2f9e44',
  '#1098ad', '#1c7ed6', '#7048e8', '#e64980', '#8d5524', '#ffffff'];
export const HL_COLORS = ['#ffe066', '#8ce99a', '#74c0fc', '#faa2c1', '#ffc078', '#b197fc'];
const NOTE_COLORS = ['#ffe066', '#ffc9c9', '#b2f2bb', '#a5d8ff', '#e5dbff'];
const TAB_COLORS = ['#e03131', '#f76707', '#fab005', '#2f9e44', '#1c7ed6', '#9c36b5'];
const WIDTHS = { pen: [2.5, 5, 10], hl: [14, 24, 40], shape: [2.5, 5, 10], temp: [3, 6, 12] };
const WIDTH_NAMES = ['細', '中', '粗'];
const TEXT_SIZES = { 22: '小', 32: '中', 48: '大', 72: '特大' };
export const TEXT_FONTS = {
  sans: { name: '黑體', css: '"Microsoft JhengHei", "Noto Sans TC", sans-serif' },
  serif: { name: '明體', css: FONTS.serif.css },
  kai: { name: '楷體', css: FONTS.kai.css },
  hand: { name: '手寫風', css: '"Segoe Print", "Comic Sans MS", "DFKai-SB", cursive' },
  bpmfk: { name: '注音楷體', css: FONTS.bpmfk.css },
};
const SHAPES = { line: '／ 直線', arrow: '↗ 箭頭', rect: '▭ 方框', ellipse: '◯ 圓圈' };
export const NOTE = 36;        // 便利貼圖示邊長（單位）
const ERASE_R = 10;     // 橡皮擦半徑（單位）
export const TOOLS = {
  browse: '翻頁', pen: '筆', hl: '螢光筆', shape: '形狀', text: '文字', note: '便利貼',
  eraser: '橡皮擦', select: '選取', laser: '雷射筆', temp: '簡報筆',
};
const KEEP = new Set(['browse', 'laser', 'temp']);   // 不會改到書的工具

const DEF = {
  color: { pen: '#e03131', hl: '#ffe066', shape: '#1c7ed6', text: '#222222', note: '#ffe066', temp: '#ff3b30' },
  width: { pen: 1, hl: 1, shape: 1, temp: 1 }, shape: 'rect', font: 'sans', size: 32,
};
function loadPrefs() {
  const s = JSON.parse(localStorage.getItem('err.anno') || '{}');
  return { ...DEF, ...s, color: { ...DEF.color, ...(s.color || {}) }, width: { ...DEF.width, ...(s.width || {}) } };
}

/* ---------------- 幾何 ---------------- */
export function strokeD(p) {
  const n = p.length / 2;
  if (n === 1) return `M${p[0]} ${p[1]}l0.01 0`;
  let d = `M${p[0]} ${p[1]}`;
  for (let k = 1; k < n - 1; k++) {
    const x = p[2 * k], y = p[2 * k + 1];
    d += `Q${x} ${y} ${r1((x + p[2 * k + 2]) / 2)} ${r1((y + p[2 * k + 3]) / 2)}`;
  }
  return d + `L${p[2 * n - 2]} ${p[2 * n - 1]}`;
}
export function arrowHead(it) {
  const a = Math.atan2(it.y2 - it.y1, it.x2 - it.x1), L = Math.max(16, it.w * 4.5);
  return [[it.x2 - L * Math.cos(a - 0.45), it.y2 - L * Math.sin(a - 0.45)], [it.x2 - L * Math.cos(a + 0.45), it.y2 - L * Math.sin(a + 0.45)]];
}
function shapeSegs(it) {
  const { x1, y1, x2, y2 } = it;
  if (it.s === 'line') return [[x1, y1, x2, y2]];
  if (it.s === 'arrow') { const [h1, h2] = arrowHead(it); return [[x1, y1, x2, y2], [h1[0], h1[1], x2, y2], [h2[0], h2[1], x2, y2]]; }
  if (it.s === 'rect') return [[x1, y1, x2, y1], [x2, y1, x2, y2], [x2, y2, x1, y2], [x1, y2, x1, y1]];
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, rx = Math.abs(x2 - x1) / 2, ry = Math.abs(y2 - y1) / 2, segs = [];
  for (let k = 0; k < 48; k++) {
    const a = k / 48 * Math.PI * 2, b = (k + 1) / 48 * Math.PI * 2;
    segs.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a), cx + rx * Math.cos(b), cy + ry * Math.sin(b)]);
  }
  return segs;
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function itemSvg(it) {
  const a = `stroke="${it.c}" stroke-width="${it.w}" fill="none" stroke-linecap="round" stroke-linejoin="round" data-id="${it.id}"`;
  if (it.t === 'ink') return `<path d="${strokeD(it.pts)}" ${a}${it.tool === 'hl' ? ' class="hl-ink"' : ''}/>`;
  if (it.t !== 'shape') return '';
  const { x1, y1, x2, y2 } = it;
  if (it.s === 'line') return `<path d="M${x1} ${y1}L${x2} ${y2}" ${a}/>`;
  if (it.s === 'arrow') {
    const [h1, h2] = arrowHead(it);
    return `<path d="M${x1} ${y1}L${x2} ${y2}M${r1(h1[0])} ${r1(h1[1])}L${x2} ${y2}L${r1(h2[0])} ${r1(h2[1])}" ${a}/>`;
  }
  if (it.s === 'rect') return `<rect x="${Math.min(x1, x2)}" y="${Math.min(y1, y2)}" width="${Math.abs(x2 - x1)}" height="${Math.abs(y2 - y1)}" rx="3" ${a}/>`;
  return `<ellipse cx="${(x1 + x2) / 2}" cy="${(y1 + y2) / 2}" rx="${Math.abs(x2 - x1) / 2}" ry="${Math.abs(y2 - y1) / 2}" ${a}/>`;
}
function moved(it, dx, dy) {
  const c = { ...it };
  if (it.t === 'ink') c.pts = it.pts.map((v, k) => r1(v + (k % 2 ? dy : dx)));
  else if (it.t === 'shape') { c.x1 = r1(it.x1 + dx); c.x2 = r1(it.x2 + dx); c.y1 = r1(it.y1 + dy); c.y2 = r1(it.y2 + dy); }
  else { c.x = r1(it.x + dx); c.y = r1(it.y + dy); }
  return c;
}

/** 章內 offset：從 root 開頭到 (node, off) 有幾個字 */
function offsetIn(root, node, off) {
  const rg = document.createRange();
  rg.setStart(root, 0);
  rg.setEnd(node, off);
  return rg.toString().length;
}
function wrapRange(root, s, e, make) {
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let pos = 0, n;
  const targets = [];
  while ((n = tw.nextNode())) {
    const len = n.data.length, a = Math.max(s, pos), b = Math.min(e, pos + len);
    if (a < b) targets.push([n, a - pos, b - pos]);
    pos += len;
    if (pos >= e) break;
  }
  for (const [node, a, b] of targets) {
    let t = node;
    if (a > 0) t = t.splitText(a);
    if (b - a < t.data.length) t.splitText(b - a);
    const m = make();
    t.parentNode.insertBefore(m, t);
    m.appendChild(t);
  }
}
function unwrapMarks(root) {
  const marks = root.querySelectorAll('mark.hl');
  if (!marks.length) return;
  const parents = new Set();
  for (const m of marks) { parents.add(m.parentNode); m.replaceWith(...m.childNodes); }
  for (const p of parents) p.normalize();
}

/** 搜尋用的寬鬆比對：不分大小寫、全形半形；PDF 常把「一」「角」存成長得一樣的康熙部首字，也轉回一般字
 *  （一個字換一個字，長度不變，位置才對得回原文） */
const COMPAT = /[\u2e80-\u2fdf\uf900-\ufaff\uff01-\uff5e\u3000]/g;
export function norm(s) {
  return String(s).replace(COMPAT, c => { const n = c.normalize('NFKC'); return n.length === 1 ? n : c; }).toLowerCase();
}
/** 把 q 出現的地方加粗（q 已經 norm 過） */
export function markText(text, q) {
  text = String(text);
  if (!q) return esc(text);
  const n = norm(text);
  let out = '', i = 0, k;
  while (q && (k = n.indexOf(q, i)) >= 0) { out += esc(text.slice(i, k)) + '<b class="q">' + esc(text.slice(k, k + q.length)) + '</b>'; i = k + q.length; }
  return out + esc(text.slice(i));
}

export function describeTag(tag) {
  const [font, size, lh, v] = tag.split('|');
  return `${(FONTS[font] || {}).name || font} ${size} 級・行距 ${lh}・${v === 'v' ? '直排' : '橫排'}`;
}

/* ================================================================ */
export class Annotator {
  constructor(reader, { toast, dialog }) {
    this.r = reader;
    this.toast = toast;
    this.dialog = dialog;
    this.prefs = loadPrefs();
    this.tool = 'browse';
    this.open = false;          // 工具盤開著嗎
    this.book = null;
    this.layers = new Map();    // pageKey → { id, bookId, kind:'layer', key, tag, page, items }
    this.hls = new Map();       // id → { id, bookId, kind:'hl', ch, s, e, text, c, note }
    this.tabs = new Map();      // id → { id, bookId, kind:'tab', page | loc, label, c }
    this.undoStack = [];
    this.redoStack = [];
    this.act = null;            // 正在畫的東西
    this.sel = null;            // 選取的項目 { key, page, id }
    this.saveTimers = new Map();
    this.temp = [];             // 簡報筆筆跡（螢幕座標）
    this.laser = [];            // 雷射筆軌跡
    this.bindUi();
  }

  /* ---------------- 開書／關書 ---------------- */
  async load(book) {
    this.book = book;
    this.layers.clear(); this.hls.clear(); this.tabs.clear();
    this.undoStack = []; this.redoStack = [];
    this.sel = null; this.act = null;
    const recs = await db.notesOf(book.id).catch(() => []);
    for (const rec of recs) {
      if (rec.kind === 'layer') this.layers.set(rec.key, rec);
      else if (rec.kind === 'hl') this.hls.set(rec.id, rec);
      else if (rec.kind === 'tab') this.tabs.set(rec.id, rec);
    }
    this.updateUndoButtons();
  }
  unload() {
    for (const [key, t] of this.saveTimers) { clearTimeout(t); this.saveLayer(key); }
    this.saveTimers.clear();
    this.closePops();
    this.setTool('browse');
    this.book = null;
    this.layers.clear(); this.hls.clear(); this.tabs.clear();
    $('annoNotice').classList.add('hidden');
  }

  /* ---------------- 頁面鑰匙 ---------------- */
  /** 文字書目前的排版（換了就是不同的一組手寫圖層） */
  tag() {
    const src = this.r.src;
    if (!src || src.kind !== 'flow' || !src.opts) return 'fixed';
    const o = src.opts;
    return `${o.font}|${o.size}|${o.lh}|${src.vertical ? 'v' : 'h'}`;
  }
  keyFor(i) { const t = this.tag(); return t === 'fixed' ? 'p' + i : t + '@' + i; }
  H() { return this.r.pw && this.r.ph ? r1(1000 * this.r.ph / this.r.pw) : 1400; }

  /* ---------------- 重新建頁之後 ---------------- */
  afterBuild() {
    if (!this.book) return;
    const tag = this.tag();
    for (const L of this.layers.values()) {
      if (L.tag === tag && L.items.length && L.page < this.r.n) this.renderPage(L.page);
    }
    this.lockFlip();
    this.updateNotice();
  }
  /** 有工具時不讓翻頁元件搶滑鼠（翻頁角、點一下翻頁） */
  lockFlip() {
    const s = this.r.flip && this.r.flip.getSettings && this.r.flip.getSettings();
    if (s) { s.showPageCorners = this.tool === 'browse'; s.disableFlipByClick = this.tool !== 'browse'; }
  }
  updateNotice() {
    const el = $('annoNotice');
    if (!this.book || !this.r.isFlow) { el.classList.add('hidden'); return; }
    const tag = this.tag(), other = new Map();
    for (const L of this.layers.values()) {
      if (L.tag !== tag && L.tag !== 'fixed' && L.items.length) other.set(L.tag, (other.get(L.tag) || 0) + 1);
    }
    if (!other.size) { el.classList.add('hidden'); return; }
    const [t, n] = [...other.entries()].sort((a, b) => b[1] - a[1])[0];
    el.innerHTML = `✏️ 有 ${n} 頁手寫註記是在「${esc(describeTag(t))}」畫的，現在的排版看不到 <button class="btn small">切換過去</button><button class="x" title="先不要">✕</button>`;
    el.querySelector('.btn').onclick = () => this.r.switchLayout(t);
    el.querySelector('.x').onclick = () => el.classList.add('hidden');
    el.classList.remove('hidden');
  }

  /* ---------------- 畫出一頁的圖層 ---------------- */
  renderPage(i) {
    const el = this.r.pageEl(i);
    if (!el || i >= this.r.n) return null;
    el.querySelector(':scope > .anno')?.remove();
    const key = this.keyFor(i);
    const L = this.layers.get(key);
    const items = L ? L.items : [];
    const H = this.H();
    const box = document.createElement('div');
    box.className = 'anno';
    box.style.setProperty('--u', (this.r.pw / 1000) + 'px');
    let hl = '', ink = '', html = '';
    for (const it of items) {
      if (it.t === 'ink' && it.tool === 'hl') hl += itemSvg(it);
      else if (it.t === 'ink' || it.t === 'shape') ink += itemSvg(it);
      else if (it.t === 'text') {
        const f = (TEXT_FONTS[it.font] || TEXT_FONTS.sans).css;
        html += `<div class="anno-text" data-id="${it.id}" style="left:${it.x / 10}%;top:${it.y / H * 100}%;max-width:${(1000 - it.x) / 10}%;color:${it.c};font-family:${esc(f)};font-size:calc(var(--u) * ${it.size})">${esc(it.text)}</div>`;
      } else if (it.t === 'note') {
        html += `<button class="anno-note" data-id="${it.id}" style="left:${it.x / 10}%;top:${it.y / H * 100}%;--c:${it.c}" title="${esc(it.text || '（空白便利貼）')}"><i></i></button>`;
      }
    }
    box.innerHTML = `<svg viewBox="0 0 1000 ${H}" preserveAspectRatio="none"><g class="g-hl">${hl}</g><g class="g-ink">${ink}</g><g class="g-live"></g><g class="g-sel"></g></svg>${html}`;
    const shade = el.querySelector(':scope > .page-shade');
    el.insertBefore(box, shade);
    if (this.sel && this.sel.key === key) this.drawSel();
    return box;
  }
  boxOf(i) {
    const el = this.r.pageEl(i);
    return (el && el.querySelector(':scope > .anno')) || this.renderPage(i);
  }
  refreshKey(key) {
    const L = this.layers.get(key);
    const page = L ? L.page : +key.split('@').pop().replace('p', '');
    if (this.keyFor(page) === key && this.r.pageEl(page)) this.renderPage(page);
  }

  /* ---------------- 文字書劃重點 ---------------- */
  applyHighlights(p, el) {
    if (!this.r.isFlow || !this.book) return;
    const flow = el.querySelector('.flow');
    if (!flow) return;
    unwrapMarks(flow);
    const ch = this.r.src.chapterOf(p);
    for (const h of this.hls.values()) {
      if (h.ch !== ch) continue;
      wrapRange(flow, h.s, h.e, () => {
        const m = document.createElement('mark');
        m.className = 'hl' + (h.note ? ' has-note' : '');
        m.dataset.hl = h.id;
        m.style.setProperty('--hl', h.c);
        if (h.note) m.title = h.note;
        return m;
      });
    }
  }
  refreshHighlights(ch) {
    if (!this.r.isFlow) return;
    for (const p of this.r.rendered.keys()) {
      if (ch == null || this.r.src.chapterOf(p) === ch) {
        const el = this.r.pageEl(p);
        if (el) this.applyHighlights(p, el);
      }
    }
  }
  highlightFromSelection() {
    const sel = getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return false;
    const rg = sel.getRangeAt(0);
    const elOf = n => (n.nodeType === 1 ? n : n.parentElement);
    const f1 = elOf(rg.startContainer)?.closest('.flow'), f2 = elOf(rg.endContainer)?.closest('.flow');
    if (!f1 || !f2) { sel.removeAllRanges(); return false; }
    const src = this.r.src;
    const p1 = +f1.closest('.page').dataset.page, p2 = +f2.closest('.page').dataset.page;
    const ch1 = src.chapterOf(p1), ch2 = src.chapterOf(p2);
    let a = { ch: ch1, off: offsetIn(f1, rg.startContainer, rg.startOffset), flow: f1 };
    let b = { ch: ch2, off: offsetIn(f2, rg.endContainer, rg.endOffset), flow: f2 };
    if (b.ch < a.ch || (b.ch === a.ch && b.off < a.off)) [a, b] = [b, a];
    const full = a.flow.textContent;
    const s = a.off, e = b.ch === a.ch ? b.off : full.length;
    sel.removeAllRanges();
    const text = full.slice(s, e);
    if (e <= s || !text.trim()) return false;
    const rec = { id: uid(), bookId: this.book.id, kind: 'hl', ch: a.ch, s, e, text: text.slice(0, 400), c: this.prefs.color.hl, note: '', created: Date.now() };
    this.exec({
      redo: () => this._putHl(rec), undo: () => this._delHl(rec.id), page: () => this.r.page,
    });
    return true;
  }
  /** 搜尋結果「🖍」：文字書劃重點 */
  addHl(ch, s, e, text) {
    const rec = { id: uid(), bookId: this.book.id, kind: 'hl', ch, s, e, text: text.slice(0, 400), c: this.prefs.color.hl, note: '', created: Date.now() };
    this.exec({ redo: () => this._putHl(rec), undo: () => this._delHl(rec.id), page: () => this.r.page });
  }
  /** 搜尋結果「🖍」：PDF 在字的位置畫螢光筆（rects＝頁面框的比例 0～1） */
  addHlRects(page, rects) {
    if (!rects.length) return;
    const H = this.H(), key = this.keyFor(page), c = this.prefs.color.hl;
    const items = rects.map(rc => {
      const h = rc.h * H, y = r1((rc.y + rc.h / 2) * H);
      return { id: uid(), t: 'ink', tool: 'hl', c, w: r1(h), pts: [r1(rc.x * 1000 + h / 4), y, r1((rc.x + rc.w) * 1000 - h / 4), y] };
    });
    this.exec(this.addItems(key, page, items));
  }
  _putHl(rec) { this.hls.set(rec.id, rec); db.putNote(rec).catch(() => {}); this.refreshHighlights(rec.ch); }
  _delHl(id) {
    const h = this.hls.get(id);
    if (!h) return;
    this.hls.delete(id); db.deleteNote(id).catch(() => {}); this.refreshHighlights(h.ch);
  }
  openHlPop(id, anchor) {
    const h = this.hls.get(id);
    if (!h) return;
    const pop = this.pop(anchor, `
      <h4>🖍 劃重點</h4>
      <p class="quote">${esc(h.text.slice(0, 80))}${h.text.length > 80 ? '…' : ''}</p>
      <div class="chips">${HL_COLORS.map(c => `<button class="sw${c === h.c ? ' on' : ''}" data-c="${c}" style="--c:${c}"></button>`).join('')}</div>
      <textarea placeholder="寫一點筆記…（可不填）" rows="3">${esc(h.note || '')}</textarea>
      <div class="pop-actions"><button class="btn danger small" data-del>刪除</button><button class="btn brass small" data-ok>完成</button></div>`);
    let color = h.c;
    pop.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.c) { color = b.dataset.c; pop.querySelectorAll('.sw').forEach(x => x.classList.toggle('on', x === b)); }
      if ('del' in b.dataset) { this.closePops(); this.exec({ redo: () => this._delHl(id), undo: () => this._putHl(h), page: () => this.r.page }); }
      if ('ok' in b.dataset) this.closePops();
    });
    pop.onClose = () => {
      const note = pop.querySelector('textarea').value.trim();
      if (note === (h.note || '') && color === h.c) return;
      const after = { ...h, note, c: color };
      this.exec({ redo: () => this._putHl(after), undo: () => this._putHl(h), page: () => this.r.page });
    };
    pop.querySelector('textarea').focus();
  }

  /* ---------------- 圖層操作（全部經過復原堆疊） ---------------- */
  layer(key, page, create) {
    let L = this.layers.get(key);
    if (!L && create) {
      L = { id: this.book.id + '|' + key, bookId: this.book.id, kind: 'layer', key, tag: key.includes('@') ? key.split('@')[0] : 'fixed', page, items: [] };
      this.layers.set(key, L);
    }
    return L;
  }
  saveLayer(key) {
    const L = this.layers.get(key);
    if (!L) return;
    L.updated = Date.now();
    (L.items.length ? db.putNote(L) : db.deleteNote(L.id)).catch(err => console.warn('註記沒存好', err));
  }
  dirty(key) {
    clearTimeout(this.saveTimers.get(key));
    this.saveTimers.set(key, setTimeout(() => { this.saveTimers.delete(key); this.saveLayer(key); }, 400));
    this.refreshKey(key);
    this.updateNotice();
  }
  addItems(key, page, items) {
    return {
      redo: () => { this.layer(key, page, true).items.push(...items); this.dirty(key); },
      undo: () => { const L = this.layer(key, page); const ids = new Set(items.map(i => i.id)); L.items = L.items.filter(i => !ids.has(i.id)); this.dirty(key); },
      key, page,
    };
  }
  removeItems(key, page, ids) {
    let removed = [];
    return {
      redo: () => {
        const L = this.layer(key, page);
        if (!L) return;
        removed = [];
        L.items = L.items.filter((it, k) => { if (ids.has(it.id)) { removed.push([k, it]); return false; } return true; });
        if (this.sel && ids.has(this.sel.id)) this.sel = null;
        this.dirty(key);
      },
      undo: () => { const L = this.layer(key, page, true); for (const [k, it] of removed) L.items.splice(k, 0, it); this.dirty(key); },
      key, page,
    };
  }
  replaceItem(key, page, before, after) {
    const put = it => { const L = this.layer(key, page, true); const k = L.items.findIndex(x => x.id === it.id); if (k >= 0) L.items[k] = it; else L.items.push(it); this.dirty(key); };
    return { redo: () => put(after), undo: () => put(before), key, page };
  }
  exec(cmd) {
    cmd.redo();
    this.undoStack.push(cmd);
    if (this.undoStack.length > 300) this.undoStack.shift();
    this.redoStack = [];
    this.updateUndoButtons();
  }
  /** 已經做完的動作（例如橡皮擦一路擦過去）直接記進復原堆疊 */
  record(cmd) {
    this.undoStack.push(cmd);
    this.redoStack = [];
    this.updateUndoButtons();
  }
  undo() { this._step(this.undoStack, this.redoStack, 'undo'); }
  redo() { this._step(this.redoStack, this.undoStack, 'redo'); }
  _step(from, to, how) {
    const c = from.pop();
    if (!c) return;
    this.sel = null;
    c[how]();
    to.push(c);
    this.updateUndoButtons();
    // 改到別頁時翻過去給老師看
    const page = typeof c.page === 'function' ? c.page() : c.page;
    if (page != null && (!c.key || this.keyFor(page) === c.key) && !this.r.visiblePages().includes(page)) this.r.goTo(page);
  }
  updateUndoButtons() {
    $('undoBtn').disabled = !this.undoStack.length;
    $('redoBtn').disabled = !this.redoStack.length;
  }

  /* ---------------- 工具 ---------------- */
  togglePalette(on = !this.open) {
    this.open = on;
    $('annoPal').classList.toggle('hidden', !on);
    $('annoBtn').classList.toggle('on', on);
    $('readerView').classList.toggle('anno-on', on);
    if (!on) this.setTool('browse');
    else if (this.tool === 'browse') this.setTool(localStorage.getItem('err.annoTool') || 'pen');
  }
  setTool(t) {
    if (!TOOLS[t]) t = 'browse';
    if (this.editing) this.editing.blur();
    this.tool = t;
    if (t !== 'browse') localStorage.setItem('err.annoTool', t);
    if (t !== 'browse' && !this.open) { this.open = true; $('annoPal').classList.remove('hidden'); $('annoBtn').classList.add('on'); $('readerView').classList.add('anno-on'); }
    const st = this.r.stage;
    st.className = st.className.replace(/\btool-\w+/g, '').trim() + ' tool-' + t + (this.r.isFlow ? ' flow-book' : '');
    document.querySelectorAll('#annoPal [data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
    if (t !== 'select' && this.sel) { const k = this.sel.key; this.sel = null; this.refreshKey(k); }
    this.updateStyleBtn();
    this.lockFlip();
    if (t === 'laser' || t === 'temp') this.startFx();
    if (t !== 'laser') this.laser = [];
    this.closePops();
    if (this.r.present) this.r.present.sync();
  }
  styleKey() {
    const t = this.tool;
    return ['pen', 'hl', 'shape', 'text', 'note', 'temp'].includes(t) ? t : (t === 'select' && this.sel ? null : 'pen');
  }
  updateStyleBtn() {
    const k = this.styleKey() || 'pen';
    $('annoStyle').querySelector('i').style.background = this.prefs.color[k];
    $('annoStyle').title = `顏色與粗細（目前：${TOOLS[k] || '筆'}）`;
  }
  savePrefs() { localStorage.setItem('err.anno', JSON.stringify(this.prefs)); this.updateStyleBtn(); }

  openStylePop(anchor) {
    const k = this.styleKey() || 'pen';
    const p = this.prefs;
    const colors = k === 'hl' ? HL_COLORS : (k === 'note' ? NOTE_COLORS : PEN_COLORS);
    let html = `<h4>${TOOLS[k]}</h4><div class="chips sw-grid">${colors.map(c =>
      `<button class="sw${c === p.color[k] ? ' on' : ''}" data-c="${c}" style="--c:${c}" title="${c}"></button>`).join('')}
      ${k !== 'note' && k !== 'hl' ? `<label class="sw custom" title="自訂顏色"><input type="color" value="${p.color[k]}"></label>` : ''}</div>`;
    if (WIDTHS[k]) {
      html += `<div class="row"><label>粗細</label><div class="chips">${WIDTHS[k].map((w, n) =>
        `<button class="chip${p.width[k] === n ? ' on' : ''}" data-w="${n}"><span class="dot" style="width:${Math.min(22, 3 + w * (k === 'hl' ? 0.45 : 1.3))}px;height:${Math.min(22, 3 + w * (k === 'hl' ? 0.45 : 1.3))}px"></span>${WIDTH_NAMES[n]}</button>`).join('')}</div></div>`;
    }
    if (k === 'shape') {
      html += `<div class="row"><label>形狀</label><div class="chips">${Object.entries(SHAPES).map(([s, n]) =>
        `<button class="chip${p.shape === s ? ' on' : ''}" data-shape="${s}">${n}</button>`).join('')}</div></div>`;
    }
    if (k === 'text') {
      html += `<div class="row"><label>字型</label><div class="chips">${Object.entries(TEXT_FONTS).map(([f, o]) =>
        `<button class="chip${p.font === f ? ' on' : ''}" data-font="${f}" style="font-family:${esc(o.css)}">${o.name}</button>`).join('')}</div></div>
        <div class="row"><label>大小</label><div class="chips">${Object.entries(TEXT_SIZES).map(([s, n]) =>
        `<button class="chip${p.size === +s ? ' on' : ''}" data-size="${s}">${n}</button>`).join('')}</div></div>`;
    }
    if (k === 'hl' && this.r.isFlow) html += `<p class="hint">文字書：用滑鼠<b>選取文字</b>就會劃上重點，換字級也不會跑掉。</p>`;
    if (k === 'temp') html += `<p class="hint">上課用：放開後 1.5 秒自動淡出，不會存起來。</p>`;
    const pop = this.pop(anchor, html, 'side');
    const pick = (btn, sel) => pop.querySelectorAll(sel).forEach(x => x.classList.toggle('on', x === btn));
    pop.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.c) { p.color[k] = b.dataset.c; pick(b, '.sw'); }
      if (b.dataset.w) { p.width[k] = +b.dataset.w; pick(b, '[data-w]'); }
      if (b.dataset.shape) { p.shape = b.dataset.shape; pick(b, '[data-shape]'); }
      if (b.dataset.font) { p.font = b.dataset.font; pick(b, '[data-font]'); }
      if (b.dataset.size) { p.size = +b.dataset.size; pick(b, '[data-size]'); }
      this.savePrefs();
    });
    pop.addEventListener('input', e => { if (e.target.type === 'color') { p.color[k] = e.target.value; pop.querySelectorAll('.sw').forEach(x => x.classList.remove('on')); this.savePrefs(); } });
  }

  /* ---------------- 滑鼠／觸控／手寫筆 ---------------- */
  pageAt(cx, cy) {
    for (const i of this.r.visiblePages()) {
      const el = this.r.pageEl(i);
      if (!el) continue;
      const b = el.getBoundingClientRect();
      if (b.width && cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom) {
        return { i, el, b, x: r1((cx - b.left) / b.width * 1000), y: r1((cy - b.top) / b.height * this.H()) };
      }
    }
    return null;
  }
  toPage(a, e) {
    return { x: r1((e.clientX - a.b.left) / a.b.width * 1000), y: r1((e.clientY - a.b.top) / a.b.height * this.H()) };
  }

  bindUi() {
    const st = this.r.stage;
    // 有工具時擋住翻頁元件（它聽 mousedown／touchstart）
    const block = e => {
      if (!this.book) return;
      if (this.fingerBrowses()) return;   // 用過觸控筆之後，手指＝翻頁
      if (this.tool !== 'browse' || e.target.closest('.anno-note, mark.hl, .anno-text.editing')) e.stopPropagation();
    };
    st.addEventListener('mousedown', block, true);
    st.addEventListener('touchstart', block, { capture: true, passive: true });
    st.addEventListener('pointerdown', e => this.down(e), true);
    window.addEventListener('pointermove', e => this.move(e));
    window.addEventListener('pointerup', e => this.up(e));
    window.addEventListener('pointercancel', e => this.up(e, true));
    st.addEventListener('click', e => this.click(e), true);
    st.addEventListener('dblclick', e => {
      if (this.tool !== 'select' || !this.sel) return;
      const it = this.findItem(this.sel.key, this.sel.id);
      if (it && it.t === 'text') this.editText(this.sel.page, it);
    }, true);

    $('annoBtn').onclick = () => this.togglePalette();
    $('annoPal').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.tool) {
        if (b.dataset.tool === this.tool && b.dataset.tool !== 'browse' && b.dataset.tool !== 'eraser' && b.dataset.tool !== 'select' && b.dataset.tool !== 'laser') this.openStylePop(b);
        else this.setTool(b.dataset.tool);
      }
      if (b.id === 'annoStyle') this.openStylePop(b);
      if (b.id === 'undoBtn') this.undo();
      if (b.id === 'redoBtn') this.redo();
      if (b.id === 'clearBtn') this.clearPage();
      if (b.id === 'annoClose') this.togglePalette(false);
    });
    $('tabBtn').onclick = e => this.openTabPop(null, e.currentTarget);
    $('notesBtn').onclick = () => this.toggleNotes();
    $('notesClose').onclick = () => this.r.closePanels();
    $('notesSort').value = localStorage.getItem('err.notesSort') || 'kind';
    $('notesFilter').oninput = () => this.renderNotes();
    $('notesSort').onchange = () => this.renderNotes();
    $('notesFilter').onkeydown = e => {
      if (e.key === 'Enter') { const b = $('notesList').querySelector('.note-item'); if (b) this.jumpRow(b); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (e.target.value) { e.target.value = ''; this.renderNotes(); } else this.r.closePanels(); }
    };
    document.addEventListener('pointerdown', e => {
      if (!e.target.closest('.anno-pop, #annoPal, #tabBtn, .bm-tab, .anno-note, mark.hl')) this.closePops();
    }, true);
    window.addEventListener('resize', () => this.sizeFx());
  }

  /** 用過觸控筆之後：手指只用來翻頁、移動畫面（手掌放在螢幕上也不會畫到） */
  fingerBrowses() { return this.penSeen && this.lastPointer === 'touch' && !KEEP.has(this.tool); }
  /** 兩指縮放開始時：取消正在畫的那一筆 */
  cancelAct() { if (this.act) this.up({ pointerId: this.act.id }, true); }

  down(e) {
    if (!this.book || !this.r.flip) return;
    this.lastPointer = e.pointerType;
    if (e.pointerType === 'pen' && !this.penSeen) {
      this.penSeen = true;
      this.toast('✒️ 偵測到觸控筆：之後用筆寫字、用手指翻頁和移動畫面', false, 5000);
    }
    if (this.fingerBrowses()) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const t = this.tool;
    if (t === 'browse') return;
    if (e.target.closest('.nav-arrow, .bm-tab')) return;
    if (t === 'laser') { this.laserPoint(e); return; }
    if (t === 'temp') {
      e.preventDefault();
      this.act = { tool: 'temp', id: e.pointerId };
      this.temp.push({ pts: [this.fxXY(e)], c: this.prefs.color.temp, w: WIDTHS.temp[this.prefs.width.temp], end: 0 });
      this.startFx();
      return;
    }
    // 正在打字：點別的地方＝打完
    if (this.editing) {
      if (e.target.closest('.anno-text.editing')) return;
      e.preventDefault();
      this.editing.blur();
      return;
    }
    const hit = this.pageAt(e.clientX, e.clientY);
    if (t === 'hl' && this.r.isFlow) {   // 文字書：用選取文字劃重點
      if (e.target.closest('mark.hl')) return;
      getSelection().removeAllRanges();
      this.act = { tool: 'select-text', id: e.pointerId };
      return;
    }
    if (t === 'note') {
      if (e.target.closest('.anno-note')) return;     // 交給 click 打開
      if (!hit) return;
      e.preventDefault();
      this.newNote(hit);
      return;
    }
    if (t === 'text') {
      const tx = e.target.closest('.anno-text');
      e.preventDefault();
      if (tx && hit) { const it = this.findItem(this.keyFor(hit.i), tx.dataset.id); if (it) { this.editText(hit.i, it); return; } }
      if (hit) this.newText(hit);
      return;
    }
    if (!hit) { if (t === 'select' && this.sel) { const k = this.sel.key; this.sel = null; this.refreshKey(k); } return; }
    e.preventDefault();
    const key = this.keyFor(hit.i);
    const a = { tool: t, id: e.pointerId, page: hit.i, key, b: hit.b, x0: hit.x, y0: hit.y };
    if (t === 'pen' || t === 'hl') {
      a.item = { id: uid(), t: 'ink', tool: t, c: this.prefs.color[t], w: WIDTHS[t][this.prefs.width[t]], pts: [hit.x, hit.y] };
      const box = this.boxOf(hit.i);
      box.querySelector(t === 'hl' ? '.g-hl' : '.g-live').insertAdjacentHTML('beforeend', itemSvg(a.item));
      a.path = box.querySelector(`[data-id="${a.item.id}"]`);
    } else if (t === 'shape') {
      a.item = { id: uid(), t: 'shape', s: this.prefs.shape, c: this.prefs.color.shape, w: WIDTHS.shape[this.prefs.width.shape], x1: hit.x, y1: hit.y, x2: hit.x, y2: hit.y };
      a.live = this.boxOf(hit.i).querySelector('.g-live');
    } else if (t === 'eraser') {
      a.removed = []; a.hlRemoved = [];
      this.eraseAt(a, hit.x, hit.y, e);
    } else if (t === 'select') {
      const it = this.hitTest(key, hit.i, hit.x, hit.y, 6);
      const oldKey = this.sel && this.sel.key;
      this.sel = it ? { key, page: hit.i, id: it.id } : null;
      if (oldKey && oldKey !== key) this.refreshKey(oldKey);
      if (it) { a.orig = it; a.box = this.boxOf(hit.i); this.drawSel(); } else { this.refreshKey(key); return; }
    }
    this.act = a;
  }

  move(e) {
    if (this.tool === 'laser' && this.book) { this.laserPoint(e); return; }
    const a = this.act;
    if (!a || a.id !== e.pointerId) return;
    if (a.tool === 'temp') { this.temp[this.temp.length - 1].pts.push(this.fxXY(e)); return; }
    if (a.tool === 'select-text') return;
    const { x, y } = this.toPage(a, e);
    if (a.tool === 'pen' || a.tool === 'hl') {
      const p = a.item.pts, lx = p[p.length - 2], ly = p[p.length - 1];
      if (Math.hypot(x - lx, y - ly) < 1.2) return;
      // 螢光筆按住 Shift＝畫直線
      if (a.tool === 'hl' && e.shiftKey) { a.item.pts = [p[0], p[1], x, y]; } else p.push(x, y);
      if (!a.raf) a.raf = requestAnimationFrame(() => { a.raf = 0; a.path.setAttribute('d', strokeD(a.item.pts)); });
    } else if (a.tool === 'shape') {
      a.item.x2 = x; a.item.y2 = y;
      if (e.shiftKey && a.item.s !== 'line' && a.item.s !== 'arrow') {   // Shift＝正方形／正圓
        const d = Math.max(Math.abs(x - a.x0), Math.abs(y - a.y0));
        a.item.x2 = a.x0 + Math.sign(x - a.x0 || 1) * d; a.item.y2 = a.y0 + Math.sign(y - a.y0 || 1) * d;
      }
      a.live.innerHTML = itemSvg(a.item);
    } else if (a.tool === 'eraser') {
      this.eraseAt(a, x, y, e);
    } else if (a.tool === 'select' && a.orig) {
      a.dx = x - a.x0; a.dy = y - a.y0;
      const L = this.layer(a.key, a.page);
      const k = L.items.findIndex(i => i.id === a.orig.id);
      if (k >= 0) { L.items[k] = moved(a.orig, a.dx, a.dy); this.renderPage(a.page); }
    }
  }

  up(e, cancel) {
    const a = this.act;
    if (!a || a.id !== e.pointerId) return;
    this.act = null;
    if (a.tool === 'temp') { this.temp[this.temp.length - 1].end = performance.now(); return; }
    if (a.tool === 'select-text') { if (!cancel) this.highlightFromSelection(); return; }
    if (a.tool === 'pen' || a.tool === 'hl') {
      a.path.remove();
      if (cancel) return;
      a.item.pts = a.item.pts.map(r1);
      this.exec(this.addItems(a.key, a.page, [a.item]));
    } else if (a.tool === 'shape') {
      a.live.innerHTML = '';
      const it = a.item;
      if (cancel || Math.hypot(it.x2 - it.x1, it.y2 - it.y1) < 4) { this.refreshKey(a.key); return; }
      ['x1', 'y1', 'x2', 'y2'].forEach(k => { it[k] = r1(it[k]); });
      this.exec(this.addItems(a.key, a.page, [it]));
    } else if (a.tool === 'eraser') {
      if (!a.removed.length && !a.hlRemoved.length) return;
      const removed = a.removed, hlRem = a.hlRemoved, key = a.key, page = a.page;
      this.record({
        undo: () => {
          if (removed.length) { const L = this.layer(key, page, true); for (const [k, it] of [...removed].reverse()) L.items.splice(Math.min(k, L.items.length), 0, it); this.dirty(key); }
          hlRem.forEach(h => this._putHl(h));
        },
        redo: () => {
          if (removed.length) { const ids = new Set(removed.map(x => x[1].id)); const L = this.layer(key, page); if (L) { L.items = L.items.filter(i => !ids.has(i.id)); this.dirty(key); } }
          hlRem.forEach(h => this._delHl(h.id));
        },
        key, page,
      });
    } else if (a.tool === 'select' && a.orig) {
      if (!a.dx && !a.dy) return;
      const after = moved(a.orig, a.dx, a.dy);
      const L = this.layer(a.key, a.page);
      const k = L.items.findIndex(i => i.id === a.orig.id);
      if (k >= 0) L.items[k] = a.orig;   // 先放回原處，再用可以復原的方式移過去
      this.exec(this.replaceItem(a.key, a.page, a.orig, after));
    }
  }

  click(e) {
    if (!this.book) return;
    const note = e.target.closest('.anno-note');
    if (note && (this.tool === 'browse' || this.tool === 'note' || this.tool === 'select' || this.tool === 'text')) {
      e.stopPropagation();
      const page = +note.closest('.page').dataset.page;
      const it = this.findItem(this.keyFor(page), note.dataset.id);
      if (it) this.openNotePop(page, it, note);
      return;
    }
    const m = e.target.closest('mark.hl');
    if (m && this.tool !== 'eraser' && (this.tool !== 'hl' || getSelection().isCollapsed)) {
      e.stopPropagation();
      this.openHlPop(m.dataset.hl, m);
    }
  }

  /* ---------------- 橡皮擦、點選 ---------------- */
  findItem(key, id) {
    const L = this.layers.get(key);
    return L && L.items.find(i => i.id === id);
  }
  bbox(it, page) {
    if (it.t === 'ink') {
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let k = 0; k < it.pts.length; k += 2) { x0 = Math.min(x0, it.pts[k]); x1 = Math.max(x1, it.pts[k]); y0 = Math.min(y0, it.pts[k + 1]); y1 = Math.max(y1, it.pts[k + 1]); }
      return [x0 - it.w / 2, y0 - it.w / 2, x1 + it.w / 2, y1 + it.w / 2];
    }
    if (it.t === 'shape') {
      const extra = it.s === 'arrow' ? Math.max(16, it.w * 4.5) / 2 : 0;
      return [Math.min(it.x1, it.x2) - it.w / 2 - extra, Math.min(it.y1, it.y2) - it.w / 2 - extra, Math.max(it.x1, it.x2) + it.w / 2 + extra, Math.max(it.y1, it.y2) + it.w / 2 + extra];
    }
    if (it.t === 'note') return [it.x, it.y, it.x + NOTE, it.y + NOTE];
    const box = this.boxOf(page), el = box && box.querySelector(`[data-id="${it.id}"]`);
    if (!el) return [it.x, it.y, it.x + 40, it.y + 20];
    const b = box.getBoundingClientRect(), r = el.getBoundingClientRect(), H = this.H();
    return [(r.left - b.left) / b.width * 1000, (r.top - b.top) / b.height * H, (r.right - b.left) / b.width * 1000, (r.bottom - b.top) / b.height * H];
  }
  hits(it, page, x, y, R) {
    if (it.t === 'ink') {
      const tol = R + it.w / 2, p = it.pts;
      if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= tol;
      for (let k = 0; k + 3 < p.length; k += 2) if (segDist(x, y, p[k], p[k + 1], p[k + 2], p[k + 3]) <= tol) return true;
      return false;
    }
    if (it.t === 'shape') return shapeSegs(it).some(s => segDist(x, y, ...s) <= R + it.w / 2);
    const [x0, y0, x1, y1] = this.bbox(it, page);
    return x >= x0 - R && x <= x1 + R && y >= y0 - R && y <= y1 + R;
  }
  hitTest(key, page, x, y, R) {
    const L = this.layers.get(key);
    if (!L) return null;
    for (let k = L.items.length - 1; k >= 0; k--) if (this.hits(L.items[k], page, x, y, R)) return L.items[k];
    return null;
  }
  eraseAt(a, x, y, e) {
    const L = this.layers.get(a.key);
    if (L) {
      let changed = false;
      L.items = L.items.filter((it, k) => {
        if (this.hits(it, a.page, x, y, ERASE_R)) { a.removed.push([k, it]); changed = true; return false; }
        return true;
      });
      if (changed) this.dirty(a.key);
    }
    if (this.r.isFlow) {
      const m = document.elementFromPoint(e.clientX, e.clientY)?.closest('mark.hl');
      const h = m && this.hls.get(m.dataset.hl);
      if (h) { a.hlRemoved.push(h); this._delHl(h.id); }
    }
  }
  drawSel() {
    if (!this.sel) return;
    const el = this.r.pageEl(this.sel.page);
    const box = el && el.querySelector(':scope > .anno');
    const it = this.findItem(this.sel.key, this.sel.id);
    if (!box || !it) return;
    const [x0, y0, x1, y1] = this.bbox(it, this.sel.page);
    box.querySelector('.g-sel').innerHTML = `<rect x="${x0 - 5}" y="${y0 - 5}" width="${x1 - x0 + 10}" height="${y1 - y0 + 10}" class="sel-box"/>`;
  }
  deleteSelected() {
    if (!this.sel) return false;
    const { key, page, id } = this.sel;
    this.sel = null;
    this.exec(this.removeItems(key, page, new Set([id])));
    return true;
  }
  async clearPage() {
    const vis = this.r.visiblePages();
    const targets = vis.map(i => ({ i, key: this.keyFor(i), L: this.layers.get(this.keyFor(i)) })).filter(x => x.L && x.L.items.length);
    let hlCount = 0;
    const hlList = [];
    if (this.r.isFlow) {
      for (const i of vis) {
        const el = this.r.pageEl(i);
        el?.querySelectorAll('mark.hl').forEach(m => {
          const r = m.getBoundingClientRect(), b = el.getBoundingClientRect();
          const h = this.hls.get(m.dataset.hl);
          if (h && r.width && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top && !hlList.includes(h)) hlList.push(h);
        });
      }
      hlCount = hlList.length;
    }
    const n = targets.reduce((s, x) => s + x.L.items.length, 0);
    if (!n && !hlCount) { this.toast('這一頁沒有註記'); return; }
    const ok = await this.dialog({
      title: '清除這一頁的註記？',
      html: `<p>會清掉看得到的頁面上 ${n} 個手寫／文字／便利貼${hlCount ? `、${hlCount} 個劃重點` : ''}。</p><p class="hint">清錯了可以按「↶ 復原」。</p>`,
      okText: '清除', danger: true,
    });
    if (!ok) return;
    const cmds = targets.map(x => this.removeItems(x.key, x.i, new Set(x.L.items.map(i => i.id))));
    this.exec({
      redo: () => { cmds.forEach(c => c.redo()); hlList.forEach(h => this._delHl(h.id)); },
      undo: () => { cmds.forEach(c => c.undo()); hlList.forEach(h => this._putHl(h)); },
      page: vis[0],
    });
  }

  /* ---------------- 文字框 ---------------- */
  newText(hit) {
    const p = this.prefs;
    const it = { id: uid(), t: 'text', x: hit.x, y: r1(hit.y - p.size * 0.7), c: p.color.text, size: p.size, font: p.font, text: '' };
    this.editText(hit.i, it, true);
  }
  editText(page, it, isNew) {
    const box = this.boxOf(page);
    let el = box.querySelector(`[data-id="${it.id}"]`);
    if (!el) {
      box.insertAdjacentHTML('beforeend', `<div class="anno-text" data-id="${it.id}" style="left:${it.x / 10}%;top:${it.y / this.H() * 100}%;max-width:${(1000 - it.x) / 10}%;color:${it.c};font-family:${esc((TEXT_FONTS[it.font] || TEXT_FONTS.sans).css)};font-size:calc(var(--u) * ${it.size})"></div>`);
      el = box.lastElementChild;
    }
    el.contentEditable = 'plaintext-only';
    el.classList.add('editing');
    el.spellcheck = false;
    this.editing = el;
    const key = this.keyFor(page);
    requestAnimationFrame(() => {
      el.focus();
      const rg = document.createRange(); rg.selectNodeContents(el); rg.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(rg);
    });
    el.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) { e.preventDefault(); el.blur(); }
    });
    el.addEventListener('blur', () => {
      this.editing = null;
      el.contentEditable = 'false';
      el.classList.remove('editing');
      const text = el.innerText.replace(/\n+$/, '');
      if (isNew) {
        if (text.trim()) this.exec(this.addItems(key, page, [{ ...it, text }]));
        else el.remove();
      } else if (!text.trim()) this.exec(this.removeItems(key, page, new Set([it.id])));
      else if (text !== it.text) this.exec(this.replaceItem(key, page, it, { ...it, text }));
      else this.refreshKey(key);
    }, { once: true });
  }

  /* ---------------- 便利貼 ---------------- */
  newNote(hit) {
    const it = { id: uid(), t: 'note', x: r1(Math.min(1000 - NOTE, hit.x - NOTE / 2)), y: r1(hit.y - NOTE / 2), c: this.prefs.color.note, text: '' };
    const key = this.keyFor(hit.i);
    this.exec(this.addItems(key, hit.i, [it]));
    const el = this.boxOf(hit.i).querySelector(`[data-id="${it.id}"]`);
    this.openNotePop(hit.i, it, el, true);
  }
  openNotePop(page, it, anchor, isNew) {
    const key = this.keyFor(page);
    const pop = this.pop(anchor, `
      <h4>📝 便利貼</h4>
      <textarea rows="5" placeholder="寫下想記的事…">${esc(it.text || '')}</textarea>
      <div class="chips">${NOTE_COLORS.map(c => `<button class="sw${c === it.c ? ' on' : ''}" data-c="${c}" style="--c:${c}"></button>`).join('')}</div>
      <div class="pop-actions"><button class="btn danger small" data-del>刪除</button><button class="btn brass small" data-ok>完成</button></div>`);
    pop.classList.add('note-pop');
    pop.style.setProperty('--c', it.c);
    let color = it.c, deleted = false;
    pop.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.c) { color = b.dataset.c; pop.style.setProperty('--c', color); pop.querySelectorAll('.sw').forEach(x => x.classList.toggle('on', x === b)); }
      if ('del' in b.dataset) {
        deleted = true;
        this.closePops();
        if (isNew) { this.undoStack.pop(); this.updateUndoButtons(); const L = this.layer(key, page); L.items = L.items.filter(i => i.id !== it.id); this.dirty(key); }
        else this.exec(this.removeItems(key, page, new Set([it.id])));
      }
      if ('ok' in b.dataset) this.closePops();
    });
    pop.onClose = () => {
      if (deleted) return;
      const text = pop.querySelector('textarea').value.trim();
      if (text === (it.text || '') && color === it.c) return;
      const after = { ...it, text, c: color };
      if (isNew) {   // 新貼的：直接改掉「新增」那一步，復原一次就整張不見
        const L = this.layer(key, page);
        const k = L.items.findIndex(i => i.id === it.id);
        if (k >= 0) L.items[k] = after;
        const cmd = this.undoStack[this.undoStack.length - 1];
        if (cmd) cmd.redo = () => { this.layer(key, page, true).items.push(after); this.dirty(key); };
        this.dirty(key);
      } else this.exec(this.replaceItem(key, page, it, after));
    };
    pop.querySelector('textarea').focus();
  }

  /* ---------------- 索引標籤 ---------------- */
  tabPage(t) {
    if (t.loc && this.r.isFlow) return this.r.src.pageOf(t.loc);
    return Math.min(this.r.n - 1, t.page || 0);
  }
  openTabPop(tab, anchor) {
    if (!this.book) return;
    const vis = this.r.visiblePages();
    const isNew = !tab;
    let page = tab ? this.tabPage(tab) : vis[vis.length - 1];
    const defLabel = p => {
      if (this.r.isFlow) { const ch = this.r.src.chapterOf(p); const t = this.r.src.chapters[ch].title; if (t) return t.slice(0, 12); }
      return `第 ${p + 1} 頁`;
    };
    let color = tab ? tab.c : TAB_COLORS[this.tabs.size % TAB_COLORS.length];
    const pop = this.pop(anchor, `
      <h4>🔖 ${isNew ? '貼索引標籤' : '索引標籤'}</h4>
      ${isNew && vis.length > 1 ? `<div class="row"><label>貼在</label><div class="chips">${vis.map(p =>
        `<button class="chip${p === page ? ' on' : ''}" data-p="${p}">第 ${p + 1} 頁</button>`).join('')}</div></div>` : `<p class="hint">第 ${page + 1} 頁</p>`}
      <input type="text" maxlength="30" placeholder="標籤文字" value="${esc(tab ? tab.label : defLabel(page))}">
      <div class="chips">${TAB_COLORS.map(c => `<button class="sw${c === color ? ' on' : ''}" data-c="${c}" style="--c:${c}"></button>`).join('')}</div>
      <div class="pop-actions">${isNew ? '<button class="btn small" data-x>取消</button>' : '<button class="btn danger small" data-del>撕掉</button><button class="btn small" data-go>翻到這頁</button>'}<button class="btn brass small" data-ok>${isNew ? '貼上' : '完成'}</button></div>`);
    const input = pop.querySelector('input');
    input.focus(); input.select();
    const save = () => {
      const label = input.value.trim() || defLabel(page);
      const rec = tab ? { ...tab, label, c: color } : { id: uid(), bookId: this.book.id, kind: 'tab', label, c: color, created: Date.now() };
      if (!tab || isNew) { if (this.r.isFlow) rec.loc = this.r.src.locate(page); else rec.page = page; }
      if (tab && label === tab.label && color === tab.c) return;
      this.exec({ redo: () => this._putTab(rec), undo: () => (tab ? this._putTab(tab) : this._delTab(rec.id)), page });
      if (isNew) this.toast(`已在第 ${page + 1} 頁貼上標籤「${label}」`);
    };
    pop.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.p) { page = +b.dataset.p; pop.querySelectorAll('[data-p]').forEach(x => x.classList.toggle('on', x === b)); if (!input.dataset.typed) input.value = defLabel(page); }
      if (b.dataset.c) { color = b.dataset.c; pop.querySelectorAll('.sw').forEach(x => x.classList.toggle('on', x === b)); }
      if ('ok' in b.dataset) { save(); pop.onClose = null; this.closePops(); }
      if ('x' in b.dataset) { pop.onClose = null; this.closePops(); }
      if ('go' in b.dataset) { pop.onClose = null; this.closePops(); this.r.goTo(page); }
      if ('del' in b.dataset) { pop.onClose = null; this.closePops(); this.exec({ redo: () => this._delTab(tab.id), undo: () => this._putTab(tab), page }); }
    });
    input.addEventListener('input', () => { input.dataset.typed = 1; });
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { save(); pop.onClose = null; this.closePops(); } if (e.key === 'Escape') { pop.onClose = null; this.closePops(); } });
    if (!isNew) pop.onClose = save;
  }
  _putTab(rec) { this.tabs.set(rec.id, rec); db.putNote(rec).catch(() => {}); this.layoutTabs(); }
  _delTab(id) { this.tabs.delete(id); db.deleteNote(id).catch(() => {}); this.layoutTabs(); }

  /** 標籤插在書的側邊：讀過的在翻過去的那一邊，看得到的頁貼在那一頁的外側 */
  layoutTabs(lw = this._lw || 0, rw = this._rw || 0) {
    this._lw = lw; this._rw = rw;
    const sizer = this.r.sizer;
    if (!sizer) return;
    let wrap = sizer.querySelector('.bm-tabs');
    if (!wrap) { wrap = document.createElement('div'); wrap.className = 'bm-tabs'; sizer.appendChild(wrap); }
    if (!this.book || !this.tabs.size) { wrap.innerHTML = ''; return; }
    const r = this.r, double = r.mode === 'double';
    const vis = r.visiblePages();
    const first = vis[0], last = vis[vis.length - 1];
    // 看得到的頁在左半邊還是右半邊
    const sideOfVisible = new Map();
    const js = r.visibleFlip(r.toFlip(r.page));
    if (double) {
      if (js.length === 2) { sideOfVisible.set(r.fromFlip(js[0]), 'l'); sideOfVisible.set(r.fromFlip(js[1]), 'r'); }
      else sideOfVisible.set(r.fromFlip(js[0]), js[0] === 0 ? 'r' : 'l');
    } else sideOfVisible.set(vis[0], r.rtl ? 'l' : 'r');
    const list = [...this.tabs.values()].map(t => ({ t, p: this.tabPage(t) })).sort((a, b) => a.p - b.p || a.t.created - b.t.created);
    const H = r.ph, slotH = 58, top0 = Math.round(H * 0.05);
    const slots = Math.max(1, Math.floor((H * 0.9) / slotH));
    wrap.innerHTML = '';
    list.forEach(({ t, p }, k) => {
      let side;
      if (sideOfVisible.has(p)) side = sideOfVisible.get(p);
      else if (p < first) side = r.rtl ? 'r' : 'l';
      else side = r.rtl ? 'l' : 'r';
      const b = document.createElement('button');
      b.className = 'bm-tab ' + side + (sideOfVisible.has(p) ? ' here' : '');
      b.style.setProperty('--c', t.c);
      b.style.top = top0 + (k % slots) * slotH + 'px';
      b.style[side === 'l' ? 'left' : 'right'] = -(26 + (side === 'l' ? lw : rw)) + 'px';
      if (side === 'r' && double && js.length === 1 && js[0] !== 0) b.style.right = `calc(50% - 26px)`;
      if (side === 'l' && double && js.length === 1 && js[0] === 0) b.style.left = `calc(50% - 26px)`;
      b.textContent = t.label.slice(0, 5);
      b.title = `🔖 ${t.label}（第 ${p + 1} 頁）`;
      b.dataset.id = t.id;
      b.onclick = () => (sideOfVisible.has(p) ? this.openTabPop(t, b) : r.goTo(p));
      wrap.appendChild(b);
    });
  }

  /* ---------------- 註記清單 ---------------- */
  async toggleNotes() {
    const panel = $('notesPanel');
    if (!panel.classList.contains('hidden')) { this.r.closePanels(); return; }
    this.r.closePanels();
    panel.classList.remove('hidden');
    await this.renderNotes();
  }
  /** 這本書全部的註記，一筆一列：{ kind, page, icon, text, sub, hl? }（註記清單、搜尋共用） */
  async noteEntries() {
    if (!this.book) return { rows: [], otherLayout: 0 };
    const r = this.r, tag = this.tag(), rows = [];
    for (const t of this.tabs.values()) rows.push({ kind: 'tab', page: this.tabPage(t), icon: `<b class="dot" style="background:${t.c}"></b>`, text: t.label || '', sub: '' });
    if (r.isFlow && this.hls.size) {
      const arr = [...this.hls.values()].sort((a, b) => a.ch - b.ch || a.s - b.s);
      const pages = await r.src.pagesOfOffsets(arr.map(h => ({ ch: h.ch, off: h.s })));
      arr.forEach((h, k) => rows.push({ kind: 'hl', page: pages[k], icon: `<b class="dot" style="background:${h.c}"></b>`, text: h.text.slice(0, 60), sub: h.note || '', hl: h.id, full: h.text + ' ' + (h.note || '') }));
    }
    let otherLayout = 0;
    for (const L of [...this.layers.values()].sort((a, b) => a.page - b.page)) {
      if (!L.items.length) continue;
      if (L.tag !== tag) { if (L.tag !== 'fixed') otherLayout++; continue; }
      const cnt = { ink: 0, hl: 0, shape: 0, text: 0 };
      for (const it of L.items) {
        if (it.t === 'note') rows.push({ kind: 'note', page: L.page, icon: '📝', text: it.text || '（空白便利貼）', sub: '', full: it.text || '' });
        else if (it.t === 'ink') cnt[it.tool === 'hl' ? 'hl' : 'ink']++;
        else cnt[it.t]++;
      }
      const parts = [cnt.ink && `${cnt.ink} 筆`, cnt.hl && `${cnt.hl} 道螢光筆`, cnt.shape && `${cnt.shape} 個形狀`, cnt.text && `${cnt.text} 個文字框`].filter(Boolean);
      const words = L.items.filter(i => i.t === 'text').map(i => i.text).join(' ');
      if (parts.length) rows.push({ kind: 'ink', page: L.page, icon: '✏️', text: parts.join('、'), sub: words.slice(0, 40), full: words });
    }
    return { rows, otherLayout };
  }
  noteRowHtml(x, q) {
    return `<button class="toc-item note-item${x.onPage ? ' on' : ''}" data-page="${x.page}"${x.hl ? ` data-hl="${x.hl}"` : ''}><i>${x.icon}</i><span>${markText(x.text, q)}${x.sub ? `<em>${markText(x.sub, q)}</em>` : ''}</span><small>${x.page + 1}</small></button>`;
  }
  /** 點清單裡的一列：跳過去、閃一下（寬螢幕清單留著，可以一筆一筆看） */
  jumpRow(b, panel) {
    this.r.goTo(+b.dataset.page);
    if (window.innerWidth <= 760 || panel === 'notes-close') this.r.closePanels();
    b.closest('.toc-list')?.querySelectorAll('.note-item.cur').forEach(x => x.classList.remove('cur'));
    b.classList.add('cur');
    if (b.dataset.hl) this.flashHl(b.dataset.hl);
  }
  flashHl(id) {
    let n = 0;
    const tick = () => {
      const ms = document.querySelectorAll(`mark.hl[data-hl="${id}"]`);
      if (!ms.length && ++n < 20) { setTimeout(tick, 150); return; }
      ms.forEach(m => { m.classList.add('flash'); setTimeout(() => m.classList.remove('flash'), 1600); });
    };
    setTimeout(tick, 700);
  }
  async renderNotes() {
    const list = $('notesList');
    if (!this.book) return;
    const q = norm($('notesFilter').value.trim());
    const byPage = $('notesSort').value === 'page';
    localStorage.setItem('err.notesSort', $('notesSort').value);
    const { rows, otherLayout } = await this.noteEntries();
    const vis = new Set(this.r.visiblePages());
    const shown = rows.filter(x => !q || norm(x.text + ' ' + (x.full || '') + ' ' + x.sub).includes(q));
    shown.forEach(x => { x.onPage = vis.has(x.page); });
    const KIND = [['tab', '🔖 索引標籤'], ['hl', '🖍 劃重點'], ['note', '📝 便利貼'], ['ink', '✏️ 手寫與文字']];
    const sec = (title, rs) => rs.length ? `<h5>${title}<small>${rs.length}</small></h5>` + rs.map(x => this.noteRowHtml(x, q)).join('') : '';
    let html;
    if (byPage) {
      const order = { tab: 0, hl: 1, note: 2, ink: 3 };
      html = sec('依頁碼', [...shown].sort((a, b) => a.page - b.page || order[a.kind] - order[b.kind]));
    } else {
      html = KIND.map(([k, title]) => sec(title, shown.filter(x => x.kind === k).sort((a, b) => a.page - b.page))).join('');
    }
    if (!rows.length) html = '<p class="empty-notes">這本書還沒有註記。<br>按「✏️ 註記」拿出畫筆，或按 🔖 貼索引標籤。</p>';
    else if (!shown.length) html = `<p class="empty-notes">註記裡沒有「${esc($('notesFilter').value.trim())}」。<br>要找書本內文，請按 🔍 搜尋。</p>`;
    if (otherLayout) html += `<p class="hint">另有 ${otherLayout} 頁手寫註記在別的排版（字型、字級）才看得到。</p>`;
    list.innerHTML = html;
    list.querySelector('.note-item.on')?.scrollIntoView({ block: 'nearest' });
    list.onclick = e => {
      const b = e.target.closest('.note-item');
      if (b) this.jumpRow(b);
    };
  }

  /* ---------------- 小視窗 ---------------- */
  pop(anchor, html, where) {
    this.closePops();
    const pop = document.createElement('div');
    pop.className = 'anno-pop';
    pop.innerHTML = html;
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    if (where === 'side') {
      pop.style.left = r.right + 10 + 'px';
      pop.style.top = Math.max(8, Math.min(r.top - 20, innerHeight - pop.offsetHeight - 8)) + 'px';
    } else {
      let top = r.bottom + 8;
      if (top + pop.offsetHeight > innerHeight - 8) top = Math.max(8, r.top - pop.offsetHeight - 8);
      pop.style.top = top + 'px';
      pop.style.left = Math.max(8, Math.min(r.left + r.width / 2 - pop.offsetWidth / 2, innerWidth - pop.offsetWidth - 8)) + 'px';
    }
    pop.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') this.closePops(); });
    return pop;
  }
  closePops() {
    document.querySelectorAll('.anno-pop').forEach(p => {
      p.remove();
      if (p.onClose) { const f = p.onClose; p.onClose = null; f(); }
    });
  }
  get popOpen() { return !!document.querySelector('.anno-pop'); }

  /* ---------------- 雷射筆、簡報筆（畫在螢幕上，不存） ---------------- */
  sizeFx() {
    const cv = $('fxCanvas'), st = this.r.stage;
    if (!cv || !st) return;
    const b = st.getBoundingClientRect(), pb = st.parentElement.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    Object.assign(cv.style, { left: b.left - pb.left + 'px', top: b.top - pb.top + 'px', width: b.width + 'px', height: b.height + 'px' });
    cv.width = Math.round(b.width * dpr); cv.height = Math.round(b.height * dpr);
    this.fxRect = b;
  }
  fxXY(e) { const b = this.fxRect || this.r.stage.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top, performance.now()]; }
  laserPoint(e) {
    const b = this.fxRect;
    if (!b || e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) { this.laserOut = true; return; }
    this.laserOut = false;
    this.laser.push(this.fxXY(e));
    this.startFx();
  }
  startFx() {
    if (this.fxRunning) return;
    this.sizeFx();
    this.fxRunning = true;
    const cv = $('fxCanvas'), g = cv.getContext('2d');
    const loop = () => {
      const now = performance.now(), dpr = devicePixelRatio || 1;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, cv.width, cv.height);
      g.lineCap = 'round'; g.lineJoin = 'round';
      // 簡報筆：放開 1.5 秒後 0.6 秒淡出
      this.temp = this.temp.filter(s => !s.end || now - s.end < 2100);
      for (const s of this.temp) {
        g.globalAlpha = s.end ? Math.max(0, Math.min(1, 1 - (now - s.end - 1500) / 600)) : 1;
        g.strokeStyle = s.c; g.lineWidth = s.w; g.shadowColor = s.c; g.shadowBlur = 6;
        g.beginPath();
        s.pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y)));
        if (s.pts.length === 1) g.lineTo(s.pts[0][0] + 0.1, s.pts[0][1]);
        g.stroke();
      }
      // 雷射筆：紅點＋0.35 秒的尾巴
      this.laser = this.laser.filter(p => now - p[2] < 350);
      if (this.tool === 'laser' && this.laser.length && !this.laserOut) {
        g.shadowColor = '#ff2020'; g.shadowBlur = 14;
        for (let k = 1; k < this.laser.length; k++) {
          const [x0, y0] = this.laser[k - 1], [x1, y1, t] = this.laser[k];
          g.globalAlpha = Math.max(0, 1 - (now - t) / 350) * 0.8;
          g.strokeStyle = '#ff3030'; g.lineWidth = 6;
          g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        }
        const [x, y] = this.laser[this.laser.length - 1];
        g.globalAlpha = 1; g.fillStyle = '#ff2a2a';
        g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#fff'; g.shadowBlur = 0;
        g.beginPath(); g.arc(x, y, 2.5, 0, Math.PI * 2); g.fill();
      } else if (this.tool === 'laser' && this.lastLaser && !this.laserOut) {
        const [x, y] = this.lastLaser;
        g.globalAlpha = 1; g.shadowColor = '#ff2020'; g.shadowBlur = 14; g.fillStyle = '#ff2a2a';
        g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fill();
      }
      if (this.laser.length) this.lastLaser = this.laser[this.laser.length - 1];
      g.globalAlpha = 1; g.shadowBlur = 0;
      if (this.tool === 'laser' || this.tool === 'temp' || this.temp.length) requestAnimationFrame(loop);
      else { g.clearRect(0, 0, cv.width, cv.height); this.fxRunning = false; this.lastLaser = null; }
    };
    requestAnimationFrame(loop);
  }

  /* ---------------- 鍵盤 ---------------- */
  onKey(e) {
    if (!this.book) return false;
    const k = e.key, ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (k === 'z' || k === 'Z')) { e.shiftKey ? this.redo() : this.undo(); return true; }
    if (ctrl && (k === 'y' || k === 'Y')) { this.redo(); return true; }
    if (ctrl || e.altKey) return false;
    if ((k === 'Delete' || k === 'Backspace') && this.sel) return this.deleteSelected();
    if (k === 'Escape') {
      if (this.popOpen) { this.closePops(); return true; }
      if (this.tool !== 'browse') { this.setTool('browse'); return true; }
      return false;
    }
    const map = { a: 'palette', v: 'browse', p: 'pen', h: 'hl', e: 'eraser', l: 'laser', b: 'tab', n: 'notes' };
    const what = map[k.toLowerCase()];
    if (!what) return false;
    if (what === 'palette') this.togglePalette();
    else if (what === 'tab') this.openTabPop(null, $('tabBtn'));
    else if (what === 'notes') this.toggleNotes();
    else this.setTool(what);
    return true;
  }
}

