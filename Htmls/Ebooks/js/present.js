// 上課投影模式（📽、F5）：全螢幕、工具列收起、書放到最大、亮度不調暗
// - 下方浮動小工具列（滑鼠不動 2.5 秒就藏起來，游標也藏）：翻頁、雷射筆、簡報筆、筆、螢光筆、橡皮擦、復原、聚光燈、黑畫面、結束
// - 簡報筆（翻頁器）相容：PageDown／PageUp／方向鍵翻頁、F5／Shift+F5 開關、B 或 . 黑畫面、W 或 , 白畫面（再按任何鍵回來）
// - 🔦 聚光燈（S）：畫面變暗，只留滑鼠旁邊一圈；滾輪調大小
// - 📋 白板（D，board.js）：黑畫面／白畫面上點「在上面寫字」也會打開；⏱ 倒數計時（C，timer.js）
const $ = id => document.getElementById(id);
const IDLE_MS = 2500;

export class Presenter {
  constructor(reader) {
    this.r = reader;
    this.on = false;
    this.spot = false;
    this.spotR = +(localStorage.getItem('err.spotR') || 160);
    this.bind();
  }

  bind() {
    $('presentBtn').onclick = () => this.toggle();
    const bar = $('presBar');
    bar.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      const a = this.r.anno;
      if (b.dataset.tool) a.setTool(a.tool === b.dataset.tool && b.dataset.tool !== 'browse' ? 'browse' : b.dataset.tool);
      else if (b.dataset.p === 'prev') this.r.left();
      else if (b.dataset.p === 'next') this.r.right();
      else if (b.dataset.p === 'undo') a.undo();
      else if (b.dataset.p === 'spot') this.setSpot(!this.spot);
      else if (b.dataset.p === 'black') this.curtain('black');
      else if (b.dataset.p === 'board') this.openBoard();
      else if (b.dataset.p === 'timer') this.r.timer.openSetup(b);
      else if (b.dataset.p === 'exit') this.exit();
      this.sync();
    });
    // 滑鼠一動就把工具列、游標叫回來
    const wake = e => {
      if (!this.on) return;
      if (this.spot && e && e.clientX != null) this.moveSpot(e.clientX, e.clientY);
      this.showUi();
    };
    window.addEventListener('mousemove', wake, { passive: true });
    window.addEventListener('pointerdown', wake, { passive: true });
    // 聚光燈：滾輪調大小（不要翻頁）
    window.addEventListener('wheel', e => {
      if (!this.on || !this.spot || e.ctrlKey) return;
      e.preventDefault(); e.stopPropagation();
      this.spotR = Math.max(60, Math.min(600, this.spotR * (e.deltaY < 0 ? 1.12 : 0.89)));
      localStorage.setItem('err.spotR', Math.round(this.spotR));
      this.moveSpot(this.sx, this.sy);
    }, { capture: true, passive: false });
    // 瀏覽器自己退出全螢幕（按 Esc、F11）＝結束投影
    document.addEventListener('fullscreenchange', () => {
      if (this.on && this.wentFull && !document.fullscreenElement) this.exit(true);
    });
    const cur = $('presCurtain');
    cur.addEventListener('click', () => this.curtain(null));
    // 黑畫面、白畫面：滑鼠一動就出現「在上面寫字」，點了就變成同顏色的白板
    cur.addEventListener('mousemove', () => {
      cur.classList.add('hint');
      clearTimeout(this._hint);
      this._hint = setTimeout(() => cur.classList.remove('hint'), 2500);
    });
    $('curtainBoard').addEventListener('click', e => {
      e.stopPropagation();
      const paper = this.curtainOn === 'white' ? 'white' : 'black';
      this.curtain(null);
      this.openBoard(paper);
    });
  }

  toggle() { this.on ? this.exit() : this.enter(); }

  enter() {
    const r = this.r;
    if (!r.isOpen || this.on) return;
    this.on = true;
    r.closePanels();
    r.anno.closePops && r.anno.closePops();
    $('readerView').classList.add('present');
    $('presBar').classList.remove('hidden');
    this.wentFull = false;
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen().then(() => { this.wentFull = true; }).catch(() => {});
    }
    this.sync();
    this.showUi();
    window.dispatchEvent(new Event('resize'));
    r.toast(innerWidth > 760 ? '📽 投影模式：F5 或 Esc 結束　B 黑畫面　D 白板　C 倒數計時　S 聚光燈' : '📽 投影模式：按 ✕ 結束');
  }

  exit(fromBrowser) {
    if (!this.on) return;
    this.on = false;
    this.setSpot(false);
    this.curtain(null);
    this.r.board.close();
    this.r.timer.stop();
    clearTimeout(this._idle);
    const v = $('readerView');
    v.classList.remove('present', 'pres-idle');
    $('presBar').classList.add('hidden');
    if (this.r.anno.tool !== 'browse') this.r.anno.setTool('browse');
    if (this.r.anno.open) this.r.anno.togglePalette(false);
    if (!fromBrowser && this.wentFull && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.wentFull = false;
    window.dispatchEvent(new Event('resize'));
  }

  /** 換書、回書櫃 */
  reset() { if (this.on) this.exit(); }

  showUi() {
    const v = $('readerView');
    v.classList.remove('pres-idle');
    clearTimeout(this._idle);
    this._idle = setTimeout(() => {
      if (!this.on) return;
      if ($('presBar').matches(':hover')) { this.showUi(); return; }
      v.classList.add('pres-idle');
    }, IDLE_MS);
  }

  /** 工具列上「目前的工具」、頁碼 */
  sync() {
    if (!this.on) return;
    const t = this.r.anno.tool;
    $('presBar').querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
    $('presBar').querySelector('[data-p="spot"]').classList.toggle('on', this.spot);
    this.onFlip(this.r.visiblePages());
  }
  onFlip(vis) {
    if (!this.on || !vis || !vis.length) return;
    const a = vis[0] + 1, b = vis[vis.length - 1] + 1;
    $('presPage').textContent = (a === b ? a : a + '–' + b) + ' / ' + this.r.n;
  }

  /* ---------------- 聚光燈 ---------------- */
  setSpot(on) {
    this.spot = on;
    $('presSpot').classList.toggle('hidden', !on);
    if (on) this.moveSpot(this.sx ?? innerWidth / 2, this.sy ?? innerHeight / 2);
    this.sync();
  }
  moveSpot(x, y) {
    this.sx = x; this.sy = y;
    if (!this.spot) return;
    const R = Math.round(this.spotR);
    $('presSpot').style.background =
      `radial-gradient(circle at ${x}px ${y}px, transparent ${R}px, rgba(0,0,0,.55) ${R + 3}px, rgba(0,0,0,.82) ${R + 60}px)`;
  }

  /* ---------------- 白板 ---------------- */
  openBoard(paper) {
    if (!this.on) return;
    this.setSpot(false);
    if (this.r.anno.tool !== 'browse') this.r.anno.setTool('browse');
    this.r.board.open(paper);
  }

  /* ---------------- 黑畫面／白畫面 ---------------- */
  curtain(kind) {
    const c = $('presCurtain');
    this.curtainOn = kind;
    c.classList.toggle('hidden', !kind);
    c.classList.remove('hint');
    c.classList.toggle('white', kind === 'white');
  }

  onKey(e) {
    const k = e.key;
    if (k === 'F5') {
      if (e.ctrlKey || e.metaKey) return false;   // Ctrl+F5＝重新整理
      e.shiftKey && !this.on ? this.enter() : this.toggle();
      return true;
    }
    if (!this.on) return false;
    if (this.curtainOn) { this.curtain(null); return true; }   // 黑畫面時按什麼鍵都是回來
    if (this.r.timer.onKey(e)) return true;
    const mod = e.ctrlKey || e.altKey || e.metaKey;
    if (!mod && (k === 'b' || k === 'B' || k === '.')) { this.curtain('black'); return true; }
    if (!mod && (k === 'w' || k === 'W' || k === ',')) { this.curtain('white'); return true; }
    const bd = this.r.board;
    if (bd.on) {   // 白板開著：鍵盤都給白板（翻頁器換白板的頁），不會動到後面的書
      if (bd.onKey(e)) return true;
      return !mod && !/^F\d+$/.test(k) && k !== 'Tab';
    }
    if (mod) return false;
    if (k === 'd' || k === 'D') { this.openBoard(); return true; }
    if (k === 's' || k === 'S') { this.setSpot(!this.spot); return true; }
    if (k === 'Escape') {
      if (this.r.tts.on) return false;            // 先停朗讀
      if (this.spot) { this.setSpot(false); return true; }
      if (this.r.anno.tool !== 'browse') { this.r.anno.setTool('browse'); this.sync(); return true; }
      this.exit();
      return true;
    }
    return false;
  }
}
