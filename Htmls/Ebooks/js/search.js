// 書裡全文搜尋（🔍、Ctrl+F）
// - PDF：pdf.js 取出每頁文字＋位置，找到的字在頁面上畫半透明框
// - EPUB／TXT：在每一章的文字裡找，頁面上用 <mark> 標出來；換字型字級後重新算頁碼
// - 漫畫／圖片沒有文字，只找註記
// 比對：不分大小寫、全形半形，忽略空白與換行（PDF 的中文常常一個字一段、中間夾空白）
import { norm, markText } from './annotate.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const MAX_HITS = 500;
const yieldUi = () => new Promise(r => setTimeout(r, 0));
const isSpace = c => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '　' || c === ' ';

/** 去掉空白的比對字串＋每個字對回原文第幾個字 */
function compact(raw) {
  const n = norm(raw);
  const map = new Int32Array(n.length);
  let t = '', k = 0;
  for (let i = 0; i < n.length; i++) {
    const c = n[i];
    if (isSpace(c)) continue;
    t += c; map[k++] = i;
  }
  return { t, map: map.subarray(0, k) };
}
/** 原文 [s, e) 前後各取一段，當結果清單的摘要 */
function snippet(raw, s, e) {
  const a = Math.max(0, s - 18), b = Math.min(raw.length, e + 30);
  const pre = raw.slice(a, s).replace(/\s+/g, ' '), hit = raw.slice(s, e).replace(/\s+/g, ' '), post = raw.slice(e, b).replace(/\s+/g, ' ');
  return (a > 0 ? '…' : '') + esc(pre) + '<b class="q">' + esc(hit) + '</b>' + esc(post) + (b < raw.length ? '…' : '');
}

export class Searcher {
  constructor(reader) {
    this.r = reader;
    this.q = '';
    this.hits = [];        // { page, snip, ch?, s?, e? }（文字書）或 { page, snip, rects }（PDF）
    this.cur = -1;
    this.token = 0;
    this.pdfText = new Map();   // 頁 → { raw, items, starts, vw, vh, c }
    this.marksOn = false;       // 頁面上要不要標出找到的字
    this.bindUi();
  }

  get active() { return !!this.q && this.hits.length > 0; }
  get isOpen() { return !$('searchPanel').classList.contains('hidden'); }

  /** 換書時清掉 */
  reset() {
    this.token++;
    this.q = ''; this.hits = []; this.cur = -1;
    this.pdfText.clear();
    $('searchInput').value = '';
    $('searchList').innerHTML = '';
    $('searchStat').textContent = '';
  }

  bindUi() {
    $('searchBtn').onclick = () => this.toggle();
    $('searchClose').onclick = () => this.r.closePanels();
    $('searchNext').onclick = () => this.step(1);
    $('searchPrev').onclick = () => this.step(-1);
    let t = 0;
    $('searchInput').oninput = () => { this.typed = true; clearTimeout(t); t = setTimeout(() => this.run($('searchInput').value), 350); };
    $('searchInput').onkeydown = e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(t);
        const v = $('searchInput').value;
        if (this.typed || norm(v.trim()) !== this.q) this.run(v, true);
        else this.step(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        this.r.closePanels();
      }
    };
    $('searchList').onclick = e => {
      const mk = e.target.closest('[data-mk]');
      if (mk) { e.stopPropagation(); this.markHit(+mk.dataset.mk, mk); return; }
      const b = e.target.closest('.note-item');
      if (!b) return;
      if (b.dataset.k != null) this.show(+b.dataset.k);
      else this.r.anno.jumpRow(b);
    };
  }

  toggle() { this.isOpen ? this.r.closePanels() : this.open(); }
  open() {
    if (!this.r.isOpen) return;
    this.r.closePanels();
    $('searchPanel').classList.remove('hidden');
    this.side(true);
    const inp = $('searchInput');
    inp.focus(); inp.select();
    this.marksOn = true;
    if (this.q) this.redecorate();
  }
  /** 關掉面板：頁面上的標記也拿掉（手機跳到結果時面板會收起來，標記留著） */
  onClose(keep) {
    this.side(false);
    if (keep) return;
    this.marksOn = false;
    this.clearMarks();
  }

  /** 寬螢幕：面板開著時書往左讓出位置（重新算頁面大小） */
  side(on) {
    const v = $('readerView');
    on = on && window.innerWidth > 760;
    if (v.classList.contains('side-open') === on) return;
    v.classList.toggle('side-open', on);
    window.dispatchEvent(new Event('resize'));
  }

  /* ---------------- 搜尋 ---------------- */
  async run(raw, jump) {
    const q = norm(raw.trim());
    const tok = ++this.token;
    this.typed = false;
    this.q = q; this.hits = []; this.cur = -1;
    this.clearMarks();
    const list = $('searchList'), stat = $('searchStat');
    if (!q) { list.innerHTML = ''; stat.textContent = ''; return; }
    const qc = compact(q).t;
    const r = this.r, src = r.src;

    // 註記
    const { rows } = await r.anno.noteEntries();
    if (tok !== this.token) return;
    const notes = rows.filter(x => norm(x.text + ' ' + (x.full || '') + ' ' + x.sub).includes(q));
    const noteHtml = notes.length ? `<h5>📋 註記裡<small>${notes.length}</small></h5>` + notes.map(x => r.anno.noteRowHtml(x, q)).join('') : '';

    if (!src || (src.kind !== 'flow' && !src.getPageText)) {
      stat.textContent = '漫畫和圖片沒有文字可以搜尋，只找註記。';
      list.innerHTML = noteHtml || '<p class="empty-notes">註記裡也沒有找到。</p>';
      return;
    }
    list.innerHTML = noteHtml;
    stat.textContent = '搜尋中…';
    let more = false;
    if (src.kind === 'flow') more = await this.searchFlow(qc, tok);
    else more = await this.searchPdf(qc, tok);
    if (tok !== this.token) return;
    this.render(noteHtml, more, qc);
    // 手機：先看清單，點了才跳（跳過去面板會收起來）
    if (this.hits.length && (jump || this.isOpen) && window.innerWidth > 760) {
      // 從目前這一頁往後找第一個
      const k = this.hits.findIndex(h => h.page >= r.page);
      this.show(k >= 0 ? k : 0, !jump);
    }
  }

  async searchFlow(qc, tok) {
    const src = this.r.src, found = [];
    let last = performance.now();
    for (let ch = 0; ch < src.chapters.length && found.length < MAX_HITS; ch++) {
      const raw = src.chapterText(ch);
      const { t, map } = compact(raw);
      let i = 0, k;
      while ((k = t.indexOf(qc, i)) >= 0 && found.length < MAX_HITS) {
        const s = map[k], e = map[k + qc.length - 1] + 1;
        found.push({ ch, s, e, snip: snippet(raw, s, e) });
        i = k + qc.length;
      }
      if (performance.now() - last > 40) {
        $('searchStat').textContent = `搜尋中… 第 ${ch + 1} / ${src.chapters.length} 章`;
        await yieldUi(); last = performance.now();
        if (tok !== this.token) return false;
      }
    }
    await this.pageFlowHits(found);
    if (tok !== this.token) return false;
    this.hits = found;
    return found.length >= MAX_HITS;
  }
  /** 文字書：每一筆在第幾頁（排版變了要重算） */
  async pageFlowHits(list) {
    const src = this.r.src;
    if (!list.length) return;
    const pages = await src.pagesOfOffsets(list.map(h => ({ ch: h.ch, off: h.s })));
    list.forEach((h, k) => { h.page = pages[k]; });
    this.layoutKey = src.key;
  }

  async pdfPage(i) {
    let c = this.pdfText.get(i);
    if (c) return c;
    const { items, vw, vh } = await this.r.src.getPageText(i);
    let raw = '';
    const starts = [];
    for (const it of items) { starts.push(raw.length); raw += it.str; }
    c = { raw, items, starts, vw, vh, c: compact(raw) };
    this.pdfText.set(i, c);
    return c;
  }
  async searchPdf(qc, tok) {
    const src = this.r.src, found = [];
    let last = performance.now();
    for (let i = 0; i < src.pageCount && found.length < MAX_HITS; i++) {
      let c;
      try { c = await this.pdfPage(i); } catch { continue; }
      if (tok !== this.token) return false;
      const { t, map } = c.c;
      let j = 0, k;
      while ((k = t.indexOf(qc, j)) >= 0 && found.length < MAX_HITS) {
        const s = map[k], e = map[k + qc.length - 1] + 1;
        found.push({ page: i, s, e, snip: snippet(c.raw, s, e) });
        j = k + qc.length;
      }
      if (performance.now() - last > 40) {
        $('searchStat').textContent = `搜尋中… 第 ${i + 1} / ${src.pageCount} 頁`;
        await yieldUi(); last = performance.now();
        if (tok !== this.token) return false;
      }
    }
    this.hits = found;
    return found.length >= MAX_HITS;
  }

  render(noteHtml, more, qc) {
    const hits = this.hits, list = $('searchList');
    const pages = new Set(hits.map(h => h.page)).size;
    const canMark = this.r.src.kind === 'flow' || this.r.src.getPageText;
    $('searchStat').innerHTML = hits.length
      ? `內文找到 <b>${hits.length}${more ? '+' : ''}</b> 處，在 ${pages} 頁　<span class="hint">Enter 下一個</span>`
      : '內文沒有找到。' + (this.r.src.getPageText && !this.pdfHasText() ? '這本 PDF 可能是掃描的圖片，沒有文字可以搜尋。' : '');
    const rows = hits.map((h, k) => `<button class="toc-item note-item hit" data-k="${k}" data-page="${h.page}"><i>${k + 1}</i><span>${h.snip}</span><small>${h.page + 1}</small>` +
      (canMark ? `<b class="mk" data-mk="${k}" title="這一處劃上螢光筆">🖍</b>` : '') + '</button>').join('');
    list.innerHTML = noteHtml + (hits.length ? `<h5>📖 內文<small>${hits.length}${more ? '+' : ''}</small></h5>` + rows : '') +
      (more ? `<p class="hint">只列出前 ${MAX_HITS} 處，請把要找的字打長一點。</p>` : '');
    if (!hits.length && !noteHtml) list.insertAdjacentHTML('beforeend', `<p class="empty-notes">找不到「${esc(qc)}」。<br>試試少打幾個字，或換個說法。</p>`);
  }
  pdfHasText() {
    for (const c of this.pdfText.values()) if (c.c.t.length > 20) return true;
    return false;
  }

  /* ---------------- 跳到第 k 個結果 ---------------- */
  step(d) {
    if (!this.hits.length) return;
    this.show((this.cur + d + this.hits.length) % this.hits.length);
  }
  show(k, keepFocus) {
    const h = this.hits[k];
    if (!h) return;
    this.cur = k;
    this.marksOn = true;
    const list = $('searchList');
    list.querySelectorAll('.hit.cur').forEach(b => b.classList.remove('cur'));
    const b = list.querySelector(`.hit[data-k="${k}"]`);
    if (b) { b.classList.add('cur'); b.scrollIntoView({ block: 'nearest' }); }
    $('searchStat').querySelector('b') && ($('searchStat').title = `第 ${k + 1} 處`);
    this.r.goTo(h.page);
    if (window.innerWidth <= 760 && !keepFocus) this.r.closePanels('hide');
    this.redecorate();
  }

  /* ---------------- 頁面上的標記 ---------------- */
  /** 閱讀器畫好一頁後呼叫 */
  decorate(p, el) {
    if (!el || !this.q || !this.hits.length || !this.r.src) return;
    if (!this.marksOn) return;
    if (this.r.isFlow) {
      const flow = el.querySelector('.flow');
      if (!flow) return;
      unwrapSearch(flow);
      const ch = this.r.src.chapterOf(p);
      this.hits.forEach((h, k) => {
        if (h.ch !== ch) return;
        wrapText(flow, h.s, h.e, () => {
          const m = document.createElement('mark');
          m.className = 'sr' + (k === this.cur ? ' cur' : '');
          return m;
        });
      });
    } else {
      el.querySelector(':scope > .search-layer')?.remove();
      const mine = this.hits.map((h, k) => [h, k]).filter(([h]) => h.page === p);
      const c = this.pdfText.get(p);
      if (!mine.length || !c) return;
      const layer = document.createElement('div');
      layer.className = 'search-layer';
      const W = this.r.pw, H = this.r.ph;
      for (const [h, k] of mine) {
        for (const rc of this.rectsOf(c, h.s, h.e, W, H)) {
          const d = document.createElement('i');
          d.className = 'sr' + (k === this.cur ? ' cur' : '');
          d.style.cssText = `left:${rc.x * 100}%;top:${rc.y * 100}%;width:${rc.w * 100}%;height:${rc.h * 100}%`;
          layer.appendChild(d);
        }
      }
      el.insertBefore(layer, el.querySelector(':scope > .anno') || el.querySelector(':scope > .page-shade'));
    }
  }
  /** 看得到、畫好的頁面全部重新標 */
  redecorate() {
    const r = this.r;
    for (const p of r.rendered.keys()) this.decorate(p, r.pageEl(p));
    // 要跳過去的頁可能還沒畫好：等一下再標一次
    clearTimeout(this._rt);
    this._rt = setTimeout(() => { for (const p of r.visiblePages()) this.decorate(p, r.pageEl(p)); }, 700);
  }
  clearMarks() {
    clearTimeout(this._rt);
    document.querySelectorAll('#bookHolder .search-layer').forEach(x => x.remove());
    document.querySelectorAll('#bookHolder .flow').forEach(f => unwrapSearch(f));
  }
  /** 排版改了（字級、單雙頁、視窗大小）：文字書重算頁碼 */
  async afterBuild() {
    if (!this.q || !this.hits.length) return;
    const src = this.r.src;
    if (this.r.isFlow && src.key !== this.layoutKey) {
      const tok = this.token;
      await this.pageFlowHits(this.hits);
      if (tok !== this.token) return;
      $('searchList').querySelectorAll('.hit').forEach(b => {
        const h = this.hits[+b.dataset.k];
        b.dataset.page = h.page;
        b.querySelector('small').textContent = h.page + 1;
      });
    }
    this.redecorate();
  }

  /** PDF：原文 [s, e) 在頁面框（W×H）裡的位置（比例 0～1） */
  rectsOf(c, s, e, W, H) {
    const sc = Math.min(W / c.vw, H / c.vh), ox = (W - c.vw * sc) / 2, oy = (H - c.vh * sc) / 2;
    const out = [];
    c.items.forEach((it, j) => {
      if (it.str === '\n' || it.x == null) return;
      const a = Math.max(s, c.starts[j]) - c.starts[j], b = Math.min(e, c.starts[j] + it.str.length) - c.starts[j];
      if (a >= b) return;
      const n = it.str.length, p0 = it.len * a / n, p1 = it.len * b / n;
      let pts;
      if (it.vert) {
        pts = [[it.x - it.fh / 2, it.y + p0], [it.x + it.fh / 2, it.y + p1]];
      } else {
        const cs = Math.cos(it.ang), sn = Math.sin(it.ang);
        // 基線往上一個字高（畫面座標 y 向下）
        const ux = sn, uy = -cs;
        const base = [[it.x + cs * p0, it.y + sn * p0], [it.x + cs * p1, it.y + sn * p1]];
        pts = [...base, ...base.map(([x, y]) => [x + ux * it.fh, y + uy * it.fh])];
        // 下緣多留一點（字母的下伸部、中文字的底）
        pts.push(...base.map(([x, y]) => [x - ux * it.fh * 0.22, y - uy * it.fh * 0.22]));
      }
      const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      out.push({ x: (ox + x0 * sc) / W, y: (oy + y0 * sc) / H, w: (x1 - x0) * sc / W, h: (y1 - y0) * sc / H });
    });
    return out;
  }

  /* ---------------- 🖍 這一處劃重點 ---------------- */
  markHit(k, btn) {
    const h = this.hits[k], a = this.r.anno;
    if (!h || !a.book) return;
    if (this.r.isFlow) {
      const raw = this.r.src.chapterText(h.ch);
      a.addHl(h.ch, h.s, h.e, raw.slice(h.s, h.e));
    } else {
      const c = this.pdfText.get(h.page);
      if (!c) return;
      a.addHlRects(h.page, this.rectsOf(c, h.s, h.e, this.r.pw, this.r.ph));
    }
    btn.classList.add('done');
    btn.textContent = '✓';
    this.r.goTo(h.page);
    this.r.toast && this.r.toast('🖍 已劃上螢光筆（Ctrl+Z 可以復原）');
  }
}

function unwrapSearch(root) { unwrapMarks(root, 'mark.sr'); }
export function unwrapMarks(root, sel) {
  const marks = root.querySelectorAll(sel);
  if (!marks.length) return;
  const parents = new Set();
  for (const m of marks) { parents.add(m.parentNode); m.replaceWith(...m.childNodes); }
  for (const p of parents) p.normalize();
}
export function wrapText(root, s, e, make) {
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
    if (!t.data.trim()) continue;
    const m = make();
    t.parentNode.insertBefore(m, t);
    m.appendChild(t);
  }
}

export { markText };
