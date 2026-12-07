// 翻頁加速（v0.11）：PDF／漫畫每頁畫好後存一張 JPEG（IndexedDB pagecache），下次翻到直接拿來用
// - 掃描的 PDF 每頁都是 300dpi 大圖，光是解開圖片就要 0.3～1 秒；存起來的 JPEG 只要幾十毫秒
// - 只存「畫得慢」的頁（超過 SLOW_MS）；向量文字頁本來就快，不佔空間
// - 大書會出現提示「⚡ 先把每一頁準備好」：在背景一頁一頁畫好存起來，老師翻頁時會先讓路
// - 暫存可以隨時清掉（儲存空間面板），不放進備份
import { db } from './db.js';

const $ = id => document.getElementById(id);
const SLOW_MS = 120;          // 畫超過這麼久才存
const MAX_STORE_W = 2000;     // 存的圖最寬這麼多（投影放大、縮放超過就重畫）
const QUALITY = 0.85;

function toJpeg(cv) {
  let src = cv;
  if (cv.width > MAX_STORE_W) {
    src = document.createElement('canvas');
    src.width = MAX_STORE_W; src.height = Math.round(cv.height * MAX_STORE_W / cv.width);
    src.getContext('2d').drawImage(cv, 0, 0, src.width, src.height);
  }
  return new Promise(ok => src.toBlob(b => { if (src !== cv) src.width = 0; ok(b); }, 'image/jpeg', QUALITY));
}

export class PageCache {
  constructor(reader) {
    this.r = reader;
    this.slow = [];        // 這本書最近幾頁畫多久（決定要不要提示預先準備）
    this.have = new Map(); // 頁 → 暫存的寬度（開書時讀一次，之後自己記）
    this.prep = null;      // 正在預先準備 { stop }
    $('prepGo').onclick = () => this.prepareAll();
    $('prepNo').onclick = () => { this.hideBar(); if (this.r.book) sessionStorage.setItem('err.prepNo.' + this.r.book.id, '1'); };
    $('prepStop').onclick = () => this.stop();
  }

  get on() { const r = this.r; return !!(r.src && !r.isFlow && r.book); }

  /** 開書：記下這本書哪些頁已經存好 */
  async load(book) {
    this.stop();
    this.hideBar();
    this.slow = [];
    this.have = new Map();
    this.bookId = book.id;
    if (book.format !== 'pdf' && book.format !== 'comic') return;
    const st = await db.pageCacheStats().catch(() => new Map());
    const o = st.get(book.id);
    if (o) this.have = new Map(o.pages);   // 頁 → 存的寬度
  }
  reset() { this.stop(); this.hideBar(); this.bookId = null; this.have = new Map(); }

  /** 有夠大的暫存就畫成 w×h 的 canvas；沒有就回 null */
  async get(p, w, h) {
    if (!this.on || !this.have.has(p)) return null;
    const rec = await db.getPage(this.bookId, p).catch(() => null);
    if (!rec || !rec.blob) { this.have.delete(p); return null; }
    this.have.set(p, rec.w);
    if (rec.w < w * 0.97 || Math.abs(rec.h / rec.w - h / w) > 0.02) return null;
    try {
      const bmp = await createImageBitmap(rec.blob);
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const g = cv.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      return cv;
    } catch { return null; }
  }

  /** 畫好一頁：畫得慢就存起來（背景做，不擋翻頁） */
  async afterRender(p, cv, ms, force) {
    if (!this.on) return;
    this.slow.push(ms);
    if (this.slow.length > 6) this.slow.shift();
    this.maybeOffer();
    if (!force && ms < SLOW_MS) return;
    const want = Math.min(cv.width, MAX_STORE_W);
    if ((this.have.get(p) || 0) >= want * 0.97) return;
    const bookId = this.bookId;
    const blob = await toJpeg(cv);
    if (!blob || bookId !== this.bookId) return;
    const w = Math.min(cv.width, MAX_STORE_W), h = Math.round(cv.height * w / cv.width);
    await db.putPage({ id: bookId + '|' + p, bookId, p, w, h, blob, at: Date.now() }).catch(err => console.warn('頁面暫存沒存好', err));
    this.have.set(p, w);
  }

  /* ---------------- 預先準備 ---------------- */
  /** 這本書畫得慢、還沒準備好的頁很多 → 問老師要不要先準備 */
  maybeOffer() {
    const r = this.r;
    if (this.prep || this.offered || this.slow.length < 3) return;
    const avg = this.slow.reduce((a, b) => a + b, 0) / this.slow.length;
    if (avg < 250 || r.n < 20) return;
    if (this.have.size > r.n * 0.8) return;
    if (sessionStorage.getItem('err.prepNo.' + this.bookId)) return;
    this.offered = true;
    const left = r.n - this.have.size;
    const min = Math.max(1, Math.round(left * avg / 60000));
    $('prepMsg').textContent = `這本書每頁要畫 ${(avg / 1000).toFixed(1)} 秒，要先把 ${left} 頁準備好嗎？（約 ${min} 分鐘，可以邊看邊準備；之後翻頁很快）`;
    this.showBar('ask');
  }
  showBar(state) {
    const b = $('prepBar');
    b.classList.remove('hidden');
    b.dataset.state = state;
  }
  hideBar() { $('prepBar').classList.add('hidden'); }

  async prepareAll() {
    const r = this.r;
    if (!this.on || this.prep) return;
    const src = r.src, bookId = this.bookId;
    const job = { stopped: false };
    this.prep = job;
    this.showBar('run');
    const todo = [];
    // 從目前這頁往後先準備，再補前面
    for (let k = 0; k < r.n; k++) { const p = (r.page + k) % r.n; if (!this.have.has(p)) todo.push(p); }
    let done = 0;
    const total = todo.length, t0 = performance.now();
    const alive = () => !job.stopped && r.src === src && this.bookId === bookId;
    for (const p of todo) {
      // 老師在翻頁、畫畫面的時候先讓路
      while (alive() && (r.working || r.queue.length)) await new Promise(ok => setTimeout(ok, 120));
      if (!alive()) break;
      if (this.have.has(p)) { done++; continue; }
      const { w, h } = r.targetSize();
      let cv = null;
      try {
        cv = await src.renderToCanvas(p, w, h, () => !alive() || r.queue.length > 0);
      } catch (err) { console.warn('準備第', p + 1, '頁失敗', err); }
      if (!alive()) { if (cv) cv.width = 0; break; }
      if (!cv) continue;   // 讓路被取消：下一輪再來（留在 todo 外面也沒關係，之後翻到會自己存）
      await this.afterRender(p, cv, 9999, true);
      cv.width = 0;
      done++;
      const sec = (performance.now() - t0) / done * (total - done) / 1000;
      $('prepMsg').textContent = `⚡ 正在準備頁面：${done} / ${total}（還要約 ${sec > 90 ? Math.round(sec / 60) + ' 分鐘' : Math.max(1, Math.round(sec)) + ' 秒'}）`;
      $('prepProg').style.width = (done / total * 100) + '%';
    }
    const finished = alive() && done >= total;
    this.prep = null;
    if (finished) {
      $('prepMsg').textContent = `⚡ 全部 ${total} 頁準備好了，之後翻頁會很快`;
      this.showBar('done');
      setTimeout(() => { if ($('prepBar').dataset.state === 'done') this.hideBar(); }, 4000);
    } else if (r.src === src) this.hideBar();
  }
  stop() {
    if (this.prep) this.prep.stopped = true;
    this.prep = null;
    this.offered = false;
    if ($('prepBar').dataset.state === 'run') this.hideBar();
  }
}
