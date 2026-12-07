// 朗讀（🗣、R 鍵）：用瀏覽器內建的語音（Windows 的「Hanhan／Yating／Zhiwei」等，不用網路）把書唸出來
// - 一句一句唸：唸到哪一句就在頁面上標出來；下一句在別頁就自動翻過去
// - EPUB／TXT：每一章的純文字（和劃重點、搜尋同一套「章內第幾個字」），段落、標題各自斷句
// - PDF：每一頁的文字層（pdf.js），中文斷行接起來再唸；掃描的 PDF 沒有文字
// - 暫停＝停掉這一句，繼續時這一句從頭唸（各瀏覽器的 pause() 不可靠）
// - 唸的時候背景音樂自動調小
import { wrapText, unwrapMarks } from './search.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const RATES = [0.6, 0.8, 1, 1.2, 1.4, 1.7, 2];
const MAX_LEN = 90;           // 一句太長就在逗號切開（有些語音唸太久會自己停掉）
const CJK = /[⺀-鿿豈-﫿㐀-䶿]/;
const BLOCK = 'p,div,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th,dt,dd,figcaption,section,article,tr,header,footer,aside,caption';

/** 把 raw 切成一句一句：[{s, e}]（raw 裡的位置）。cuts＝一定要斷開的位置（段落開頭） */
export function splitSentences(raw, cuts = []) {
  const out = [];
  const cutSet = new Set(cuts);
  let s = 0;
  const push = (a, b) => {
    // 去掉前後空白
    while (a < b && /\s/.test(raw[a])) a++;
    while (b > a && /\s/.test(raw[b - 1])) b--;
    if (b <= a) return;
    const t = raw.slice(a, b);
    if (!/[\p{L}\p{N}]/u.test(t)) return;                 // 只有標點
    if (/^[\d\s.\-–—\/|·•]+$/.test(t) && t.length < 8) return; // 頁碼之類
    // 太長：在逗號、頓號、分號後切
    while (b - a > MAX_LEN) {
      let k = -1;
      for (let i = a + MAX_LEN; i > a + 20; i--) if (/[，、,；;：:]/.test(raw[i - 1])) { k = i; break; }
      if (k < 0) {
        for (let i = a + MAX_LEN; i > a + 20; i--) if (/\s/.test(raw[i - 1])) { k = i; break; }
      }
      if (k < 0) k = a + MAX_LEN;
      out.push({ s: a, e: k });
      a = k;
      while (a < b && /\s/.test(raw[a])) a++;
    }
    if (b > a) out.push({ s: a, e: b });
  };
  for (let i = 0; i < raw.length; i++) {
    if (cutSet.has(i) && i > s) { push(s, i); s = i; }
    const c = raw[i];
    if (/[。！？!?；;…]/.test(c) || (c === '.' && (i + 1 >= raw.length || /\s/.test(raw[i + 1]) || CJK.test(raw[i + 1] || '')) && !/\d/.test(raw[i - 1] || ''))) {
      let j = i + 1;
      while (j < raw.length && /[。！？!?…」』”’）)〉》】\]"'.]/.test(raw[j])) j++;
      push(s, j); s = j; i = j - 1;
    } else if (c === '\n' && raw[i + 1] === '\n') {
      push(s, i); s = i;
    }
  }
  push(s, raw.length);
  return out;
}

/** 要唸的字：PDF 的斷行接起來（中文之間不要空格），多餘的空白拿掉 */
function speakText(t) {
  return t
    .replace(/[⺀-⿟豈-﫿]/g, c => c.normalize('NFKC'))   // PDF 常見的康熙部首字（⽬⼗）→ 一般字，語音才唸得對
    .replace(/([⺀-鿿豈-﫿　-〿＀-￯])\s+(?=[⺀-鿿豈-﫿　-〿＀-￯])/g, '$1')
    .replace(/\s+/g, ' ').trim();
}

/** 文字書：第 ch 章每個段落（區塊元素）開頭在章內第幾個字；skip＝不唸的地方（注音、ruby 的讀音） */
function blockCuts(src, ch) {
  const frag = src.tpl(ch);
  const cuts = [], skip = [];
  const tw = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  let pos = 0, lastBlock = null, n;
  while ((n = tw.nextNode())) {
    if (n.nodeType === 1) { if (n.nodeName === 'BR') cuts.push(pos); continue; }
    const pe = n.parentElement;
    if (pe && pe.closest('rt, rp')) { skip.push([pos, pos + n.data.length]); pos += n.data.length; continue; }
    const b = pe ? pe.closest(BLOCK) : null;
    if (b !== lastBlock) { cuts.push(pos); lastBlock = b; }
    pos += n.data.length;
  }
  return { cuts, skip };
}

export class Reading {
  constructor(reader) {
    this.r = reader;
    const st = JSON.parse(localStorage.getItem('err.tts') || '{}');
    this.rate = st.rate || 1;
    this.voiceURI = st.voice || '';
    this.on = false;          // 朗讀模式（下面的控制列開著）
    this.playing = false;     // 正在唸（不是暫停）
    this.pos = null;          // 文字書 {ch, i}；PDF {page, i}
    this.cache = new Map();   // 文字書：ch → { key, list:[{s,e,page}] }；PDF：page → [{s,e}]
    this.uttId = 0;
    this.bind();
    this.loadVoices();
    if (this.synth) this.synth.onvoiceschanged = () => this.loadVoices();
  }

  get synth() { return window.speechSynthesis || null; }

  save() { localStorage.setItem('err.tts', JSON.stringify({ rate: this.rate, voice: this.voiceURI })); }

  /* ---------------- 語音清單 ---------------- */
  loadVoices() {
    const sel = $('ttsVoice');
    if (!sel || !this.synth) return;
    const all = this.synth.getVoices();
    this.voices = all;
    if (!all.length) { sel.innerHTML = '<option value="">（系統預設）</option>'; return; }
    const score = v => (/^zh[-_]TW/i.test(v.lang) ? 0 : /^zh[-_](HK|Hant)/i.test(v.lang) ? 1 : /^zh/i.test(v.lang) ? 2 : /^ja/i.test(v.lang) ? 4 : /^en/i.test(v.lang) ? 5 : 6) * 2 + (v.localService ? 0 : 1);
    const sorted = [...all].sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
    if (!this.voiceURI || !all.some(v => v.voiceURI === this.voiceURI)) this.voiceURI = sorted[0].voiceURI;
    const name = v => v.name.replace(/^Microsoft\s+/, '').replace(/\s+Online\s*\(Natural\)/, '（自然）').replace(/ - .*$/, '');
    const lang = v => /^zh[-_]TW/i.test(v.lang) ? '台灣' : /^zh[-_]HK/i.test(v.lang) ? '香港' : /^zh/i.test(v.lang) ? '中國' : /^ja/i.test(v.lang) ? '日語' : /^en/i.test(v.lang) ? '英語' : v.lang;
    sel.innerHTML = sorted.map(v => `<option value="${esc(v.voiceURI)}"${v.voiceURI === this.voiceURI ? ' selected' : ''}>${esc(lang(v) + '　' + name(v))}${v.localService ? '' : '　🌐需要網路'}</option>`).join('');
  }
  get voice() { return (this.voices || []).find(v => v.voiceURI === this.voiceURI) || null; }

  bind() {
    $('ttsBtn').onclick = () => (this.on ? this.stop() : this.start());
    $('ttsPlay').onclick = () => (this.playing ? this.pause() : this.resume());
    $('ttsPrev').onclick = () => this.skip(-1);
    $('ttsNext').onclick = () => this.skip(1);
    $('ttsStop').onclick = () => this.stop();
    const rs = $('ttsRate');
    rs.innerHTML = RATES.map(v => `<option value="${v}">${v === 1 ? '正常' : v + ' 倍'}</option>`).join('');
    rs.value = String(RATES.includes(this.rate) ? this.rate : 1);
    rs.onchange = () => { this.rate = +rs.value; this.save(); if (this.playing) this.speakCur(); };
    $('ttsVoice').onchange = e => { this.voiceURI = e.target.value; this.save(); if (this.playing) this.speakCur(); };
  }

  /* ---------------- 開始／停止 ---------------- */
  async start() {
    const r = this.r;
    if (!r.isOpen) return;
    if (!this.synth || typeof SpeechSynthesisUtterance === 'undefined') { r.toast('這個瀏覽器不能朗讀（請用 Edge 或 Chrome）', true); return; }
    if (!r.isFlow && !r.src.getPageText) { r.toast('漫畫和圖片沒有文字可以朗讀', true); return; }
    this.loadVoices();
    this.on = true;
    $('ttsBar').classList.remove('hidden');
    $('ttsBtn').classList.add('on');
    $('readerView').classList.add('tts-on');
    window.dispatchEvent(new Event('resize'));   // 下面多了一列：書重新算大小
    const ok = await this.seekPage(r.visiblePages()[0] ?? r.page);
    if (!this.on) return;
    if (!ok) { this.stop(); r.toast('從這裡到最後都沒有文字可以唸' + (r.isFlow ? '' : '（可能是掃描的圖片）'), true); return; }
    this.resume();
  }
  stop() {
    this.on = false;
    this.halt();
    this.pos = null;
    this.clearMarks();
    $('ttsBar').classList.add('hidden');
    $('ttsBtn').classList.remove('on');
    $('readerView').classList.remove('tts-on');
    window.dispatchEvent(new Event('resize'));
    this.setStatus('');
  }
  /** 換書、關書 */
  reset() { if (this.on) this.stop(); this.cache.clear(); }

  pause() {
    this.halt();
    this.setStatus('暫停中');
  }
  resume() {
    if (!this.pos) return;
    this.playing = true;
    this.duck(true);
    this.wake(true);
    $('ttsPlay').textContent = '⏸';
    $('ttsPlay').title = '暫停（空白鍵）';
    this.speakCur();
  }
  /** 停掉正在唸的（不關控制列） */
  halt() {
    this.playing = false;
    this.uttId++;
    clearTimeout(this._dog);
    try { this.synth && this.synth.cancel(); } catch {}
    this.duck(false);
    this.wake(false);
    $('ttsPlay').textContent = '▶';
    $('ttsPlay').title = '繼續唸（空白鍵）';
  }

  async skip(d) {
    if (!this.pos) return;
    const was = this.playing;
    this.halt();
    const p = await this.move(this.pos, d);
    if (!p) { this.r.toast(d > 0 ? '已經是最後一句了' : '已經是第一句了'); if (was) this.resume(); return; }
    this.pos = p;
    await this.showCur();
    if (was) this.resume();
  }

  /* ---------------- 句子 ---------------- */
  /** 文字書：第 ch 章的句子＋每句在第幾頁（排版變了要重算） */
  async flowList(ch) {
    const src = this.r.src;
    let c = this.cache.get(ch);
    if (c && c.key === src.key) return c.list;
    let raw = src.chapterText(ch);
    const { cuts, skip } = blockCuts(src, ch);
    if (skip.length) {   // 讀音換成空白（長度不變，位置才對得上）
      const a = raw.split('');
      for (const [x, y] of skip) for (let k = x; k < y; k++) a[k] = ' ';
      raw = a.join('');
    }
    const list = splitSentences(raw, cuts);
    const pages = await src.pagesOfOffsets(list.map(x => ({ ch, off: x.s })));
    list.forEach((x, k) => { x.page = pages[k]; x.text = speakText(raw.slice(x.s, x.e)); });
    this.cache.set(ch, { key: src.key, list });
    return list;
  }
  async pdfList(page) {
    let c = this.cache.get(page);
    if (c) return c;
    const t = await this.r.search.pdfPage(page);
    // 頁首、頁尾（書名、頁碼）不唸；行距突然變大、字的大小變了＝新的段落（標題）
    const chars = t.raw.split('');
    const cuts = [];
    let prev = null, lineX = null;
    t.items.forEach((it, j) => {
      if (it.x == null) return;
      const a = t.starts[j], b = a + it.str.length;
      const yr = it.y / t.vh;
      if (yr < 0.07 || yr > 0.93) {
        for (let k = a; k < b; k++) chars[k] = ' ';
        cuts.push(a, b);
        return;
      }
      if (prev && !it.vert && !prev.vert) {
        const dy = Math.abs(it.y - prev.y);
        const newLine = dy > it.fh * 0.5;
        if (dy > Math.max(it.fh, prev.fh) * 2.2 ||                                       // 段落間距
            (newLine && Math.abs(it.fh - prev.fh) > Math.min(it.fh, prev.fh) * 0.25) ||  // 標題（字的大小不同）
            (newLine && lineX != null && it.x - lineX > it.fh * 1.2)) cuts.push(a);       // 往內縮排（段落開頭、條列）
        if (newLine) lineX = it.x;
      } else if (!prev) lineX = it.x;
      prev = it;
    });
    const raw = chars.join('');
    c = splitSentences(raw, cuts).map(x => ({ ...x, page, text: speakText(raw.slice(x.s, x.e)) }));
    this.cache.set(page, c);
    return c;
  }
  async listOf(pos) { return this.r.isFlow ? this.flowList(pos.ch) : this.pdfList(pos.page); }
  async sentence(pos) { const l = await this.listOf(pos); return l[pos.i] || null; }

  /** 從第 p 頁的第一句開始 */
  async seekPage(p) {
    const r = this.r, src = r.src;
    if (r.isFlow) {
      for (let ch = src.chapterOf(p); ch < src.chapters.length; ch++) {
        const l = await this.flowList(ch);
        const i = l.findIndex(x => x.page >= p);
        if (i >= 0) { this.pos = { ch, i }; await this.showCur(); return true; }
      }
      return false;
    }
    for (let pg = p, empty = 0; pg < src.pageCount && empty < 40; pg++) {
      let l = [];
      try { l = await this.pdfList(pg); } catch {}
      if (l.length) { this.pos = { page: pg, i: 0 }; await this.showCur(); return true; }
      empty++;
    }
    return false;
  }
  /** 往前／往後 d 句 */
  async move(pos, d) {
    const r = this.r, src = r.src;
    let { i } = pos, unit = r.isFlow ? pos.ch : pos.page;
    const total = r.isFlow ? src.chapters.length : src.pageCount;
    let l = await this.listOf(pos);
    i += d;
    for (let guard = 0; guard < 60; guard++) {
      if (i >= 0 && i < l.length) return r.isFlow ? { ch: unit, i } : { page: unit, i };
      unit += d > 0 ? 1 : -1;
      if (unit < 0 || unit >= total) return null;
      try { l = await (r.isFlow ? this.flowList(unit) : this.pdfList(unit)); } catch { l = []; }
      i = d > 0 ? 0 : l.length - 1;
    }
    return null;
  }

  /* ---------------- 唸 ---------------- */
  async speakCur() {
    if (!this.on || !this.pos) return;
    const id = ++this.uttId;
    try { this.synth.cancel(); } catch {}
    const x = await this.sentence(this.pos);
    if (id !== this.uttId) return;
    if (!x) { this.stop(); return; }
    await this.showCur();
    if (id !== this.uttId) return;
    const u = new SpeechSynthesisUtterance(x.text);
    const v = this.voice;
    if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'zh-TW';
    u.rate = this.rate;
    const done = () => { if (id === this.uttId) this.next(); };
    u.onend = done;
    u.onerror = e => {
      if (id !== this.uttId) return;
      if (e && (e.error === 'interrupted' || e.error === 'canceled')) return;
      console.warn('朗讀失敗', e && e.error);
      this.next();
    };
    u.onboundary = () => this.feedDog(id, x.text);
    this.feedDog(id, x.text);
    this.synth.speak(u);
    this.setStatus('');
  }
  /** 有些語音唸完不會通知：太久沒動靜就當作唸完了 */
  feedDog(id, text) {
    clearTimeout(this._dog);
    const ms = 6000 + text.length * 450 / this.rate;
    this._dog = setTimeout(() => { if (id === this.uttId && this.playing) { try { this.synth.cancel(); } catch {} this.next(); } }, ms);
  }
  async next() {
    clearTimeout(this._dog);
    if (!this.playing) return;
    const id = this.uttId;
    const p = await this.move(this.pos, 1);
    if (id !== this.uttId) return;
    if (!p) { this.halt(); this.setStatus('唸完了'); this.r.toast('🗣 唸完了'); return; }
    this.pos = p;
    this.speakCur();
  }

  /* ---------------- 畫面 ---------------- */
  /** 目前這一句：翻到那一頁、標出來 */
  async showCur() {
    const x = await this.sentence(this.pos);
    if (!x) return;
    this.curPage = x.page;
    this.turnTo(x.page);
    this.redecorate();
    const sub = $('ttsText');
    if (sub) sub.textContent = x.text;
  }
  /** 翻到第 p 頁（正在翻頁動畫時先不翻，等翻完 onFlip 再補） */
  turnTo(p) {
    const r = this.r;
    if (r.visiblePages().includes(p)) return;
    const busy = r.flip && r.flip.getState && r.flip.getState() !== 'read';
    this.wantPage = p;
    clearTimeout(this._tt);
    if (busy) { this._tt = setTimeout(() => { if (this.on && this.curPage === p) this.turnTo(p); }, 250); return; }
    this.turning = true;
    try { r.goTo(p); } finally { this.turning = false; }
  }
  setStatus(t) { const s = $('ttsStatus'); if (s) s.textContent = t; }

  /** 使用者自己翻頁：從新的這一頁開始唸 */
  onFlip(vis) {
    if (!this.on || !this.pos || this.turning) return;
    // 朗讀自己翻的頁：翻完了，句子若又跑到更後面就再翻
    if (this.wantPage != null && (vis.includes(this.wantPage) || vis.includes(this.curPage))) {
      this.wantPage = null;
      if (!vis.includes(this.curPage)) this.turnTo(this.curPage);
      return;
    }
    if (vis.includes(this.curPage)) return;
    clearTimeout(this._ft);
    this._ft = setTimeout(async () => {
      if (!this.on) return;
      const v = this.r.visiblePages();
      if (v.includes(this.curPage)) return;
      const was = this.playing;
      this.halt();
      if (await this.seekPage(v[0])) { if (was) this.resume(); }
      else this.setStatus('這一頁沒有文字');
    }, 350);
  }
  /** 排版改了（字級、直橫排）：重算這一句在第幾頁 */
  async afterBuild() {
    if (!this.on || !this.pos) return;
    if (this.r.isFlow) this.cache.forEach((c, ch) => { if (c.key !== this.r.src.key) this.cache.delete(ch); });
    const x = await this.sentence(this.pos);
    if (x) { this.curPage = x.page; this.turnTo(x.page); }
    this.redecorate();
  }

  decorate(p, el) {
    if (!el || !this.on || !this.pos) return;
    const r = this.r;
    if (r.isFlow) {
      const flow = el.querySelector('.flow');
      if (!flow) return;
      unwrapMarks(flow, 'mark.tts');
      const c = this.cache.get(this.pos.ch);
      const x = c && c.list[this.pos.i];
      if (!x || r.src.chapterOf(p) !== this.pos.ch) return;
      wrapText(flow, x.s, x.e, () => { const m = document.createElement('mark'); m.className = 'tts'; return m; });
    } else {
      el.querySelector(':scope > .tts-layer')?.remove();
      if (p !== this.pos.page) return;
      const x = (this.cache.get(p) || [])[this.pos.i];
      const t = r.search.pdfText.get(p);
      if (!x || !t) return;
      const layer = document.createElement('div');
      layer.className = 'tts-layer';
      for (const rc of r.search.rectsOf(t, x.s, x.e, r.pw, r.ph)) {
        const d = document.createElement('i');
        d.style.cssText = `left:${rc.x * 100}%;top:${rc.y * 100}%;width:${rc.w * 100}%;height:${rc.h * 100}%`;
        layer.appendChild(d);
      }
      el.insertBefore(layer, el.querySelector(':scope > .anno') || el.querySelector(':scope > .page-shade'));
    }
  }
  redecorate() {
    const r = this.r;
    for (const p of r.rendered.keys()) this.decorate(p, r.pageEl(p));
    clearTimeout(this._rt);
    this._rt = setTimeout(() => { for (const p of r.visiblePages()) this.decorate(p, r.pageEl(p)); }, 700);
  }
  clearMarks() {
    clearTimeout(this._rt);
    document.querySelectorAll('#bookHolder .tts-layer').forEach(x => x.remove());
    document.querySelectorAll('#bookHolder .flow').forEach(f => unwrapMarks(f, 'mark.tts'));
    const sub = $('ttsText');
    if (sub) sub.textContent = '';
  }

  /* ---------------- 其他 ---------------- */
  /** 唸的時候背景音樂調小 */
  duck(on) { window.dispatchEvent(new CustomEvent('err-duck', { detail: !!on })); }
  /** 聽書時螢幕不要自己關掉 */
  async wake(on) {
    try {
      if (on && !this.lock && navigator.wakeLock) this.lock = await navigator.wakeLock.request('screen');
      else if (!on && this.lock) { this.lock.release(); this.lock = null; }
    } catch { this.lock = null; }
  }

  onKey(e) {
    if (!this.on) return false;
    if (e.key === ' ') { this.playing ? this.pause() : this.resume(); return true; }
    if (e.key === 'Escape') { this.stop(); return true; }
    if (e.key === '[' ) { this.skip(-1); return true; }
    if (e.key === ']') { this.skip(1); return true; }
    return false;
  }
}
