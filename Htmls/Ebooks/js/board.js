// 白板（投影模式裡用）：講課時拿一張空白的紙來寫
// - 紙張：白紙、黑板、綠黑板、方格紙、橫線紙、座標格、田字格、五線譜；每一頁可以不同
// - 多頁：＋ 新增一頁、‹ › 換頁（翻頁器也能換）、刪頁、清除、存成圖片
// - 工具：筆、螢光筆、幾何形狀（11 種，按 Shift 畫正的）、文字、橡皮擦；復原／重做
// - 跟著這本書存起來（IndexedDB notes：kind 'board'，id＝書 id｜board），下次上課打開還在，也會跟著書櫃備份
// 座標：一頁＝1600×900（16:9），螢幕比例不同時置中，旁邊多出來的地方也能寫
import { db } from './db.js';
import { strokeD } from './annotate.js';

const $ = id => document.getElementById(id);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const r1 = v => Math.round(v * 10) / 10;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SVGNS = 'http://www.w3.org/2000/svg';
export const BW = 1600, BH = 900;

export const PAPERS = {
  white: { name: '白紙', dark: false, icon: '📄' },
  black: { name: '黑板', dark: true, icon: '⬛' },
  green: { name: '綠黑板', dark: true, icon: '🟩' },
  grid: { name: '方格紙', dark: false, icon: '▦' },
  lines: { name: '橫線紙', dark: false, icon: '☰' },
  coord: { name: '座標格', dark: false, icon: '✛' },
  tian: { name: '田字格', dark: false, icon: '田' },
  staff: { name: '五線譜', dark: false, icon: '𝄞' },
};
export const SHAPES = {
  line: ['／', '直線'], arrow: ['↗', '箭頭'], rect: ['▭', '長方形'], ellipse: ['◯', '圓形'],
  tri: ['△', '三角形'], rtri: ['◺', '直角三角形'], para: ['▱', '平行四邊形'], trap: ['⏢', '梯形'],
  rhom: ['◇', '菱形'], pent: ['⬠', '五邊形'], hex: ['⬡', '六邊形'],
};
const COLORS = {
  light: ['#222222', '#e03131', '#1c7ed6', '#2f9e44', '#f76707', '#7048e8'],
  dark: ['#ffffff', '#ffe066', '#ff8787', '#74c0fc', '#8ce99a', '#ffa94d'],
  hl: ['#ffe066', '#8ce99a', '#74c0fc', '#faa2c1'],
};
const WIDTHS = { pen: [3, 6, 12], hl: [20, 34, 52], shape: [3, 6, 12], text: [36, 56, 84], eraser: [14, 28, 56] };
const WNAME = ['細', '中', '粗'];
const TOOLS = { pen: '筆', hl: '螢光筆', shape: '形狀', text: '文字', eraser: '橡皮擦' };
const DEF = { tool: 'pen', shape: 'rect', fill: false, w: { pen: 1, hl: 1, shape: 1, text: 1, eraser: 1 }, c: { light: '#222222', dark: '#ffffff', hl: '#ffe066' } };
function loadPrefs() {
  const s = JSON.parse(localStorage.getItem('err.board') || '{}');
  return { ...DEF, ...s, w: { ...DEF.w, ...(s.w || {}) }, c: { ...DEF.c, ...(s.c || {}) } };
}

/* ---------------- 紙張 ---------------- */
const BIG = 'x="-6400" y="-6400" width="14400" height="13600"';   // 比任何螢幕比例都大
export function paperSvg(kind) {
  const P = (id, w, h, body, x = 0, y = 0) => `<pattern id="${id}" patternUnits="userSpaceOnUse" x="${x}" y="${y}" width="${w}" height="${h}">${body}</pattern>`;
  switch (kind) {
    case 'black': return `<rect ${BIG} fill="#1f2124"/>`;
    case 'green': return `<rect ${BIG} fill="#21473a"/>`;
    case 'grid': return `<defs>${P('bpG1', 40, 40, '<path d="M40 0H0V40" fill="none" stroke="#cfe2f6" stroke-width="1.2"/>')}${P('bpG2', 200, 200, '<path d="M200 0H0V200" fill="none" stroke="#9fc3ea" stroke-width="2"/>')}</defs>
      <rect ${BIG} fill="#fff"/><rect ${BIG} fill="url(#bpG1)"/><rect ${BIG} fill="url(#bpG2)"/>`;
    case 'lines': return `<defs>${P('bpL', 64, 64, '<path d="M0 63.5H64" stroke="#b6cbe4" stroke-width="1.6"/>', 0, 36)}</defs>
      <rect ${BIG} fill="#fffef8"/><rect ${BIG} fill="url(#bpL)"/><path d="M130 -6400V7200" stroke="#f0a4a4" stroke-width="2"/>`;
    case 'coord': {
      let t = '';
      for (let k = -19; k <= 19; k++) if (k) t += `<text x="${800 + k * 40}" y="472" text-anchor="middle">${k}</text>`;
      for (let k = -10; k <= 10; k++) if (k) t += `<text x="790" y="${450 - k * 40 + 5}" text-anchor="end">${k}</text>`;
      return `<defs>${P('bpC', 40, 40, '<path d="M40 0H0V40" fill="none" stroke="#d6e4f2" stroke-width="1.2"/>')}</defs>
      <rect ${BIG} fill="#fff"/><rect ${BIG} fill="url(#bpC)"/>
      <g stroke="#333" stroke-width="2.5" fill="none"><path d="M-6400 450H1588M1574 441L1590 450L1574 459"/><path d="M800 7200V12M791 26L800 10L809 26"/></g>
      <g fill="#555" font-size="15" font-family="Arial, sans-serif">${t}</g>
      <g fill="#222" font-size="24" font-style="italic" font-family="'Times New Roman', serif"><text x="1572" y="438">x</text><text x="812" y="30">y</text><text x="786" y="474" text-anchor="end" font-style="normal" font-size="17">O</text></g>`;
    }
    case 'tian': return `<defs>${P('bpT', 150, 150, '<rect x="1" y="1" width="148" height="148" fill="none" stroke="#e39a9a" stroke-width="2.2"/><path d="M75 4V146M4 75H146" stroke="#efb9b9" stroke-width="1.6" stroke-dasharray="7 6"/>', 50, 0)}</defs>
      <rect ${BIG} fill="#fff"/><rect ${BIG} fill="url(#bpT)"/>`;
    case 'staff': {
      let l = '';
      for (let k = 0; k < 5; k++) l += `<path d="M0 ${40 + k * 18}H160" stroke="#555" stroke-width="1.6"/>`;
      return `<defs>${P('bpS', 160, 150, l, 0, 0)}</defs><rect ${BIG} fill="#fff"/><rect ${BIG} fill="url(#bpS)"/>`;
    }
    default: return `<rect ${BIG} fill="#ffffff"/>`;
  }
}

/* ---------------- 形狀 ---------------- */
/** 按 Shift：直線、箭頭吸到 15°；其他變成正的（正方形、正圓、正三角形…） */
function constrain(s, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  if (s === 'line' || s === 'arrow') {
    const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12), L = Math.hypot(dx, dy);
    return [x1 + L * Math.cos(a), y1 + L * Math.sin(a)];
  }
  const m = Math.max(Math.abs(dx), Math.abs(dy));
  let w = m, h = m;
  if (s === 'tri') h = m * Math.sqrt(3) / 2;
  if (s === 'hex') h = m * Math.sqrt(3) / 2;
  return [x1 + Math.sign(dx || 1) * w, y1 + Math.sign(dy || 1) * h];
}
export function shapePoints(it) {
  const { x1, y1, x2, y2 } = it;
  const l = Math.min(x1, x2), r = Math.max(x1, x2), t = Math.min(y1, y2), b = Math.max(y1, y2);
  const w = r - l, h = b - t, cx = (l + r) / 2, cy = (t + b) / 2;
  const poly = (n, a0) => Array.from({ length: n }, (_, k) => {
    const a = a0 + k * 2 * Math.PI / n;
    return [cx + w / 2 * Math.cos(a), cy + h / 2 * Math.sin(a)];
  });
  switch (it.s) {
    case 'rect': return [[l, t], [r, t], [r, b], [l, b]];
    case 'tri': return [[cx, t], [r, b], [l, b]];
    case 'rtri': return [[x1, y1], [x1, y2], [x2, y2]];
    case 'para': return [[l + w * 0.25, t], [r, t], [r - w * 0.25, b], [l, b]];
    case 'trap': return [[l + w * 0.25, t], [r - w * 0.25, t], [r, b], [l, b]];
    case 'rhom': return [[cx, t], [r, cy], [cx, b], [l, cy]];
    case 'pent': {   // 正五邊形：上面一個尖，撐滿外框
      const p = poly(5, -Math.PI / 2), ys = p.map(q => q[1]), y0 = Math.min(...ys), y9 = Math.max(...ys);
      return y9 > y0 ? p.map(([x, y]) => [x, t + (y - y0) / (y9 - y0) * h]) : p;
    }
    case 'hex': return poly(6, 0).map(([x, y]) => [x, cy + (y - cy) / (Math.sqrt(3) / 2)]);
    default: return null;
  }
}
function arrowHead(it) {
  const a = Math.atan2(it.y2 - it.y1, it.x2 - it.x1), L = Math.max(18, it.w * 4.5);
  return [[it.x2 - L * Math.cos(a - 0.45), it.y2 - L * Math.sin(a - 0.45)], [it.x2 - L * Math.cos(a + 0.45), it.y2 - L * Math.sin(a + 0.45)]];
}
function itemSegs(it) {
  if (it.t === 'ink') {
    const p = it.pts, s = [];
    if (p.length === 2) return [[p[0], p[1], p[0], p[1]]];
    for (let k = 0; k + 3 < p.length; k += 2) s.push([p[k], p[k + 1], p[k + 2], p[k + 3]]);
    return s;
  }
  if (it.t === 'shape') {
    const { x1, y1, x2, y2 } = it;
    if (it.s === 'line') return [[x1, y1, x2, y2]];
    if (it.s === 'arrow') { const [h1, h2] = arrowHead(it); return [[x1, y1, x2, y2], [h1[0], h1[1], x2, y2], [h2[0], h2[1], x2, y2]]; }
    if (it.s === 'ellipse') {
      const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, rx = Math.abs(x2 - x1) / 2, ry = Math.abs(y2 - y1) / 2, s = [];
      for (let k = 0; k < 48; k++) {
        const a = k / 48 * Math.PI * 2, b = (k + 1) / 48 * Math.PI * 2;
        s.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a), cx + rx * Math.cos(b), cy + ry * Math.sin(b)]);
      }
      return s;
    }
    const p = shapePoints(it);
    return p.map((q, k) => [q[0], q[1], p[(k + 1) % p.length][0], p[(k + 1) % p.length][1]]);
  }
  return [];
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function textBox(it) {
  const lines = String(it.text || '').split('\n');
  const w = Math.max(...lines.map(s => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : 0.58), 0))) * it.size;
  return { x: it.x, y: it.y, w: Math.max(w, it.size), h: lines.length * it.size * 1.3 };
}
function hit(it, x, y, R) {
  if (it.t === 'text') { const b = textBox(it); return x > b.x - R && x < b.x + b.w + R && y > b.y - R && y < b.y + b.h + R; }
  if (it.t === 'shape' && it.f && it.s !== 'line' && it.s !== 'arrow') {   // 有填色：點在裡面也算
    const b = { l: Math.min(it.x1, it.x2), r: Math.max(it.x1, it.x2), t: Math.min(it.y1, it.y2), b: Math.max(it.y1, it.y2) };
    if (x > b.l && x < b.r && y > b.t && y < b.b) return true;
  }
  const R2 = R + (it.w || 0) / 2;
  return itemSegs(it).some(s => segDist(x, y, ...s) <= R2);
}

export function itemSvg(it) {
  if (it.t === 'text') {
    const lines = String(it.text || '').split('\n');
    return `<text x="${it.x}" y="${it.y}" fill="${it.c}" font-size="${it.size}" data-id="${it.id}" font-family="'Microsoft JhengHei','Noto Sans TC',sans-serif">${lines.map((s, k) =>
      `<tspan x="${it.x}" dy="${k ? it.size * 1.3 : it.size * 0.95}">${esc(s) || ' '}</tspan>`).join('')}</text>`;
  }
  const a = `stroke="${it.c}" stroke-width="${it.w}" stroke-linecap="round" stroke-linejoin="round" data-id="${it.id}"`;
  if (it.t === 'ink') return `<path d="${strokeD(it.pts)}" fill="none" ${a}${it.tool === 'hl' ? ' opacity="0.45"' : ''}/>`;
  if (it.t !== 'shape') return '';
  const fill = it.f ? `fill="${it.c}" fill-opacity="0.18"` : 'fill="none"';
  const { x1, y1, x2, y2 } = it;
  if (it.s === 'line') return `<path d="M${x1} ${y1}L${x2} ${y2}" fill="none" ${a}/>`;
  if (it.s === 'arrow') {
    const [h1, h2] = arrowHead(it);
    return `<path d="M${x1} ${y1}L${x2} ${y2}M${r1(h1[0])} ${r1(h1[1])}L${x2} ${y2}L${r1(h2[0])} ${r1(h2[1])}" fill="none" ${a}/>`;
  }
  if (it.s === 'ellipse') return `<ellipse cx="${(x1 + x2) / 2}" cy="${(y1 + y2) / 2}" rx="${Math.abs(x2 - x1) / 2}" ry="${Math.abs(y2 - y1) / 2}" ${fill} ${a}/>`;
  return `<polygon points="${shapePoints(it).map(p => r1(p[0]) + ',' + r1(p[1])).join(' ')}" ${fill} ${a}/>`;
}

/* ---------------- 白板 ---------------- */
export class Board {
  constructor(reader) {
    this.r = reader;
    this.on = false;
    this.prefs = loadPrefs();
    this.bookId = null;
    this.pages = [];
    this.cur = 0;
    this.undoStack = [];
    this.redoStack = [];
    this.act = null;
    this.bind();
  }

  get page() { return this.pages[this.cur]; }
  get dark() { return !!(PAPERS[this.page && this.page.paper] || {}).dark; }
  savePrefs() { localStorage.setItem('err.board', JSON.stringify(this.prefs)); }

  bind() {
    const root = $('board'), svg = $('boardSvg');
    // 白板上的滑鼠、觸控、滾輪都不要傳到書（不會翻頁、拖曳、縮放）；投影工具列一樣會醒過來
    for (const ev of ['pointerdown', 'pointermove', 'pointerup', 'click', 'wheel', 'touchstart', 'touchmove', 'touchend', 'dblclick', 'contextmenu']) {
      root.addEventListener(ev, e => {
        e.stopPropagation();
        if (ev === 'pointermove' || ev === 'pointerdown') this.r.present.showUi();
        if (ev === 'wheel' || ev === 'contextmenu') e.preventDefault();
      }, { passive: false });
    }
    svg.addEventListener('pointerdown', e => this.down(e));
    svg.addEventListener('pointermove', e => this.move(e));
    svg.addEventListener('pointerup', e => this.up(e));
    svg.addEventListener('pointercancel', e => this.up(e, true));
    $('boardBar').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.bt) {
        const t = b.dataset.bt;
        if (t === 'shape' && this.prefs.tool === 'shape') this.openPop('shape', b);
        else if (t === this.prefs.tool && t !== 'eraser') this.openPop('width', b);
        else this.setTool(t);
      } else if (b.dataset.c) this.setColor(b.dataset.c);
      else this.action(b.dataset.b, b);
    });
    $('boardPop').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.paper) { this.setPaper(b.dataset.paper); this.closePop(); }
      else if (b.dataset.shape) { this.prefs.shape = b.dataset.shape; this.savePrefs(); this.setTool('shape'); this.closePop(); }
      else if (b.dataset.fill != null) { this.prefs.fill = !this.prefs.fill; this.savePrefs(); this._pop = null; this.openPop('shape', $('boardBar').querySelector('[data-bt="shape"]')); }
      else if (b.dataset.w != null) { this.prefs.w[this.prefs.tool] = +b.dataset.w; this.savePrefs(); this.sync(); this.closePop(); }
      else if (b.dataset.m) { this.closePop(); this.action(b.dataset.m); }
    });
    document.addEventListener('pointerdown', e => {
      if (!e.target.closest('#boardPop, #boardBar')) this.closePop();
    }, true);
    window.addEventListener('resize', () => { if (this.on) this.commitText(); });
  }

  /* ---------------- 開／關 ---------------- */
  async ensureLoaded() {
    const id = this.r.book && this.r.book.id;
    if (!id || this.bookId === id) return;
    this.flush();
    this.bookId = id;
    this.undoStack = []; this.redoStack = [];
    const rec = await db.getNote(id + '|board').catch(() => null);
    this.pages = rec && rec.pages && rec.pages.length ? rec.pages : [{ id: uid(), paper: 'white', items: [] }];
    this.cur = rec ? Math.min(rec.cur || 0, this.pages.length - 1) : 0;
  }
  /** paper：從黑畫面／白畫面過來時，用那種紙 */
  async open(paper) {
    if (!this.r.isOpen) return;
    await this.ensureLoaded();
    if (paper && this.page.paper !== paper) {
      if (!this.page.items.length) this.page.paper = paper;
      else { this.pages.push({ id: uid(), paper, items: [] }); this.cur = this.pages.length - 1; }
      this.dirty(false);
    }
    this.on = true;
    $('board').classList.remove('hidden');
    $('readerView').classList.add('board-on');
    this.setTool(this.prefs.tool);
    this.render();
  }
  close() {
    if (!this.on) return;
    this.commitText();
    this.closePop();
    this.on = false;
    this.act = null;
    $('board').classList.add('hidden');
    $('readerView').classList.remove('board-on');
    this.flush();
  }
  toggle() { this.on ? this.close() : this.open(); }
  /** 換書：存好、清掉 */
  reset() { this.close(); this.flush(); this.bookId = null; this.pages = []; }

  /* ---------------- 存檔、復原 ---------------- */
  snapshot() { return JSON.stringify({ pages: this.pages, cur: this.cur }); }
  /** 改東西之前先記一份（復原用） */
  remember() {
    this.undoStack.push(this.snapshot());
    if (this.undoStack.length > 120) this.undoStack.shift();
    this.redoStack = [];
  }
  restore(s) { const o = JSON.parse(s); this.pages = o.pages; this.cur = Math.min(o.cur, this.pages.length - 1); this.dirty(); }
  undo() { if (!this.undoStack.length) return; this.commitText(); this.redoStack.push(this.snapshot()); this.restore(this.undoStack.pop()); }
  redo() { if (!this.redoStack.length) return; this.commitText(); this.undoStack.push(this.snapshot()); this.restore(this.redoStack.pop()); }
  dirty(render = true) {
    clearTimeout(this._save);
    this._save = setTimeout(() => this.flush(), 500);
    this._pending = true;
    if (render && this.on) this.render();
  }
  flush() {
    clearTimeout(this._save);
    if (!this._pending || !this.bookId) return;
    this._pending = false;
    const id = this.bookId + '|board';
    const empty = this.pages.length === 1 && !this.pages[0].items.length && this.pages[0].paper === 'white';
    (empty ? db.deleteNote(id) : db.putNote({ id, bookId: this.bookId, kind: 'board', pages: this.pages, cur: this.cur, updated: Date.now() }))
      .catch(err => { console.warn('白板沒存好', err); this.r.toast('白板沒存好：' + (err.message || err), true); });
  }

  /* ---------------- 頁 ---------------- */
  go(k) {
    k = Math.max(0, Math.min(this.pages.length - 1, k));
    if (k === this.cur) return false;
    this.commitText();
    this.cur = k;
    this.dirty();
    return true;
  }
  next() {
    if (!this.go(this.cur + 1)) this.r.toast('已經是最後一頁，按 ＋ 可以再加一頁');
  }
  prev() { this.go(this.cur - 1); }
  addPage() {
    this.commitText();
    this.remember();
    this.pages.splice(this.cur + 1, 0, { id: uid(), paper: this.page.paper, items: [] });
    this.cur++;
    this.dirty();
  }
  deletePage() {
    this.commitText();
    this.remember();
    if (this.pages.length === 1) { this.page.items = []; }
    else { this.pages.splice(this.cur, 1); this.cur = Math.min(this.cur, this.pages.length - 1); }
    this.dirty();
    this.r.toast('刪掉了，按 ↶ 可以拿回來');
  }
  clearPage() {
    if (!this.page.items.length) return;
    this.commitText();
    this.remember();
    this.page.items = [];
    this.dirty();
    this.r.toast('清好了，按 ↶ 可以拿回來');
  }
  setPaper(p) {
    if (!PAPERS[p] || p === this.page.paper) return;
    this.remember();
    const was = this.dark;
    this.page.paper = p;
    if (was !== this.dark) this.sync();
    this.dirty();
  }

  /* ---------------- 工具 ---------------- */
  setTool(t) {
    if (!TOOLS[t]) t = 'pen';
    this.commitText();
    this.prefs.tool = t;
    this.savePrefs();
    this.closePop();
    this.sync();
  }
  colorKey() { return this.prefs.tool === 'hl' ? 'hl' : this.dark ? 'dark' : 'light'; }
  color() {
    const k = this.colorKey(), c = this.prefs.c[k];
    return COLORS[k].includes(c) ? c : COLORS[k][0];
  }
  setColor(c) {
    this.prefs.c[this.colorKey()] = c;
    this.savePrefs();
    if (this.prefs.tool === 'eraser') this.setTool('pen');
    else this.sync();
  }
  width() { const t = this.prefs.tool; return WIDTHS[t][this.prefs.w[t] ?? 1]; }

  sync() {
    if (!this.page) return;
    const t = this.prefs.tool, bar = $('boardBar');
    bar.querySelectorAll('[data-bt]').forEach(b => b.classList.toggle('on', b.dataset.bt === t));
    bar.querySelector('[data-bt="shape"]').textContent = SHAPES[this.prefs.shape][0];
    const k = this.colorKey(), cur = this.color();
    $('boardColors').innerHTML = t === 'eraser' ? '' : COLORS[k].map(c =>
      `<button data-c="${c}" class="${c === cur ? 'on' : ''}" style="--c:${c}" title="${c}"></button>`).join('');
    $('boardSvg').style.cursor = t === 'text' ? 'text' : t === 'eraser' ? 'cell' : 'crosshair';
    $('boardPage').textContent = (this.cur + 1) + ' / ' + this.pages.length;
    bar.querySelector('[data-b="undo"]').disabled = !this.undoStack.length;
    bar.querySelector('[data-b="redo"]').disabled = !this.redoStack.length;
    bar.querySelector('[data-b="paper"]').textContent = PAPERS[this.page ? this.page.paper : 'white'].icon;
    $('board').classList.toggle('dark', this.dark);
  }

  action(a, btn) {
    if (a === 'prev') this.prev();
    else if (a === 'next') this.next();
    else if (a === 'add') this.addPage();
    else if (a === 'paper') this.openPop('paper', btn);
    else if (a === 'undo') this.undo();
    else if (a === 'redo') this.redo();
    else if (a === 'more') this.openPop('more', btn);
    else if (a === 'clear') this.clearPage();
    else if (a === 'delpage') this.deletePage();
    else if (a === 'save') this.saveImage();
    else if (a === 'timer') this.r.timer.openSetup(btn);
    else if (a === 'close') this.close();
    this.sync();
  }

  /* ---------------- 小視窗 ---------------- */
  openPop(kind, anchor) {
    const pop = $('boardPop');
    if (this._pop === kind && !pop.classList.contains('hidden')) { this.closePop(); return; }
    let h = '';
    if (kind === 'paper') {
      h = '<div class="bp-title">紙張（這一頁）</div><div class="bp-papers">' + Object.entries(PAPERS).map(([k, p]) =>
        `<button data-paper="${k}" class="${this.page.paper === k ? 'on' : ''}"><svg viewBox="560 270 480 270">${paperSvg(k).replace(/id="bp/g, 'id="tp' + k).replace(/url\(#bp/g, 'url(#tp' + k)}</svg><span>${p.name}</span></button>`).join('') + '</div>';
    } else if (kind === 'shape') {
      h = '<div class="bp-title">形狀（按住 Shift 畫正的）</div><div class="bp-shapes">' + Object.entries(SHAPES).map(([k, [ic, name]]) =>
        `<button data-shape="${k}" class="${this.prefs.shape === k ? 'on' : ''}" title="${name}"><b>${ic}</b><span>${name}</span></button>`).join('') +
        `</div><button class="bp-row ${this.prefs.fill ? 'on' : ''}" data-fill="1">${this.prefs.fill ? '☑' : '☐'} 塗上淡淡的顏色</button>`;
    } else if (kind === 'width') {
      const t = this.prefs.tool, cur = this.prefs.w[t] ?? 1;
      const label = t === 'text' ? ['小', '中', '大'] : WNAME;
      h = `<div class="bp-title">${TOOLS[t]}：${t === 'text' ? '字的大小' : '粗細'}</div><div class="bp-widths">` + WIDTHS[t].map((w, k) =>
        `<button data-w="${k}" class="${cur === k ? 'on' : ''}"><i style="width:${Math.min(30, t === 'text' ? w / 3 : w / 1.4 + 3)}px;height:${Math.min(30, t === 'text' ? w / 3 : w / 1.4 + 3)}px"></i>${label[k]}</button>`).join('') + '</div>';
    } else if (kind === 'more') {
      h = `<button class="bp-row" data-m="save">🖼 這一頁存成圖片</button>
        <button class="bp-row" data-m="clear">🧹 清除這一頁</button>
        <button class="bp-row" data-m="delpage">🗑 刪除這一頁</button>`;
    }
    pop.innerHTML = h;
    pop.classList.remove('hidden');
    this._pop = kind;
    const a = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(innerWidth - pr.width - 8, a.left + a.width / 2 - pr.width / 2)) + 'px';
    pop.style.top = Math.max(8, a.top - pr.height - 10) + 'px';
  }
  closePop() { $('boardPop').classList.add('hidden'); this._pop = null; }
  get popOpen() { return !$('boardPop').classList.contains('hidden'); }

  /* ---------------- 畫面 ---------------- */
  render() {
    if (!this.on) return;
    const p = this.page;
    $('boardSvg').innerHTML = `<g class="bd-paper">${paperSvg(p.paper)}</g><g class="bd-items">${p.items.map(itemSvg).join('')}</g><g class="bd-act"></g>`;
    this.sync();
  }
  drawAct() {
    const g = $('boardSvg').querySelector('.bd-act');
    if (g) g.innerHTML = this.act && this.act.item ? itemSvg(this.act.item) : '';
  }

  /* ---------------- 畫 ---------------- */
  pt(e) {
    const m = $('boardSvg').getScreenCTM();
    if (!m) return [0, 0];
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return [r1(p.x), r1(p.y)];
  }
  down(e) {
    if (e.button > 0) return;
    this.closePop();
    const [x, y] = this.pt(e), t = this.prefs.tool;
    if (t === 'text') {
      if (this._ed) { e.preventDefault(); this.commitText(); return; }   // 正在打字：點旁邊＝打完，不會又開一個新的
      const old = [...this.page.items].reverse().find(it => it.t === 'text' && hit(it, x, y, 6));
      e.preventDefault();
      this.editText(old || null, x, y);
      return;
    }
    this.commitText();
    $('boardSvg').setPointerCapture(e.pointerId);
    if (t === 'eraser') {
      this.act = { kind: 'erase', id: e.pointerId, before: this.snapshot(), n: 0 };
      this.eraseAt(x, y);
    } else if (t === 'shape') {
      this.act = { kind: 'shape', id: e.pointerId, item: { id: uid(), t: 'shape', s: this.prefs.shape, x1: x, y1: y, x2: x, y2: y, c: this.color(), w: this.width(), f: this.prefs.fill } };
    } else {
      this.act = { kind: 'ink', id: e.pointerId, item: { id: uid(), t: 'ink', tool: t, c: this.color(), w: this.width(), pts: [x, y] } };
    }
    this.drawAct();
  }
  move(e) {
    const a = this.act;
    if (!a || a.id !== e.pointerId) return;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (evs.length ? evs : [e])) {
      const [x, y] = this.pt(ev);
      if (a.kind === 'erase') this.eraseAt(x, y);
      else if (a.kind === 'shape') {
        let [x2, y2] = [x, y];
        if (e.shiftKey) [x2, y2] = constrain(a.item.s, a.item.x1, a.item.y1, x, y);
        a.item.x2 = r1(x2); a.item.y2 = r1(y2);
      } else {
        const p = a.item.pts, lx = p[p.length - 2], ly = p[p.length - 1];
        if (Math.hypot(x - lx, y - ly) >= 1.5) p.push(x, y);
      }
    }
    if (a.kind !== 'erase') this.drawAct();
  }
  up(e, cancel) {
    const a = this.act;
    if (!a || a.id !== e.pointerId) return;
    this.act = null;
    if (a.kind === 'erase') {
      if (a.n) { this.undoStack.push(a.before); this.redoStack = []; this.dirty(); }
      return;
    }
    this.drawAct();
    if (cancel) return;
    const it = a.item;
    if (it.t === 'shape' && Math.hypot(it.x2 - it.x1, it.y2 - it.y1) < 4) return;   // 只是點一下
    this.remember();
    this.page.items.push(it);
    this.dirty();
  }
  eraseAt(x, y) {
    const R = this.width() / 2, items = this.page.items;
    const keep = items.filter(it => !hit(it, x, y, R));
    if (keep.length === items.length) return;
    this.act.n += items.length - keep.length;
    this.page.items = keep;
    this.render();
  }

  /* ---------------- 文字 ---------------- */
  editText(old, x, y) {
    this.commitText();
    const size = old ? old.size : this.width(), c = old ? old.c : this.color();
    const ta = document.createElement('textarea');
    ta.className = 'board-text';
    ta.value = old ? old.text : '';
    ta.placeholder = '打字…（Esc 或點旁邊完成）';
    const m = $('boardSvg').getScreenCTM(), k = m ? m.a : 1;
    const px = old ? old.x : x, py = old ? old.y : y - size * 0.6;
    const sp = new DOMPoint(px, py).matrixTransform(m);
    Object.assign(ta.style, { left: sp.x + 'px', top: sp.y + 'px', fontSize: size * k + 'px', color: c, caretColor: c });
    $('board').appendChild(ta);
    this._ed = { ta, old, x: px, y: py, size, c };
    if (old) this.renderHide(old.id);
    const fit = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; ta.style.width = 'auto'; ta.style.width = Math.max(120, ta.scrollWidth + 8) + 'px'; };
    ta.addEventListener('input', fit);
    ta.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); this.commitText(); }
    });
    ta.addEventListener('blur', () => setTimeout(() => { if (this._ed && this._ed.ta === ta) this.commitText(); }, 0));
    fit();
    setTimeout(() => ta.focus(), 0);
  }
  renderHide(id) { const el = $('boardSvg').querySelector(`[data-id="${id}"]`); if (el) el.style.display = 'none'; }
  commitText() {
    const ed = this._ed;
    if (!ed) return;
    this._ed = null;
    const text = ed.ta.value.replace(/\s+$/, '');
    ed.ta.remove();
    const old = ed.old;
    if (old && old.text === text) { this.render(); return; }
    if (!old && !text) return;
    this.remember();
    if (old) {
      this.page.items = this.page.items.filter(i => i.id !== old.id);
      if (text) this.page.items.push({ ...old, text });
    } else {
      this.page.items.push({ id: uid(), t: 'text', x: r1(ed.x), y: r1(ed.y), text, c: ed.c, size: ed.size });
    }
    this.dirty();
  }

  /* ---------------- 存成圖片 ---------------- */
  async saveImage() {
    this.commitText();
    const p = this.page;
    const svg = `<svg xmlns="${SVGNS}" width="${BW}" height="${BH}" viewBox="0 0 ${BW} ${BH}">${paperSvg(p.paper)}${p.items.map(itemSvg).join('')}</svg>`;
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('畫不出來')); img.src = url; });
      const cv = document.createElement('canvas');
      cv.width = 1920; cv.height = 1080;
      cv.getContext('2d').drawImage(img, 0, 0, 1920, 1080);
      const blob = await new Promise(ok => cv.toBlob(ok, 'image/png'));
      const a = document.createElement('a');
      const title = (this.r.book && this.r.book.title || '白板').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40);
      a.href = URL.createObjectURL(blob);
      a.download = `白板_${title}_第${this.cur + 1}頁.png`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      this.r.toast('🖼 已存成圖片：' + a.download);
    } catch (err) {
      this.r.toast('存不成圖片：' + (err.message || err), true);
    } finally { URL.revokeObjectURL(url); }
  }

  /* ---------------- 鍵盤 ---------------- */
  onKey(e) {
    const k = e.key, ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (k === 'z' || k === 'Z')) { e.shiftKey ? this.redo() : this.undo(); this.sync(); return true; }
    if (ctrl && (k === 'y' || k === 'Y')) { this.redo(); this.sync(); return true; }
    if (ctrl || e.altKey) return false;
    if (k === 'Escape') { if (this.popOpen) this.closePop(); else this.close(); return true; }
    if (k === 'PageDown' || k === 'ArrowRight' || k === 'ArrowDown' || k === ' ') { this.next(); return true; }
    if (k === 'PageUp' || k === 'ArrowLeft' || k === 'ArrowUp') { this.prev(); return true; }
    const map = { p: 'pen', h: 'hl', e: 'eraser', t: 'text', g: 'shape' };
    const kk = k.toLowerCase();
    if (map[kk]) { this.setTool(map[kk]); return true; }
    if (kk === 'n') { this.addPage(); this.sync(); return true; }
    if (kk === 'd') { this.close(); return true; }
    if (k === 'Delete') { this.clearPage(); this.sync(); return true; }
    return false;
  }
}
