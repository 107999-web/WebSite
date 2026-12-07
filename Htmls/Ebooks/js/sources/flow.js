// 流動版面書（EPUB、TXT）：用 CSS 多欄把每一章切成固定大小的頁面
// 橫排：欄往右延伸，第 k 頁＝往左移 k 欄；直排（vertical-rl）：欄往下延伸，第 k 頁＝往上移 k 欄

export const FONTS = {
  serif: { name: '明體', css: '"Noto Serif TC", "Source Han Serif TC", "PMingLiU", "MingLiU", serif' },
  sans:  { name: '黑體', css: '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif' },
  kai:   { name: '楷體', css: '"DFKai-SB", "BiauKai", "標楷體", "TW-Kai", "KaiTi", serif' },
  bpmf:  { name: '注音明體', css: '"BpmfZihiSerif", "Bpmf Zihi Serif", "Noto Serif TC", serif', note: '需要安裝「字咍注音」字型' },
  bpmfk: { name: '注音楷體', css: '"BpmfZihiKaiStd", "Bpmf Zihi Kai Std", "DFKai-SB", serif', note: '需要安裝「字咍注音」字型' },
};

export const TEXT_DEFAULTS = { font: 'serif', size: 19, lh: 1.9 };

const GAP = 48;

function geometry(w, h) {
  const mx = Math.round(Math.max(18, w * 0.085));
  const mt = Math.round(Math.max(26, h * 0.07));
  const mb = Math.round(Math.max(28, h * 0.075));
  return { w, h, mx, mt, mb, colW: w - mx * 2, colH: h - mt - mb };
}

function flowStyle(g, opts, vertical) {
  const f = (FONTS[opts.font] || FONTS.serif).css;
  return `width:${g.colW}px;height:${g.colH}px;` +
    `column-width:${vertical ? g.colH : g.colW}px;column-gap:${GAP}px;column-fill:auto;` +
    `font-family:${f};font-size:${opts.size}px;line-height:${opts.lh};` +
    `--img-max-h:${Math.floor((vertical ? g.colW : g.colH) * 0.96)}px;--img-max-w:${Math.floor((vertical ? g.colH : g.colW) * 0.98)}px;`;
}

const yieldUi = () => new Promise(r => setTimeout(r, 0));

export class FlowBook {
  /**
   * @param {{chapters: {title:string, html:string, ids?:string[]}[], toc: {title, ch, frag?, level}[],
   *          vertical: boolean, rtl: boolean, title: string, author: string, onDestroy?: Function}} o
   */
  constructor(o) {
    this.kind = 'flow';
    this.chapters = o.chapters;
    this.tocSrc = o.toc || [];
    this.vertical = !!o.vertical;
    this.rtl = !!o.rtl;
    this.meta = { title: o.title || '', author: o.author || '' };
    this.coverBlob = o.coverBlob || null;
    this.ratio = 0.68;
    this.onDestroy = o.onDestroy;
    this.key = '';
    this.pageCount = 0;
    this.starts = [];
    this.counts = [];
    this.anchorPage = new Map();   // `${ch}#${frag}` → 章內第幾頁
    this.toc = [];
    this.templates = new Map();
  }

  async getMeta() { return this.meta; }
  async getToc() { return this.toc; }

  tpl(ch) {
    let t = this.templates.get(ch);
    if (!t) {
      t = document.createElement('template');
      t.innerHTML = this.chapters[ch].html;
      this.templates.set(ch, t);
      if (this.templates.size > 40) this.templates.delete(this.templates.keys().next().value);
    }
    return t.content.cloneNode(true);
  }

  /** 搜尋用：第 ch 章的純文字（和劃重點的「章內第幾個字」算法相同） */
  chapterText(ch) {
    if (!this._texts) this._texts = [];
    if (this._texts[ch] == null) {
      const t = document.createElement('template');
      t.innerHTML = this.chapters[ch].html;
      this._texts[ch] = t.content.textContent;
    }
    return this._texts[ch];
  }

  /** 依頁面大小與字型排版；回傳總頁數 */
  async paginate(w, h, opts, onProgress = () => {}) {
    const key = JSON.stringify([w, h, opts.font, opts.size, opts.lh, this.vertical]);
    if (key === this.key) return this.pageCount;
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    const g = geometry(w, h);
    this.g = g; this.opts = { ...opts };

    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:-30000px;top:0;visibility:hidden;pointer-events:none;';
    const flow = document.createElement('div');
    flow.className = 'flow' + (this.vertical ? ' v' : '');
    flow.style.cssText = flowStyle(g, opts, this.vertical) + 'overflow:hidden;';
    box.appendChild(flow);
    document.body.appendChild(box);

    // 目錄裡用到的錨點（ch → [frag]）
    const wantFrag = new Map();
    for (const t of this.tocSrc) if (t.frag) {
      if (!wantFrag.has(t.ch)) wantFrag.set(t.ch, []);
      wantFrag.get(t.ch).push(t.frag);
    }

    const counts = [];
    this.anchorPage.clear();
    const step = this.vertical ? g.colH + GAP : g.colW + GAP;
    const t0 = performance.now();
    let lastYield = t0;
    try {
      for (let i = 0; i < this.chapters.length; i++) {
        flow.textContent = '';
        flow.appendChild(this.tpl(i));
        const end = document.createElement('span');
        end.className = 'flow-end';
        flow.appendChild(end);
        await waitImages(flow);
        const fr = flow.getBoundingClientRect();
        const pageOfRect = r => Math.max(0, Math.floor(((this.vertical ? r.top - fr.top : r.left - fr.left) + 1) / step));
        const pageOf = el => pageOfRect(el.getBoundingClientRect());
        // 用「最後一個字」量頁數：最後一段剛好填滿一欄時，空的結尾標記會被擠到下一欄，多出一張空白頁
        const lastRect = lastContentRect(flow);
        counts.push((lastRect ? pageOfRect(lastRect) : pageOf(end)) + 1);
        for (const frag of wantFrag.get(i) || []) {
          const el = flow.querySelector('#' + CSS.escape(frag)) || flow.querySelector(`[name="${CSS.escape(frag)}"]`);
          if (el) this.anchorPage.set(i + '#' + frag, pageOf(el));
        }
        const now = performance.now();
        if (now - lastYield > 60) { onProgress((i + 1) / this.chapters.length); await yieldUi(); lastYield = performance.now(); }
      }
    } finally {
      box.remove();
    }
    this.counts = counts;
    this.starts = [];
    let s = 0;
    for (const c of counts) { this.starts.push(s); s += c; }
    this.pageCount = s;
    this.toc = this.tocSrc.map(t => ({
      title: t.title, level: t.level || 0,
      page: (this.starts[t.ch] || 0) + (t.frag ? (this.anchorPage.get(t.ch + '#' + t.frag) || 0) : 0),
    }));
    this.key = key;
    this.layoutMs = Math.round(performance.now() - t0);
    return s;
  }

  chapterOf(p) {
    let lo = 0, hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= p) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  locate(p) {
    const ch = this.chapterOf(p);
    return { ch, frac: (p - this.starts[ch]) / this.counts[ch] };
  }
  pageOf(loc) {
    if (!loc || !(loc.ch in this.counts)) return 0;
    return this.starts[loc.ch] + Math.min(this.counts[loc.ch] - 1, Math.floor(loc.frac * this.counts[loc.ch] + 1e-6));
  }

  /** 把第 p 頁放進頁面元素（zoom＝整頁縮放倍率） */
  fillPage(p, el, zoom = 1) {
    const g = this.g;
    const ch = this.chapterOf(p);
    const k = p - this.starts[ch];
    const step = (this.vertical ? g.colH : g.colW) + GAP;
    const tp = document.createElement('div');
    tp.className = 'tp' + (this.vertical ? ' v' : '');
    tp.style.cssText = `width:${g.w}px;height:${g.h}px;transform:scale(${zoom});`;
    const head = this.chapters[ch].title || this.meta.title || '';
    tp.innerHTML = `<div class="tp-head" style="top:${Math.round(g.mt * 0.35)}px;left:${g.mx}px;right:${g.mx}px"></div>` +
      `<div class="tp-body" style="left:${g.mx}px;top:${g.mt}px;width:${g.colW}px;height:${g.colH}px"></div>` +
      `<div class="tp-foot" style="bottom:${Math.round(g.mb * 0.3)}px">${p + 1}</div>`;
    tp.firstChild.textContent = head;
    const flow = document.createElement('div');
    flow.className = 'flow' + (this.vertical ? ' v' : '');
    flow.style.cssText = flowStyle(g, this.opts, this.vertical) +
      `transform:translate${this.vertical ? 'Y' : 'X'}(${-k * step}px);`;
    flow.appendChild(this.tpl(ch));
    tp.querySelector('.tp-body').appendChild(flow);
    el.querySelector('.tp')?.remove();
    el.prepend(tp);
  }

  /** 劃重點用：每一筆 {ch, off}（章內第幾個字）在第幾頁 */
  async pagesOfOffsets(list) {
    if (!this.g || !this.counts.length) return list.map(() => 0);
    const g = this.g, step = (this.vertical ? g.colH : g.colW) + GAP;
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:-30000px;top:0;visibility:hidden;pointer-events:none;';
    const flow = document.createElement('div');
    flow.className = 'flow' + (this.vertical ? ' v' : '');
    flow.style.cssText = flowStyle(g, this.opts, this.vertical) + 'overflow:hidden;';
    box.appendChild(flow);
    document.body.appendChild(box);
    const out = [];
    let cur = -1;
    try {
      for (const { ch, off } of list) {
        if (!(ch in this.counts)) { out.push(0); continue; }
        if (ch !== cur) { flow.textContent = ''; flow.appendChild(this.tpl(ch)); cur = ch; await waitImages(flow); }
        const fr = flow.getBoundingClientRect();
        const pos = textPos(flow, off);
        let k = 0;
        if (pos) {
          const rg = document.createRange();
          rg.setStart(pos.node, pos.offset);
          rg.setEnd(pos.node, Math.min(pos.node.data.length, pos.offset + 1));
          const r = rg.getClientRects()[0] || rg.getBoundingClientRect();
          const o = this.vertical ? r.top - fr.top : r.left - fr.left;
          k = Math.max(0, Math.min(this.counts[ch] - 1, Math.floor((o + 1) / step)));
        }
        out.push(this.starts[ch] + k);
      }
    } finally {
      box.remove();
    }
    return out;
  }

  destroy() {
    this.templates.clear();
    if (this.onDestroy) this.onDestroy();
  }
}

/** 一章最後一個看得到的東西（字或圖）的位置 */
function lastContentRect(flow) {
  const tw = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let last = null, n;
  while ((n = tw.nextNode())) {
    if (n.nodeType === 3) { if (/\S/.test(n.data)) last = n; }
    else if (/^(img|svg|hr|image|video)$/i.test(n.nodeName)) last = n;
  }
  if (!last) return null;
  if (last.nodeType === 1) { const r = last.getBoundingClientRect(); return r.width || r.height ? r : null; }
  const i = last.data.search(/\S\s*$/);
  const rg = document.createRange();
  rg.setStart(last, i); rg.setEnd(last, i + 1);
  const r = rg.getClientRects()[0] || rg.getBoundingClientRect();
  return r.width || r.height ? r : null;
}

/** 章內第 off 個字落在哪個文字節點 */
export function textPos(root, off) {
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let pos = 0, n;
  while ((n = tw.nextNode())) {
    if (off < pos + n.data.length) return { node: n, offset: off - pos };
    pos += n.data.length;
  }
  return null;
}

async function waitImages(root) {
  const imgs = [...root.querySelectorAll('img')].filter(i => !i.complete);
  if (!imgs.length) return;
  await Promise.race([
    Promise.all(imgs.map(i => new Promise(r => { i.onload = i.onerror = r; }))),
    new Promise(r => setTimeout(r, 4000)),
  ]);
}

/** 沒有封面圖的書：畫一個布面精裝封面 */
export function drawGeneratedCover(title, author, W = 420) {
  const H = Math.round(W / 0.68);
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  let hash = 0;
  for (const c of title) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  const palettes = [['#7b2d26', '#e9c46a'], ['#264653', '#e9c46a'], ['#2a4d3a', '#f1dca7'], ['#3d3a6b', '#f2d0a4'],
    ['#6b3e26', '#f4e1c1'], ['#1d3557', '#f1faee'], ['#5e2750', '#f6d6ad'], ['#3b5249', '#f0e6d2']];
  const [bg, fg] = palettes[hash % palettes.length];
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  // 布紋
  g.globalAlpha = 0.07;
  for (let y = 0; y < H; y += 3) { g.fillStyle = y % 6 ? '#000' : '#fff'; g.fillRect(0, y, W, 1); }
  g.globalAlpha = 1;
  // 邊框
  g.strokeStyle = fg; g.lineWidth = 3; g.strokeRect(26, 26, W - 52, H - 52);
  g.lineWidth = 1; g.strokeRect(34, 34, W - 68, H - 68);
  // 書名（自動換行）
  g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
  let size = 46;
  const font = s => `bold ${s}px "Noto Serif TC", "PMingLiU", serif`;
  const wrap = s => {
    g.font = font(s);
    const lines = []; let line = '';
    for (const ch of title) {
      if (g.measureText(line + ch).width > W - 110 && line) { lines.push(line); line = ch; } else line += ch;
    }
    if (line) lines.push(line);
    return lines;
  };
  let lines = wrap(size);
  while (lines.length > 4 && size > 24) { size -= 4; lines = wrap(size); }
  lines = lines.slice(0, 5);
  const top = H * 0.36 - (lines.length - 1) * size * 0.65;
  lines.forEach((l, i) => g.fillText(l, W / 2, top + i * size * 1.3));
  g.fillRect(W / 2 - 40, H * 0.62, 80, 2);
  if (author) { g.font = `24px "Noto Serif TC", "PMingLiU", serif`; g.fillText(author.slice(0, 18), W / 2, H * 0.7); }
  return cv;
}
