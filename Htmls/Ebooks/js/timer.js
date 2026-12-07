// 倒數計時（投影模式裡用，例如「下課 10 分鐘」）
// - ⏱ 或 C：選時間（1～15 分鐘或自己打）、選標題 → 開始
// - 右上角小時鐘；點數字放大成全螢幕，再點一下縮回去
// - 最後 1 分鐘變橘色、最後 10 秒變紅色；時間到響鈴＋閃，之後顯示「已超過 m:ss」，按 ✕ 收起來
// - 用「結束時間」算，電腦忙或分頁在背景也不會慢掉；結束投影就停掉
const $ = id => document.getElementById(id);
const PRESETS = [1, 2, 3, 5, 10, 15];
const LABELS = ['下課倒數', '小組討論', '安靜閱讀', '練習時間', '收拾整理'];
const fmt = ms => {
  const s = Math.max(0, Math.ceil(ms / 1000)), m = Math.floor(s / 60);
  return (m < 10 ? '0' : '') + m + ':' + String(s % 60).padStart(2, '0');
};

let actx = null;
/** 時間到：叮～叮～叮（Web Audio 合成，不用音效檔） */
export function chime() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    actx = actx || new AC();
    if (actx.state === 'suspended') actx.resume();
    const t0 = actx.currentTime + 0.02;
    [0, 0.55, 1.1].forEach((d, k) => {
      for (const [f, v] of [[k === 2 ? 1046.5 : 880, 0.32], [k === 2 ? 2093 : 1760, 0.08]]) {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t0 + d);
        g.gain.exponentialRampToValueAtTime(v, t0 + d + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 1.2);
        o.connect(g).connect(actx.destination);
        o.start(t0 + d); o.stop(t0 + d + 1.25);
      }
    });
    window.__chimes = (window.__chimes || 0) + 1;   // 測試用
  } catch (err) { console.warn('鈴聲', err); }
}

export class Timer {
  constructor(reader) {
    this.r = reader;
    this.running = false;   // 有在倒數（含暫停、時間到）
    this.paused = false;
    this.end = 0;           // 結束的時間（Date.now）
    this.left = 0;          // 暫停時剩下幾毫秒
    this.big = false;
    this.done = false;
    const s = JSON.parse(localStorage.getItem('err.timer') || '{}');
    this.min = s.min || 10;
    this.sec = s.sec || 0;
    this.label = s.label ?? '下課倒數';
    this.sound = s.sound !== false;
    this.bind();
  }

  bind() {
    const box = $('timerBox');
    box.addEventListener('click', e => {
      e.stopPropagation();
      const b = e.target.closest('button');
      if (!b) { this.setBig(!this.big); return; }
      const a = b.dataset.t;
      if (a === 'pause') this.paused ? this.resume() : this.pause();
      else if (a === 'plus') this.add(60000);
      else if (a === 'minus') this.add(-60000);
      else if (a === 'stop') this.stop();
    });
    for (const ev of ['pointerdown', 'wheel', 'touchstart']) box.addEventListener(ev, e => e.stopPropagation(), { passive: true });
    const pop = $('timerPop');
    pop.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.min) { this.min = +b.dataset.min; this.sec = 0; this.fillSetup(); }
      else if (b.dataset.lbl != null) { $('tmLabelIn').value = b.dataset.lbl; }
      else if (b.dataset.go) this.startFromSetup();
      else if (b.dataset.close) this.closeSetup();
    });
    pop.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); this.startFromSetup(); }
      if (e.key === 'Escape') { e.preventDefault(); this.closeSetup(); }
    });
    for (const ev of ['pointerdown', 'wheel', 'touchstart']) pop.addEventListener(ev, e => e.stopPropagation(), { passive: true });
    document.addEventListener('pointerdown', e => {
      if (!e.target.closest('#timerPop, [data-p="timer"], [data-b="timer"]')) this.closeSetup();
    }, true);
  }

  /* ---------------- 設定小視窗 ---------------- */
  get setupOpen() { return !$('timerPop').classList.contains('hidden'); }
  openSetup(anchor) {
    const pop = $('timerPop');
    if (this.setupOpen) { this.closeSetup(); return; }
    pop.innerHTML = `<div class="tp-title">⏱ 倒數計時</div>
      <div class="tp-presets">${PRESETS.map(m => `<button data-min="${m}">${m} 分</button>`).join('')}</div>
      <div class="tp-custom"><input id="tmMin" type="number" min="0" max="180" inputmode="numeric"> 分
        <input id="tmSec" type="number" min="0" max="59" step="5" inputmode="numeric"> 秒</div>
      <label class="tp-lbl">標題 <input id="tmLabelIn" maxlength="20" placeholder="（可以不寫）"></label>
      <div class="tp-chips">${LABELS.map(l => `<button data-lbl="${l}">${l}</button>`).join('')}<button data-lbl="">不要標題</button></div>
      <label class="tp-snd"><input id="tmSound" type="checkbox"> 時間到響鈴</label>
      <div class="tp-go"><button data-close="1">取消</button><button data-go="1" class="primary">${this.running ? '重新開始' : '開始'}</button></div>`;
    this.fillSetup();
    $('tmLabelIn').value = this.label;
    $('tmSound').checked = this.sound;
    pop.classList.remove('hidden');
    const a = anchor ? anchor.getBoundingClientRect() : { left: innerWidth / 2, width: 0, top: innerHeight - 70 };
    const pr = pop.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(innerWidth - pr.width - 8, a.left + a.width / 2 - pr.width / 2)) + 'px';
    pop.style.top = Math.max(8, a.top - pr.height - 10) + 'px';
    setTimeout(() => $('tmMin') && $('tmMin').focus(), 0);
  }
  fillSetup() {
    if (!$('tmMin')) return;
    $('tmMin').value = this.min;
    $('tmSec').value = this.sec;
    $('timerPop').querySelectorAll('[data-min]').forEach(b => b.classList.toggle('on', +b.dataset.min === this.min && !this.sec));
  }
  closeSetup() { $('timerPop').classList.add('hidden'); }
  startFromSetup() {
    const m = Math.max(0, Math.min(180, parseInt($('tmMin').value, 10) || 0));
    const s = Math.max(0, Math.min(59, parseInt($('tmSec').value, 10) || 0));
    if (!m && !s) { this.r.toast('請設定時間'); return; }
    this.min = m; this.sec = s;
    this.label = $('tmLabelIn').value.trim();
    this.sound = $('tmSound').checked;
    localStorage.setItem('err.timer', JSON.stringify({ min: m, sec: s, label: this.label, sound: this.sound }));
    this.closeSetup();
    this.start((m * 60 + s) * 1000);
  }

  /* ---------------- 倒數 ---------------- */
  start(ms) {
    this.running = true; this.paused = false; this.done = false;
    this.total = ms;
    this.end = Date.now() + ms;
    $('timerBox').classList.remove('hidden', 'done', 'warn', 'late');
    $('tmLbl').textContent = this.label;
    clearInterval(this._iv);
    this._iv = setInterval(() => this.tick(), 200);
    this.tick();
    this.syncBtn();
  }
  pause() {
    if (!this.running || this.done || this.paused) return;
    this.paused = true;
    this.left = this.end - Date.now();
    this.tick();
  }
  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.end = Date.now() + this.left;
    this.tick();
  }
  add(ms) {
    if (!this.running) return;
    if (this.done) { this.start(Math.max(ms, 60000)); return; }
    if (this.paused) this.left = Math.max(1000, this.left + ms);
    else this.end = Math.max(Date.now() + 1000, this.end + ms);
    this.tick();
  }
  stop() {
    clearInterval(this._iv);
    this.running = this.paused = this.done = false;
    this.setBig(false);
    $('timerBox').classList.add('hidden');
    this.closeSetup();
    this.syncBtn();
  }
  remaining() { return this.paused ? this.left : this.end - Date.now(); }
  tick() {
    if (!this.running) return;
    const left = this.remaining(), box = $('timerBox');
    if (left <= 0 && !this.done) {
      this.done = true;
      box.classList.remove('warn', 'late');
      box.classList.add('done');
      if (this.sound) chime();
      this.r.present && this.r.present.showUi && this.r.present.showUi();
    }
    if (this.done) {
      $('tmTime').textContent = '時間到';
      const over = -left;
      $('tmLbl').textContent = over >= 1000 ? '已超過 ' + fmt(over).replace(/^0/, '') : (this.label || '');
    } else {
      $('tmTime').textContent = fmt(left);
      box.classList.toggle('warn', left <= 60000 && left > 10000);
      box.classList.toggle('late', left <= 10000);
    }
    box.classList.toggle('paused', this.paused);
    box.querySelector('[data-t="pause"]').textContent = this.paused ? '▶' : '⏸';
    box.querySelector('[data-t="pause"]').title = this.paused ? '繼續' : '暫停';
    const bar = box.querySelector('.tm-prog i');
    if (bar) bar.style.width = (this.done ? 0 : Math.max(0, Math.min(100, left / this.total * 100))) + '%';
  }
  setBig(on) {
    this.big = on;
    $('timerBox').classList.toggle('big', on);
  }
  syncBtn() {
    document.querySelectorAll('[data-p="timer"], [data-b="timer"]').forEach(b => b.classList.toggle('on', this.running));
  }

  /** 投影中：C 開設定；倒數放大時 Esc 縮回去 */
  onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const k = e.key;
    if (k === 'Escape') {
      if (this.setupOpen) { this.closeSetup(); return true; }
      if (this.big) { this.setBig(false); return true; }
      if (this.done) { this.stop(); return true; }
      return false;
    }
    if (k === 'c' || k === 'C') {
      const b = this.r.board && this.r.board.on ? document.querySelector('[data-b="timer"]') : document.querySelector('[data-p="timer"]');
      this.openSetup(b);
      return true;
    }
    return false;
  }
}
