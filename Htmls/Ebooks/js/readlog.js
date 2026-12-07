// 閱讀紀錄（v0.12）：打開書的時候每秒記一次「真的在看」的時間、看過哪幾頁
// - 2 分鐘沒翻頁、沒動滑鼠、沒按鍵就暫停計時（上課投影放寬到 10 分鐘；朗讀中一直算）；切到別的視窗也不算
// - 一天一本書一台電腦一筆（db readlog），30 秒存一次，關書、切走時馬上存
// - 一頁要停 3 秒以上才算「讀過這頁」（快速翻過去的不算）
// - 每日目標（分鐘）：今天加起來到了就跳一次「🎯 達成」
// - 翻到最後一頁：上方問「讀完了嗎？」→ 記下讀完日期（書的選單也能標成讀完／取消）
import { db } from './db.js';

const $ = id => document.getElementById(id);
const IDLE = 2 * 60e3, IDLE_PRESENT = 10 * 60e3, DWELL = 3000, SAVE_EVERY = 30e3;

export const pad = n => String(n).padStart(2, '0');
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function deviceId() {
  let v = localStorage.getItem('err.dev');
  if (!v) { v = Math.random().toString(36).slice(2, 10); localStorage.setItem('err.dev', v); }
  return v;
}
export const goalMin = () => { const v = localStorage.getItem('err.goal'); return v == null ? 20 : +v || 0; };
export function fmtMin(ms) {
  const m = Math.round(ms / 60000);
  if (m < 60) return m + ' 分鐘';
  return Math.floor(m / 60) + ' 小時' + (m % 60 ? ' ' + (m % 60) + ' 分' : '');
}

export class ReadLog {
  constructor(reader, toast) {
    this.r = reader;
    this.toast = toast;
    this.rec = null;
    this.lastAct = 0;
    this.seen = null;   // { key: 看得到的頁, since }
    this.now = () => Date.now();   // 測試可以換掉
    const act = () => { this.lastAct = this.now(); };
    for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, act, { passive: true, capture: true });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.save(); });
    addEventListener('pagehide', () => this.save());
    $('finYes').onclick = () => this.markFinished(true);
    $('finNo').onclick = () => { $('finBar').classList.add('hidden'); this.finAsked = true; };
  }

  async start(book) {
    await this.stop();
    this.book = book;
    this.lastAct = this.now();
    this.seen = null;
    this.finAsked = !!book.finishedAt;
    this.last = this.now();
    await this.loadDay();
    if (!book.firstOpened) { book.firstOpened = Date.now(); db.updateBook(book.id, { firstOpened: book.firstOpened }).catch(() => {}); }
    this.timer = setInterval(() => this.tick(), 1000);
  }

  async loadDay() {
    const day = dayKey(new Date(this.now())), dev = deviceId(), b = this.book;
    const id = `${day}|${b.id}|${dev}`;
    const old = await db.getLog(id).catch(() => null);
    this.rec = old || { id, date: day, bookId: b.id, title: b.title, dev, ms: 0, pres: 0, pages: [] };
    this.rec.title = b.title;
    this.pageSet = new Set(this.rec.pages);
    const all = await db.logsOn(day).catch(() => []);
    this.todayOther = all.filter(x => x.id !== id).reduce((a, x) => a + (x.ms || 0), 0);
    this.goalDone = localStorage.getItem('err.goalHit') === day;
    this.dirty = false;
    this.lastSave = this.now();
  }

  /** 今天全部的閱讀時間（毫秒） */
  get today() { return (this.todayOther || 0) + (this.rec ? this.rec.ms : 0); }

  async tick() {
    const r = this.r, now = this.now();
    if (!this.rec || !r.src || !this.book) return;
    const dt = Math.min(2000, Math.max(0, now - this.last));
    this.last = now;
    if (dayKey(new Date(now)) !== this.rec.date) { await this.save(); await this.loadDay(); }
    const pres = r.present && r.present.on;
    const busy = r.tts && r.tts.on;   // 朗讀中＝在讀
    const idle = now - this.lastAct > (pres ? IDLE_PRESENT : IDLE);
    if (document.hidden || (idle && !busy)) return;
    this.rec.ms += dt;
    if (pres) this.rec.pres = (this.rec.pres || 0) + dt;
    this.dirty = true;
    // 看得到的頁：停 3 秒以上才算讀過
    const vis = r.visiblePages ? r.visiblePages() : [];
    const key = vis.join(',');
    if (!this.seen || this.seen.key !== key) this.seen = { key, vis, since: now };
    else if (now - this.seen.since >= DWELL) for (const p of vis) if (!this.pageSet.has(p)) { this.pageSet.add(p); this.rec.pages.push(p); }
    // 最後一頁
    if (!this.finAsked && !pres && r.n > 1 && vis.includes(r.n - 1) && now - this.seen.since >= DWELL) this.askFinished();
    // 每日目標
    const g = goalMin();
    if (g && !this.goalDone && this.today >= g * 60000) {
      this.goalDone = true;
      localStorage.setItem('err.goalHit', this.rec.date);
      this.toast(`🎯 今天讀了 ${g} 分鐘，達成閱讀目標！`, false, 6000);
    }
    if (now - this.lastSave >= SAVE_EVERY) this.save();
  }

  async save() {
    if (!this.rec || !this.dirty) return;
    this.dirty = false;
    this.lastSave = this.now();
    if (this.rec.ms < 1000 && !this.rec.pages.length) return;
    await db.putLog({ ...this.rec, ms: Math.round(this.rec.ms), pres: Math.round(this.rec.pres || 0), pages: [...this.rec.pages] }).catch(err => console.warn('閱讀紀錄沒存好', err));
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = null;
    $('finBar').classList.add('hidden');
    const p = this.save();   // 要存的內容在這一行就拿走了，下面馬上清掉（換下一本書時不會被蓋掉）
    this.rec = null;
    this.book = null;
    await p;
  }

  askFinished() {
    this.finAsked = true;
    $('finMsg').textContent = `📖 讀到最後一頁了！讀完《${this.book.title}》了嗎？`;
    $('finBar').classList.remove('hidden');
  }
  async markFinished(yes) {
    $('finBar').classList.add('hidden');
    if (!this.book) return;
    const finishedAt = yes ? Date.now() : null;
    this.book.finishedAt = finishedAt;
    await db.updateBook(this.book.id, { finishedAt });
    if (yes) this.toast(`🎉 讀完《${this.book.title}》了！記在「📊 閱讀紀錄」裡`, false, 6000);
  }
}
