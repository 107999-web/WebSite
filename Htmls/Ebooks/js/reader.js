// 閱讀器：StPageFlip 仿真翻頁
// - 固定版面（PDF、漫畫）：按需畫成點陣圖
// - 流動版面（EPUB、TXT）：先排版成頁，再按需放進頁面；縮放＝整頁放大，字型大小另外調
// - 右翻書（直排、日漫）：把頁面倒過來交給 StPageFlip，「邏輯頁」i ↔ 翻頁元件第 N-1-i 頁
import { db } from './db.js';
import { openSource } from './sources/index.js';
import { openLinked } from './linked.js';
import { FONTS, TEXT_DEFAULTS } from './sources/flow.js';
import { playFlip } from './sound.js';
import { Annotator } from './annotate.js';
import { bindPinch, bindSwipe } from './touch.js';
import { Searcher } from './search.js';
import { Reading } from './tts.js';
import { Presenter } from './present.js';
import { Board } from './board.js';
import { Timer } from './timer.js';
import { PageCache } from './pagecache.js';
import { ReadLog } from './readlog.js';

const ZOOMS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const KEEP_NEAR = 10;        // 離目前頁超過這麼多頁就釋放
const MAX_CANVAS = 4096;
const PREVIEW_W = 240;       // 小預覽圖寬度（畫過的頁留一張，翻回來先顯示模糊的，再換清楚的）
const PREVIEW_MAX = 400;     // 最多留幾張（約 240×340×4 bytes × 400 ≈ 130 MB 以下，實際多半更少）
const FLOW_RATIO = 0.68;     // 文字書的頁面比例（寬／高）
const FLOW_W = 500;          // 文字書固定用這個寬度排版，再整頁縮放到畫面上（換單雙頁、改視窗大小都不會重排，手寫註記才對得上）

const $ = id => document.getElementById(id);

export function loadTextOpts() {
  return { ...TEXT_DEFAULTS, ...JSON.parse(localStorage.getItem('err.text') || '{}') };
}

export class Reader {
  constructor({ onClose, toast, dialog }) {
    this.onClose = onClose;
    this.toast = toast;
    this.dialog = dialog;
    this.stage = $('readerStage');
    this.holder = $('bookHolder');
    this.mode = localStorage.getItem('err.mode') || 'double';
    this.zoom = 1;
    this.flip = null;
    this.src = null;
    this.book = null;
    this.pages = [];          // 依「翻頁元件順序」排的頁面元素
    this.rendered = new Map(); // 邏輯頁 → { canvas?, w }
    this.previews = new Map(); // 邏輯頁 → 小預覽 canvas（PDF、漫畫；換書清掉）
    this.want = new Set();     // 現在需要的頁（不在裡面的、畫到一半就取消）
    this.queue = [];
    this.working = false;
    this.page = 0;            // 目前看到的最小邏輯頁
    this.n = 0;               // 邏輯頁數
    this.N = 0;               // 翻頁元件頁數（右翻時可能多一張空白）
    this.rtl = false;
    this.toc = [];
    this.textOpts = loadTextOpts();
    this.buildId = 0;
    this._saveTimer = 0;
    this._wheelLock = 0;
    this.bindUi();
    this.anno = new Annotator(this, { toast, dialog });
    this.search = new Searcher(this);
    this.tts = new Reading(this);
    this.board = new Board(this);
    this.timer = new Timer(this);
    this.pcache = new PageCache(this);
    this.log = new ReadLog(this, toast);
    this.present = new Presenter(this);
  }

  get isFlow() { return this.src && this.src.kind === 'flow'; }
  get isOpen() { return !!this.src; }

  /* ---------------- 開書／關書 ---------------- */
  async open(id) {
    this.loading(true, '正在打開書本…');
    try {
      let book = await db.getBook(id);
      if (!book) throw new Error('書櫃裡找不到這本書');
      const prefs = { vertical: book.vertical, rtl: book.rtl, encoding: book.encoding };
      let src;
      if (book.folder && book.folder.linked) {   // 🔗 直接讀原本的資料夾（v0.14）
        $('readerTitle').textContent = book.title;
        const r = await openLinked(book, { dialog: this.dialog, toast: this.toast }, prefs);
        if (!r) throw Object.assign(new Error('取消'), { quiet: true });
        ({ src, book } = r);
      } else {
        const blob = await db.getFile(id);
        if (!blob) throw new Error('書檔不見了');
        src = await openSource(book.format, blob, prefs, book.fileName);
      }
      this.book = book;
      $('readerTitle').textContent = book.title;
      this.src = src;
      this.rtl = !!this.src.rtl;
      this.page = this.isFlow ? 0 : Math.min(book.lastPage || 0, this.src.pageCount - 1);
      this.loc = book.loc || null;
      this.zoom = 1;
      await this.anno.load(book);
      await this.pcache.load(book);
      this.search.reset();
      this.tts.reset();
      $('textBtn').classList.toggle('hidden', !this.isFlow);
      await this.build();
      this.toc = await this.src.getToc();
      $('tocBtn').classList.toggle('hidden', !this.toc.length);
      // 資料夾書：第一次打開、或還在第一頁時，先把章節目錄打開
      if (this.src.folder && this.toc.length > 1 && (!book.lastOpened || !book.lastPage)) this.toggleToc();
      db.updateBook(id, { lastOpened: Date.now() });
      this.log.start(book);
      if (this.pendingPrep === id) { this.pendingPrep = null; this.pcache.prepareAll(); }
      const j = this.pendingJump;
      this.pendingJump = null;
      if (j && j.bookId === id) this.jumpToNote(j).catch(err => console.warn('跳到註記失敗', err));
    } catch (err) {
      if (!err.quiet) {
        console.error(err);
        this.toast('打不開這本書：' + (err.message || err), true);
      }
      this.close();
      throw err;
    } finally {
      this.loading(false);
    }
  }

  close() {
    this.saveProgress(true);
    this.anno.unload();
    this.tts.reset();
    this.present.reset();
    this.board.reset();
    this.pcache.reset();
    this.log.stop();
    this.closePanels();
    if (this.flip) { try { this.flip.destroy(); } catch {} this.flip = null; }
    if (this.src) { this.src.destroy(); this.src = null; }
    this.rendered.forEach(b => { if (b.canvas) { b.canvas.width = 0; b.canvas.height = 0; } });
    this.rendered.clear();
    this.previews.forEach(c => { c.width = 0; });
    this.previews.clear();
    this.want.clear();
    this.queue = [];
    this.pages = [];
    this.holder.innerHTML = '';
    this.book = null;
  }

  loading(on, msg) {
    $('readerLoading').classList.toggle('hidden', !on);
    if (msg) $('readerLoadingMsg').textContent = msg;
  }

  /* ---------------- 頁碼對照 ---------------- */
  toFlip(i) { return this.rtl ? this.N - 1 - i : i; }
  fromFlip(j) { return this.rtl ? this.N - 1 - j : j; }

  /* ---------------- 版面 ---------------- */
  fitSize() {
    const sw = this.stage.clientWidth, sh = this.stage.clientHeight;
    const narrow = window.innerWidth <= 760;
    const pres = this.present && this.present.on;   // 投影：書放到最大
    const availW = sw - (pres ? 24 : narrow ? 20 : 140);
    const availH = sh - (pres ? 32 : narrow ? 28 : 48);
    const per = this.mode === 'double' ? 2 : 1;
    const r = this.isFlow ? FLOW_RATIO : this.src.ratio;
    let w = Math.min(availW / per, availH * r);
    w = Math.max(160, w);
    return { w: Math.floor(w), h: Math.floor(w / r) };
  }

  /** 文字書：依目前頁面大小與字型排版（保持閱讀位置） */
  async layoutFlow(fit) {
    const src = this.src;
    const loc = this.loc || (src.pageCount ? src.locate(this.page) : null);
    const slow = setTimeout(() => this.loading(true, '排版中…'), 250);
    try {
      await src.paginate(FLOW_W, Math.round(FLOW_W / FLOW_RATIO), this.textOpts, p => {
        $('readerLoadingMsg').textContent = `排版中… ${Math.round(p * 100)}%`;
      });
    } finally {
      clearTimeout(slow);
      this.loading(false);
    }
    this.page = loc ? src.pageOf(loc) : 0;
    this.loc = null;
    // 排版後頁碼變了，目錄要重新拿
    this.toc = await src.getToc();
  }

  async build() {
    const src = this.src;
    if (!src) return;
    const id = ++this.buildId;
    const double = this.mode === 'double';
    const fit = this.fitSize();

    if (this.isFlow) {
      const before = src.key;
      await this.layoutFlow(fit);
      if (id !== this.buildId || this.src !== src) return;
      if (before !== src.key) {   // 換了排版，舊的頁面內容不能用
        this.rendered.clear();
      }
    }
    this.n = src.pageCount;
    // 右翻＋雙頁：封面要單獨在左邊，翻頁元件的頁數必須是偶數
    this.N = this.n + (this.rtl && double && this.n % 2 ? 1 : 0);
    this.page = Math.max(0, Math.min(this.n - 1, this.page));

    const pw = Math.floor(fit.w * this.zoom);
    const ph = Math.floor(fit.h * this.zoom);
    this.pw = pw; this.ph = ph; this.fit = fit;

    const st = this.stage;
    const cx = st.scrollWidth > st.clientWidth ? (st.scrollLeft + st.clientWidth / 2) / st.scrollWidth : 0.5;
    const cy = st.scrollHeight > st.clientHeight ? (st.scrollTop + st.clientHeight / 2) / st.scrollHeight : 0.5;

    if (this.flip) { try { this.flip.destroy(); } catch {} this.flip = null; }
    this.holder.innerHTML = '';
    const sizer = document.createElement('div');
    sizer.className = 'book-sizer';
    sizer.style.width = (double ? pw * 2 : pw) + 'px';
    const bookEl = document.createElement('div');
    sizer.appendChild(bookEl);
    sizer.insertAdjacentHTML('beforeend', '<div class="edge l"></div><div class="edge r"></div>');
    this.sizer = sizer;
    this.holder.appendChild(sizer);

    const N = this.N;
    this.pages = [];
    for (let j = 0; j < N; j++) {
      const i = this.fromFlip(j);
      const el = document.createElement('div');
      el.className = 'page ' + (double ? (j === 0 ? 'right' : (j % 2 ? 'left' : 'right')) : 'solo') + (this.isFlow ? ' text-page' : '');
      el.dataset.density = double && (j === 0 || (j === N - 1 && N % 2 === 0)) ? 'hard' : 'soft';
      el.dataset.page = i;
      if (i >= this.n) el.classList.add('blank', 'ready');
      else {
        const r = this.rendered.get(i);
        if (r && r.canvas) { el.appendChild(r.canvas); el.classList.add(r.preview ? 'pv' : 'ready'); }
        el.insertAdjacentHTML('beforeend', `<div class="page-wait">第 ${i + 1} 頁</div>`);
      }
      el.insertAdjacentHTML('beforeend', '<div class="page-shade"></div>');
      this.pages.push(el);
    }
    // 文字頁要重新放內容（頁面元素是新的）
    if (this.isFlow) this.rendered.clear();

    const flip = new window.St.PageFlip(bookEl, {
      width: pw, height: ph, size: 'fixed',
      minWidth: 50, minHeight: 50, maxWidth: pw, maxHeight: ph,
      showCover: double, usePortrait: !double, autoSize: true,
      startPage: this.toFlip(this.page),
      drawShadow: true, maxShadowOpacity: 0.55,
      flippingTime: 650, mobileScrollSupport: false,
      showPageCorners: true, swipeDistance: 30,
    });
    flip.loadFromHTML(this.pages);
    flip.on('flip', e => { if (id === this.buildId) this.onFlip(e.data); });
    flip.on('changeState', e => { if (id === this.buildId && e.data === 'flipping') playFlip(); });
    this.flip = flip;
    this.anno.afterBuild();
    this.search.afterBuild();
    this.tts.afterBuild();

    requestAnimationFrame(() => {
      st.scrollLeft = cx * st.scrollWidth - st.clientWidth / 2;
      st.scrollTop = cy * st.scrollHeight - st.clientHeight / 2;
      this.updatePanMode();
    });

    $('pageSlider').max = this.n;
    $('pageInput').max = this.n;
    $('pageTotal').textContent = this.n;
    $('pageSlider').classList.toggle('rtl', this.rtl);
    $('readerView').classList.toggle('rtl', this.rtl);
    $('dirBtn').textContent = this.rtl ? '⇠ 右翻' : '左翻 ⇢';
    $('dirBtn').title = this.rtl ? '目前：由右往左翻（直排、日漫）。按一下改成左翻' : '目前：由左往右翻。按一下改成右翻（直排、日漫）';
    this.updateModeButtons();
    $('zoomVal').textContent = Math.round(this.zoom * 100) + '%';
    this.onFlip(flip.getCurrentPageIndex());
  }

  /* ---------------- 目前看得到哪幾頁 ---------------- */
  visibleFlip(j) {
    if (this.mode !== 'double') return [j];
    if (j === 0) return [0];
    const left = j % 2 ? j : j - 1;
    return [left, left + 1].filter(x => x < this.N);
  }
  visiblePages() {
    if (!this.flip) return [this.page];
    return this.visibleFlip(this.toFlip(this.page)).map(j => this.fromFlip(j))
      .filter(i => i >= 0 && i < this.n).sort((a, b) => a - b);
  }

  /* ---------------- 頁面內容（按需） ---------------- */
  requestRender() {
    if (!this.src) return;
    const vis = this.visiblePages();
    const order = [...vis];
    const step = this.mode === 'double' ? 2 : 1;
    // 先畫往後讀的方向（下一、下下一），再補上一頁、更遠的
    const fw = vis.map(v => v + step), bw = vis.map(v => v - step);
    order.push(...fw, ...fw.map(v => v + step), ...bw, ...fw.map(v => v + 2 * step), ...bw.map(v => v - step), ...bw.map(v => v - 2 * step));
    const seen = new Set();
    this.queue = order.filter(p => p >= 0 && p < this.n && !seen.has(p) && seen.add(p));
    this.want = new Set(this.queue);
    // 畫過的頁：先放模糊的小預覽，馬上看得到
    if (!this.isFlow) for (const p of vis) this.showPreview(p);

    for (const [p, r] of this.rendered) {
      if (Math.abs(p - this.page) > KEEP_NEAR) {
        if (r.canvas) { r.canvas.width = 0; r.canvas.height = 0; r.canvas.remove(); }
        const el = this.pageEl(p);
        if (el) { el.classList.remove('ready', 'pv'); el.querySelector('.tp')?.remove(); }
        this.rendered.delete(p);
      }
    }
    this.pump();
  }

  pageEl(i) { return this.pages[this.toFlip(i)]; }

  /** 這頁畫過但已經釋放：先把小預覽放大顯示（.pv），清楚的畫好再換掉 */
  showPreview(p) {
    const pv = this.previews.get(p), el = this.pageEl(p);
    if (!pv || !el || this.rendered.has(p)) return;
    const cv = document.createElement('canvas');
    cv.width = pv.width; cv.height = pv.height;
    cv.getContext('2d').drawImage(pv, 0, 0);
    el.prepend(cv);
    el.classList.add('pv');
    this.rendered.set(p, { canvas: cv, w: pv.width, preview: true });
  }
  keepPreview(p, cv) {
    if (cv.width <= PREVIEW_W * 1.5 && this.previews.has(p)) return;
    const k = PREVIEW_W / cv.width, pv = document.createElement('canvas');
    pv.width = PREVIEW_W; pv.height = Math.max(1, Math.round(cv.height * k));
    pv.getContext('2d').drawImage(cv, 0, 0, pv.width, pv.height);
    this.previews.delete(p);
    this.previews.set(p, pv);
    if (this.previews.size > PREVIEW_MAX) {
      const [old, c] = this.previews.entries().next().value;
      c.width = 0; this.previews.delete(old);
    }
  }

  targetSize() {
    const dpr = window.devicePixelRatio || 1;
    let s = dpr;
    if (this.pw * s > MAX_CANVAS) s = MAX_CANVAS / this.pw;
    if (this.ph * s > MAX_CANVAS) s = Math.min(s, MAX_CANVAS / this.ph);
    return { w: Math.round(this.pw * s), h: Math.round(this.ph * s) };
  }

  async pump() {
    if (this.working) return;
    this.working = true;
    try {
      while (this.queue.length && this.src) {
        const p = this.queue.shift();
        const el = this.pageEl(p);
        if (this.isFlow) {
          if (this.rendered.has(p) || !el) continue;
          this.src.fillPage(p, el, this.pw / this.src.g.w);
          this.anno.applyHighlights(p, el);
          this.search.decorate(p, el);
          this.tts.decorate(p, el);
          el.classList.add('ready');
          this.rendered.set(p, { w: 1 });
          continue;
        }
        const { w, h } = this.targetSize();
        const have = this.rendered.get(p);
        if (have && have.w >= w * 0.97 && have.w <= w * 1.6) continue;
        const src = this.src;
        let cv = await this.pcache.get(p, w, h);   // 存過的頁直接拿來用（掃描書快很多）
        if (this.src !== src) break;
        if (!cv) {
          const t0 = performance.now();
          try {
            cv = await src.renderToCanvas(p, w, h, () => this.src !== src || !this.want.has(p));
          } catch (err) {
            if (this.src === src) console.warn('頁面繪製失敗', p + 1, err);
            continue;
          }
          if (cv && this.src === src) this.pcache.afterRender(p, cv, performance.now() - t0);
        }
        if (this.src !== src) break;
        if (!cv) continue;   // 翻走了、取消
        if (!this.want.has(p)) { cv.width = 0; continue; }
        // 畫好的那張直接放上去（不再複製一份）
        const old = this.rendered.get(p);
        if (old && old.canvas) { if (old.canvas.parentNode) old.canvas.replaceWith(cv); old.canvas.width = 0; }
        const r = { canvas: cv, w: cv.width };
        this.rendered.set(p, r);
        this.keepPreview(p, cv);
        const cur = this.pageEl(p);
        if (cur) {
          if (cv.parentNode !== cur) cur.prepend(cv);
          cur.classList.remove('pv');
          cur.classList.add('ready');
          this.search.decorate(p, cur);
          this.tts.decorate(p, cur);
        }
      }
    } finally {
      this.working = false;
    }
  }

  /* ---------------- 翻頁 ---------------- */
  onFlip(j) {
    if (typeof j !== 'number' || !this.src) return;
    const vis = this.visibleFlip(j).map(x => this.fromFlip(x)).filter(i => i >= 0 && i < this.n).sort((a, b) => a - b);
    if (!vis.length) vis.push(Math.min(this.n - 1, Math.max(0, this.fromFlip(j))));
    this.page = vis[0];
    const first = vis[0] + 1, last = vis[vis.length - 1] + 1;
    $('pageSlider').value = first;
    $('pageInput').value = first;
    $('pageInput').title = last > first ? `第 ${first}–${last} 頁` : `第 ${first} 頁`;
    this.atStart = vis[0] <= 0;
    this.atEnd = vis[vis.length - 1] >= this.n - 1;
    // 左邊的箭頭：左翻書＝上一頁、右翻書＝下一頁
    $('prevBtn').disabled = this.rtl ? this.atEnd : this.atStart;
    $('nextBtn').disabled = this.rtl ? this.atStart : this.atEnd;
    this.updateEdges(vis);
    this.highlightToc();
    this.markPanelPage(vis);
    this.tts.onFlip(vis);
    this.present.onFlip(vis);
    this.saveProgress();
    this.requestRender();
  }

  next() {
    if (!this.flip || this.atEnd) return;
    this.rtl ? this.flip.flipPrev('bottom') : this.flip.flipNext('bottom');
  }
  prev() {
    if (!this.flip || this.atStart) return;
    this.rtl ? this.flip.flipNext('bottom') : this.flip.flipPrev('bottom');
  }
  /** 往畫面左邊／右邊翻（按鈕與方向鍵用） */
  left() { this.rtl ? this.next() : this.prev(); }
  right() { this.rtl ? this.prev() : this.next(); }

  goTo(i) {
    if (!this.flip) return;
    i = Math.max(0, Math.min(this.n - 1, i));
    if (this.visiblePages().includes(i)) return;
    const step = this.mode === 'double' ? 2 : 1;
    if (Math.abs(i - this.page) <= step) { i > this.page ? this.next() : this.prev(); return; }
    this.flip.turnToPage(this.toFlip(i));
    playFlip(1.4);
    this.onFlip(this.flip.getCurrentPageIndex());
  }

  /** 書櫃上點了某本書的註記：打開後翻到那裡、閃一下 */
  async jumpToNote({ note, item }) {
    const a = this.anno;
    if (note.kind === 'tab') { this.goTo(a.tabPage(note)); return; }
    if (note.kind === 'hl') {
      if (!this.isFlow) return;
      const [p] = await this.src.pagesOfOffsets([{ ch: note.ch, off: note.s }]);
      this.goTo(p);
      a.flashHl(note.id);
      return;
    }
    if (note.kind === 'layer') {
      if (this.isFlow && note.tag && note.tag !== a.tag() && note.tag !== 'fixed') {
        await this.switchLayout(note.tag);
        this.toast && this.toast('已切換到畫這個註記時的字型、字級');
      }
      this.goTo(note.page);
      let n = 0;
      const tick = () => {
        const el = item && this.holder.querySelector(`[data-id="${item}"]`);
        if (!el && ++n < 20) { setTimeout(tick, 150); return; }
        if (el) { el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 2000); }
      };
      setTimeout(tick, 700);
    }
  }

  /** 書頁厚度：讀過的在「翻過去的那一邊」 */
  updateEdges(vis) {
    if (!this.sizer) return;
    const n = this.n;
    const T = Math.min(14, 2 + n / 35) * Math.min(1.5, this.zoom);
    const double = this.mode === 'double';
    const first = vis[0], last = vis[vis.length - 1];
    const read = T * first / n, unread = T * (n - 1 - last) / n;
    let lw = this.rtl ? unread : read, rw = this.rtl ? read : unread;
    const l = this.sizer.querySelector('.edge.l'), r = this.sizer.querySelector('.edge.r');
    const j = this.toFlip(this.page);
    const alone = double && this.visibleFlip(j).length === 1;
    const onRight = alone && j === 0;           // 只有右半邊有頁
    const onLeft = alone && j !== 0;            // 只有左半邊有頁
    l.style.left = onRight ? '50%' : '0';
    r.style.right = onLeft ? '50%' : '0';
    if (lw < 0.5) lw = 0;
    if (rw < 0.5) rw = 0;
    l.style.width = lw + 'px'; l.style.marginLeft = -lw + 'px';
    r.style.width = rw + 'px'; r.style.marginRight = -rw + 'px';
    this.anno.layoutTabs(lw, rw);
  }

  saveProgress(now) {
    if (!this.book || !this.n) return;
    clearTimeout(this._saveTimer);
    const id = this.book.id, page = this.page, n = this.n;
    const patch = { lastPage: page, lastOpened: Date.now(), pageCount: n, progress: (page + 1) / n };
    if (this.isFlow) patch.loc = this.src.locate(page);
    const doSave = () => db.updateBook(id, patch).catch(() => {});
    if (now) doSave(); else this._saveTimer = setTimeout(doSave, 600);
  }

  /* ---------------- 模式／縮放／方向 ---------------- */
  setMode(m) {
    if (m === this.mode) return;
    this.mode = m;
    localStorage.setItem('err.mode', m);
    this.build();
  }
  updateModeButtons() {
    $('singleBtn').classList.toggle('on', this.mode === 'single');
    $('doubleBtn').classList.toggle('on', this.mode === 'double');
  }
  setZoom(z) {
    z = Math.max(ZOOMS[0], Math.min(ZOOMS[ZOOMS.length - 1], z));
    if (Math.abs(z - this.zoom) < 0.001) return;
    this.zoom = z;
    this.build();
  }
  zoomStep(dir) {
    const cur = this.zoom;
    const next = dir > 0 ? ZOOMS.find(z => z > cur + 0.001) : [...ZOOMS].reverse().find(z => z < cur - 0.001);
    if (next) this.setZoom(next);
  }
  async setRtl(rtl) {
    if (!this.src || rtl === this.rtl) return;
    this.rtl = rtl;
    this.src.rtl = rtl;
    await db.updateBook(this.book.id, { rtl });
    this.book.rtl = rtl;
    this.build();
  }
  updatePanMode() {
    const st = this.stage;
    const pan = st.scrollWidth > st.clientWidth + 8 || st.scrollHeight > st.clientHeight + 8;   // 幾 px 的誤差（書頁下緣的影子）不算放大
    this.pan = pan;
    st.classList.toggle('pan', pan);
    $('panHint').classList.toggle('hidden', !pan);
    clearTimeout(this._hintTimer);
    if (pan) this._hintTimer = setTimeout(() => $('panHint').classList.add('hidden'), 3500);
  }

  /* ---------------- 文字設定（EPUB／TXT） ---------------- */
  async applyText(patch) {
    if (!this.isFlow) return;
    Object.assign(this.textOpts, patch);
    localStorage.setItem('err.text', JSON.stringify(this.textOpts));
    this.renderTextPanel();
    clearTimeout(this._textTimer);
    this._textTimer = setTimeout(() => {
      this.loc = this.src.locate(this.page);
      this.build();
    }, 250);
  }
  async setVertical(v) {
    if (!this.isFlow || v === this.src.vertical) return;
    this.loc = this.src.locate(this.page);
    this.src.vertical = v;
    this.src.key = '';
    // 直排通常右翻、橫排通常左翻
    this.rtl = v;
    this.src.rtl = v;
    this.book.vertical = v; this.book.rtl = v;
    await db.updateBook(this.book.id, { vertical: v, rtl: v });
    this.renderTextPanel();
    this.build();
  }
  /** 切回某個排版（手寫註記是在那個排版畫的） */
  async switchLayout(tag) {
    if (!this.isFlow) return;
    const [font, size, lh, v] = tag.split('|');
    this.loc = this.src.locate(this.page);
    Object.assign(this.textOpts, { font, size: +size, lh: +lh });
    localStorage.setItem('err.text', JSON.stringify(this.textOpts));
    const vert = v === 'v';
    if (vert !== this.src.vertical) {
      this.src.vertical = vert; this.src.key = '';
      this.rtl = vert; this.src.rtl = vert;
      this.book.vertical = vert; this.book.rtl = vert;
      await db.updateBook(this.book.id, { vertical: vert, rtl: vert });
    }
    this.renderTextPanel();
    await this.build();
  }
  async setEncoding(enc) {
    if (!this.book || this.book.format !== 'txt') return;
    this.loc = this.src.locate(this.page);
    this.book.encoding = enc === 'auto' ? undefined : enc;
    await db.updateBook(this.book.id, { encoding: this.book.encoding });
    const blob = await db.getFile(this.book.id);
    const old = this.src;
    this.src = await openSource('txt', blob, { vertical: old.vertical, rtl: this.rtl, encoding: this.book.encoding }, this.book.fileName);
    old.destroy();
    this.rendered.clear();
    await this.build();
    this.toc = await this.src.getToc();
    $('tocBtn').classList.toggle('hidden', !this.toc.length);
    this.renderTextPanel();
  }

  renderTextPanel() {
    const pop = document.querySelector('.text-pop');
    if (!pop || !this.src) return;
    const o = this.textOpts;
    const isTxt = this.book.format === 'txt';
    pop.innerHTML = `
      <h4>Aa 文字設定</h4>
      <div class="row"><label>字型</label><div class="chips">${Object.entries(FONTS).map(([k, f]) =>
        `<button class="chip${o.font === k ? ' on' : ''}" data-font="${k}" style="font-family:${f.css.replace(/"/g, '&quot;')}" title="${f.note || ''}">${f.name}</button>`).join('')}</div></div>
      <div class="row"><label>字級</label><button class="chip" data-size="-1">A－</button><b class="val">${o.size}</b><button class="chip" data-size="1">A＋</button></div>
      <div class="row"><label>行距</label><button class="chip" data-lh="-0.1">－</button><b class="val">${o.lh.toFixed(1)}</b><button class="chip" data-lh="0.1">＋</button></div>
      <div class="row"><label>排版</label><div class="chips">
        <button class="chip${!this.src.vertical ? ' on' : ''}" data-vert="0">橫排</button>
        <button class="chip${this.src.vertical ? ' on' : ''}" data-vert="1">直排</button></div></div>
      ${isTxt ? `<div class="row"><label>編碼</label><select data-enc>
        ${['auto', 'utf-8', 'big5', 'gbk', 'utf-16le'].map(e => `<option value="${e}"${(this.book.encoding || 'auto') === e ? ' selected' : ''}>${e === 'auto' ? '自動（目前：' + (this.src.encoding || '?') + '）' : e.toUpperCase()}</option>`).join('')}
        </select></div><p class="hint">文字是亂碼時，換一個編碼試試。</p>` : ''}
      <p class="hint">共 ${this.n} 頁${this.src.layoutMs != null ? `・排版 ${(this.src.layoutMs / 1000).toFixed(1)} 秒` : ''}</p>`;
  }

  toggleTextPanel(anchor) {
    if (document.querySelector('.text-pop')) { this.closePanels(); return; }
    this.closePanels();
    const pop = document.createElement('div');
    pop.className = 'text-pop';
    document.body.appendChild(pop);
    this.renderTextPanel();
    const r = anchor.getBoundingClientRect();
    pop.style.top = r.bottom + 6 + 'px';
    pop.style.left = Math.max(8, Math.min(r.left - 120, innerWidth - pop.offsetWidth - 8)) + 'px';
    pop.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.font) this.applyText({ font: b.dataset.font });
      if (b.dataset.size) this.applyText({ size: Math.max(12, Math.min(40, this.textOpts.size + +b.dataset.size)) });
      if (b.dataset.lh) this.applyText({ lh: Math.round(Math.max(1.2, Math.min(3, this.textOpts.lh + +b.dataset.lh)) * 10) / 10 });
      if (b.dataset.vert) this.setVertical(b.dataset.vert === '1');
    });
    pop.addEventListener('change', e => { if (e.target.matches('[data-enc]')) this.setEncoding(e.target.value); });
  }

  /* ---------------- 目錄 ---------------- */
  toggleToc() {
    const panel = $('tocPanel');
    if (!panel.classList.contains('hidden')) { this.closePanels(); return; }
    this.closePanels();
    const list = $('tocList');
    list.innerHTML = '';
    this.toc.forEach((t, k) => {
      const b = document.createElement('button');
      b.className = 'toc-item';
      b.style.paddingLeft = 14 + t.level * 16 + 'px';
      b.dataset.k = k;
      b.innerHTML = '<span></span><small></small>';
      b.firstChild.textContent = t.title || '（無標題）';
      b.lastChild.textContent = t.page + 1;
      b.onclick = () => { this.goTo(t.page); this.closePanels(); };
      list.appendChild(b);
    });
    panel.classList.remove('hidden');
    this.highlightToc(true);
  }
  highlightToc(scroll) {
    const list = $('tocList');
    if (!this.toc.length || $('tocPanel').classList.contains('hidden')) return;
    let cur = -1;
    const last = this.visiblePages().slice(-1)[0];
    this.toc.forEach((t, k) => { if (t.page <= last) cur = k; });
    list.querySelectorAll('.toc-item').forEach(b => b.classList.toggle('on', +b.dataset.k === cur));
    if (scroll) list.querySelector('.toc-item.on')?.scrollIntoView({ block: 'center' });
  }
  /** 註記清單、搜尋結果：標出「目前這幾頁」 */
  markPanelPage(vis) {
    for (const id of ['notesList', 'searchList']) {
      const list = $(id);
      if (list.closest('.hidden')) continue;
      list.querySelectorAll('.note-item').forEach(b => b.classList.toggle('on', vis.includes(+b.dataset.page)));
    }
  }
  /** search：true＝搜尋面板不動（點頁面時）；'hide'＝收起搜尋面板但頁面上的標記留著（手機跳到結果）；不給＝全部關 */
  closePanels(search) {
    $('tocPanel').classList.add('hidden');
    $('notesPanel').classList.add('hidden');
    if (search !== true && this.search) {
      $('searchPanel').classList.add('hidden');
      this.search.onClose(search === 'hide');
    }
    document.querySelectorAll('.text-pop').forEach(p => p.remove());
  }

  /* ---------------- 介面事件 ---------------- */
  bindUi() {
    $('backBtn').onclick = () => this.onClose();
    $('prevBtn').onclick = () => this.left();
    $('nextBtn').onclick = () => this.right();
    $('singleBtn').onclick = () => this.setMode('single');
    $('doubleBtn').onclick = () => this.setMode('double');
    $('zoomIn').onclick = () => this.zoomStep(1);
    $('zoomOut').onclick = () => this.zoomStep(-1);
    $('zoomVal').onclick = () => this.setZoom(1);
    $('fullBtn').onclick = () => this.toggleFullscreen();
    // 收起／打開工具列（手機很需要）；記住
    $('barMore').onclick = () => {
      const on = $('readerView').querySelector('.reader-bar').classList.toggle('expanded');
      $('barMore').setAttribute('aria-expanded', on);
      window.dispatchEvent(new Event('resize'));
    };
    $('barHide').onclick = () => this.setBarsHidden(true);
    $('barShow').onclick = () => this.setBarsHidden(false);
    if (localStorage.getItem('err.barsHidden') === '1') this.setBarsHidden(true, true);
    $('tocBtn').onclick = () => this.toggleToc();
    $('tocClose').onclick = () => this.closePanels();
    $('textBtn').onclick = e => this.toggleTextPanel(e.currentTarget);
    $('dirBtn').onclick = () => this.setRtl(!this.rtl);
    $('pageSlider').oninput = e => { $('pageInput').value = e.target.value; };
    $('pageSlider').onchange = e => this.goTo(+e.target.value - 1);
    $('pageInput').onkeydown = e => { if (e.key === 'Enter') { this.goTo(+e.target.value - 1); e.target.blur(); } };
    document.addEventListener('mousedown', e => {
      if (!e.target.closest('.text-pop, #textBtn, #tocPanel, #tocBtn, #notesPanel, #notesBtn, #searchPanel, #searchBtn, .anno-pop, #dlg, .toast')) this.closePanels(true);
    });

    // 放大後：拖曳移動畫面（攔下滑鼠，不讓翻頁）
    const st = this.stage;
    let drag = null;
    const down = e => {
      if (!this.pan || (this.anno.tool !== 'browse' && !this.anno.fingerBrowses())) return;
      if (e.target.closest('button, .anno-note, mark.hl')) return;
      e.stopPropagation();
      const pt = e.touches ? e.touches[0] : e;
      drag = { x: pt.clientX, y: pt.clientY, sl: st.scrollLeft, stp: st.scrollTop };
      st.classList.add('dragging');
    };
    const move = e => {
      if (!drag) return;
      const pt = e.touches ? e.touches[0] : e;
      st.scrollLeft = drag.sl - (pt.clientX - drag.x);
      st.scrollTop = drag.stp - (pt.clientY - drag.y);
      e.preventDefault();
    };
    const up = () => { drag = null; st.classList.remove('dragging'); };
    this.cancelPan = up;
    st.addEventListener('mousedown', down, true);
    st.addEventListener('touchstart', down, { capture: true, passive: true });
    window.addEventListener('mousemove', move);
    window.addEventListener('touchmove', move, { passive: false });
    window.addEventListener('mouseup', up);
    window.addEventListener('touchend', up);

    bindPinch(this);
    bindSwipe(this);

    st.addEventListener('wheel', e => {
      if (!this.isOpen) return;
      if (e.ctrlKey) { e.preventDefault(); this.zoomStep(e.deltaY < 0 ? 1 : -1); return; }
      if (this.pan) return;
      e.preventDefault();
      const now = performance.now();
      if (now < this._wheelLock) return;
      this._wheelLock = now + 450;
      if (e.deltaY > 0 || e.deltaX > 0) this.next(); else this.prev();
    }, { passive: false });

    let rt = 0;
    window.addEventListener('resize', () => {
      if (!this.isOpen) return;
      clearTimeout(rt);
      rt = setTimeout(() => {
        if (this.isFlow) this.loc = this.src.locate(this.page);
        this.build();
      }, 250);
    });
  }

  setBarsHidden(on, quiet) {
    $('readerView').classList.toggle('bars-hidden', on);
    $('barShow').classList.toggle('hidden', !on);
    localStorage.setItem('err.barsHidden', on ? '1' : '0');
    if (on && !quiet) this.toast && this.toast('工具列收起來了：右上角 ﹀ 或按 U 打開');
    window.dispatchEvent(new Event('resize'));
  }

  onKey(e) {
    if (!this.isOpen) return false;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); this.search.open(); return true; }
    if (e.key === 'F3') { e.preventDefault(); this.search.q ? this.search.step(e.shiftKey ? -1 : 1) : this.search.open(); return true; }
    if (e.target.matches('input, select, textarea') || e.target.isContentEditable) return false;
    const panelOpen0 = document.querySelector('.text-pop') || !$('tocPanel').classList.contains('hidden') || !$('notesPanel').classList.contains('hidden') || !$('searchPanel').classList.contains('hidden');
    if (!(e.key === 'Escape' && (panelOpen0 || this.anno.popOpen)) && this.present.onKey(e)) { e.preventDefault(); return true; }
    if (e.key === '/' && !e.ctrlKey && !e.altKey) { e.preventDefault(); this.search.open(); return true; }
    if (this.anno.onKey(e)) { e.preventDefault(); return true; }
    const panelOpen = document.querySelector('.text-pop') || !$('tocPanel').classList.contains('hidden') || !$('notesPanel').classList.contains('hidden') || !$('searchPanel').classList.contains('hidden');
    if (!e.ctrlKey && !e.altKey && !e.metaKey && !(e.key === 'Escape' && panelOpen) && this.tts.onKey(e)) { e.preventDefault(); return true; }
    const k = e.key;
    if (k === 'ArrowRight') this.right();
    else if (k === 'ArrowLeft') this.left();
    else if (k === 'PageDown' || (k === ' ' && !this.pan)) this.next();
    else if (k === 'PageUp') this.prev();
    else if (k === 'Home') this.goTo(0);
    else if (k === 'End') this.goTo(this.n - 1);
    else if (k === '+' || k === '=') this.zoomStep(1);
    else if (k === '-' || k === '_') this.zoomStep(-1);
    else if (k === '0') this.setZoom(1);
    else if (k === '1') this.setMode('single');
    else if (k === '2') this.setMode('double');
    else if (k === 'f' || k === 'F') this.toggleFullscreen();
    else if (k === 'u' || k === 'U') this.setBarsHidden(!$('readerView').classList.contains('bars-hidden'));
    else if (k === 't' || k === 'T') { if (this.toc.length) this.toggleToc(); }
    else if ((k === 'r' || k === 'R') && !e.ctrlKey && !e.metaKey && !e.altKey) this.tts.on ? this.tts.stop() : this.tts.start();
    else if (k === 'Escape') {
      if (document.querySelector('.text-pop') || !$('tocPanel').classList.contains('hidden') || !$('notesPanel').classList.contains('hidden') || !$('searchPanel').classList.contains('hidden')) this.closePanels();
      else if (!document.fullscreenElement) this.onClose();
    }
    else return false;
    e.preventDefault();
    return true;
  }

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  }
}
