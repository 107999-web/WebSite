// 📊 閱讀紀錄面板（v0.12）：今天／本週／本月、連續天數、今年讀完幾本、一年閱讀日曆、這個月最常讀、每本書的歷程、讀完的書
import { db } from './db.js';
import { dayKey, goalMin, fmtMin, pad } from './readlog.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const WEEK = '日一二三四五六';
const parse = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const md = k => { const d = parse(k); return `${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）`; };
const ymd = t => { const d = new Date(t); return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const MIN_DAY = 60000;   // 一天讀超過 1 分鐘才算「有讀」（連續天數）

/** 把所有紀錄整理成每天、每本書 */
export function summarize(logs, books, today = new Date()) {
  const byDay = new Map(), byBook = new Map();
  const bk = new Map(books.map(b => [b.id, b]));
  for (const l of logs) {
    const d = byDay.get(l.date) || { ms: 0, pres: 0, pages: 0, books: new Map() };
    d.ms += l.ms || 0; d.pres += l.pres || 0; d.pages += (l.pages || []).length;
    const db1 = d.books.get(l.bookId) || { ms: 0, pages: 0, title: l.title };
    db1.ms += l.ms || 0; db1.pages += (l.pages || []).length;
    d.books.set(l.bookId, db1);
    byDay.set(l.date, d);
    const b = byBook.get(l.bookId) || { id: l.bookId, title: l.title, ms: 0, pres: 0, days: new Map(), pages: new Set(), first: l.date, last: l.date };
    b.ms += l.ms || 0; b.pres += l.pres || 0;
    const dd = b.days.get(l.date) || { ms: 0, pages: 0 };
    dd.ms += l.ms || 0; dd.pages += (l.pages || []).length;
    b.days.set(l.date, dd);
    for (const p of l.pages || []) b.pages.add(p);
    if (l.date < b.first) b.first = l.date;
    if (l.date > b.last) { b.last = l.date; b.title = l.title; }
    byBook.set(l.bookId, b);
  }
  for (const b of books) {   // 還沒有紀錄的書（v0.12 以前讀的）也列出來
    if (!byBook.has(b.id) && (b.lastOpened || b.finishedAt)) byBook.set(b.id, { id: b.id, title: b.title, ms: 0, pres: 0, days: new Map(), pages: new Set(), first: null, last: null });
  }
  for (const b of byBook.values()) { b.book = bk.get(b.id) || null; if (b.book) b.title = b.book.title; }

  const tk = dayKey(today);
  const sumRange = (from, to) => { let ms = 0; for (const [k, d] of byDay) if (k >= from && k <= to) ms += d.ms; return ms; };
  const mon = addDays(today, -((today.getDay() + 6) % 7));   // 這週一
  const week = sumRange(dayKey(mon), tk);
  const month = sumRange(`${today.getFullYear()}-${pad(today.getMonth() + 1)}-01`, tk);
  // 連續天數：今天還沒讀的話從昨天往回算
  const has = k => (byDay.get(k) || { ms: 0 }).ms >= MIN_DAY;
  let streak = 0, d = new Date(today);
  if (!has(tk)) d = addDays(d, -1);
  while (has(dayKey(d))) { streak++; d = addDays(d, -1); }
  let best = 0, run = 0, prev = null;
  for (const k of [...byDay.keys()].filter(has).sort()) {
    run = prev && dayKey(addDays(parse(prev), 1)) === k ? run + 1 : 1;
    best = Math.max(best, run); prev = k;
  }
  const year = today.getFullYear();
  const finished = books.filter(b => b.finishedAt).sort((a, b) => b.finishedAt - a.finishedAt);
  const finishedYear = finished.filter(b => new Date(b.finishedAt).getFullYear() === year).length;
  return { byDay, byBook, today: byDay.get(tk) || { ms: 0, pres: 0, pages: 0, books: new Map() }, week, month, streak, best: Math.max(best, streak), finished, finishedYear, tk };
}

function level(ms, goal) {
  if (ms < MIN_DAY) return ms > 0 ? 1 : 0;
  const m = ms / 60000;
  if (goal) return m >= goal ? 4 : m >= goal / 2 ? 3 : 2;
  return m >= 60 ? 4 : m >= 30 ? 3 : 2;
}

/** 一年閱讀日曆：53 週 × 7 天（今天在最右邊那一欄） */
function heatmap(S, goal, today) {
  const end = addDays(today, 6 - today.getDay());   // 這週六
  const start = addDays(end, -53 * 7 + 1);
  let cells = '', months = '', lastM = -1;
  for (let w = 0; w < 53; w++) {
    const first = addDays(start, w * 7);
    if (first.getMonth() !== lastM) { months += `<span style="grid-column:${w + 1}">${first.getMonth() + 1}月</span>`; lastM = first.getMonth(); }
    for (let i = 0; i < 7; i++) {
      const dt = addDays(start, w * 7 + i), k = dayKey(dt);
      if (dt > today) { cells += '<i class="hm-future"></i>'; continue; }
      const d = S.byDay.get(k), ms = d ? d.ms : 0;
      const lv = level(ms, goal);
      const tip = `${md(k)}${ms ? `：${fmtMin(ms)}、${d.pages} 頁` : '：沒有讀'}`;
      cells += `<i class="hm-l${lv}${k === S.tk ? ' hm-today' : ''}${goal && ms >= goal * 60000 ? ' hm-goal' : ''}" data-day="${k}" title="${tip}"></i>`;
    }
  }
  return `<div class="hm"><div class="hm-months">${months}</div>
    <div class="hm-days"><span></span><span>一</span><span></span><span>三</span><span></span><span>五</span><span></span></div>
    <div class="hm-grid">${cells}</div></div>
    <div class="hm-legend">少 <i class="hm-l0"></i><i class="hm-l1"></i><i class="hm-l2"></i><i class="hm-l3"></i><i class="hm-l4"></i> 多${goal ? `　<i class="hm-l4 hm-goal"></i> 達成每日 ${goal} 分鐘目標` : ''}　（點一下看那天讀了什麼）</div>`;
}

function dayDetail(S, k) {
  const d = S.byDay.get(k);
  if (!d || !d.ms) return `<b>${md(k)}</b>：沒有讀`;
  const list = [...d.books.values()].sort((a, b) => b.ms - a.ms)
    .map(b => `<li>《${esc(b.title)}》${fmtMin(b.ms)}・${b.pages} 頁</li>`).join('');
  return `<b>${md(k)}</b>：讀了 ${fmtMin(d.ms)}、${d.pages} 頁${d.pres >= MIN_DAY ? `（其中上課投影 ${fmtMin(d.pres)}）` : ''}<ul>${list}</ul>`;
}

export async function openStatsPanel({ dialog, onChange }) {
  const p = dialog({ title: '📊 閱讀紀錄', html: '<p>正在整理…</p>', okText: '關閉', init: body => body.closest('dialog').classList.add('wide') });
  const body = document.getElementById('dlgBody');
  body.classList.add('stats-panel');
  let S, open = null;
  const draw = async () => {
    const [logs, books] = await Promise.all([db.allLogs().catch(() => []), db.allBooks()]);
    const today = new Date(), goal = goalMin();
    S = summarize(logs, books, today);
    const tMin = S.today.ms / 60000, pct = goal ? Math.min(100, tMin / goal * 100) : 0;
    const monthKey = S.tk.slice(0, 7);
    const top = [...S.byBook.values()].map(b => {
      let ms = 0; for (const [k, d] of b.days) if (k.startsWith(monthKey)) ms += d.ms;
      return { b, ms };
    }).filter(x => x.ms >= MIN_DAY).sort((x, y) => y.ms - x.ms).slice(0, 5);
    const maxTop = top.length ? top[0].ms : 1;
    const rows = [...S.byBook.values()].sort((a, b) => ((b.book && b.book.lastOpened) || parse(b.last || '2000-01-01').getTime()) - ((a.book && a.book.lastOpened) || parse(a.last || '2000-01-01').getTime()));
    const GOALS = [0, 10, 15, 20, 30, 45, 60, 90];
    body.innerHTML = `
      <div class="sx-cards">
        <div class="sx-card sx-today"><small>今天</small><b>${fmtMin(S.today.ms)}</b>
          ${goal ? `<i class="sx-goalbar"><b style="width:${pct.toFixed(0)}%"></b></i><small>${tMin >= goal ? '🎯 達成目標！' : `目標 ${goal} 分鐘，還差 ${Math.ceil(goal - tMin)} 分`}</small>` : `<small>${S.today.pages} 頁</small>`}</div>
        <div class="sx-card"><small>本週</small><b>${fmtMin(S.week)}</b></div>
        <div class="sx-card"><small>本月</small><b>${fmtMin(S.month)}</b></div>
        <div class="sx-card"><small>🔥 連續閱讀</small><b>${S.streak} 天</b><small>最長 ${S.best} 天</small></div>
        <div class="sx-card"><small>✅ 今年讀完</small><b>${S.finishedYear} 本</b></div>
      </div>
      <p class="sx-goal">每日目標：<select id="sxGoal">${GOALS.map(g => `<option value="${g}"${g === goal ? ' selected' : ''}>${g ? g + ' 分鐘' : '不設目標'}</option>`).join('')}</select>
        <small>（2 分鐘沒翻頁、沒動滑鼠就暫停計時；上課投影 10 分鐘；朗讀中一直算）</small></p>
      <h4>一年閱讀日曆</h4>
      ${heatmap(S, goal, today)}
      <div class="sx-day" id="sxDay">${dayDetail(S, S.tk)}</div>
      ${top.length ? `<h4>這個月最常讀</h4><div class="sx-top">${top.map(({ b, ms }) => `<div><span>${esc(b.title)}</span><i><b style="width:${(ms / maxTop * 100).toFixed(0)}%"></b></i><em>${fmtMin(ms)}</em></div>`).join('')}</div>` : ''}
      <h4>每本書的歷程（點一下看每天讀多少）</h4>
      <div class="sx-books">${rows.map(b => {
        const bk = b.book, pr = bk ? Math.round((bk.progress || 0) * 100) : null;
        return `<div class="sx-book${open === b.id ? ' open' : ''}" data-id="${esc(b.id)}">
          <div class="sx-bh"><b>${esc(b.title)}${bk ? '' : ' <small>（已從書櫃移除）</small>'}</b>
            <span>${b.ms ? fmtMin(b.ms) : '—'}・讀過 ${b.days.size} 天${pr != null ? `・讀到 ${pr}%` : ''}${bk && bk.finishedAt ? `・✅ ${ymd(bk.finishedAt)} 讀完` : ''}</span></div>
          <div class="sx-bd">${bk && bk.firstOpened ? `第一次打開：${ymd(bk.firstOpened)}　` : ''}${b.pages.size ? `看過 ${b.pages.size} 頁　` : ''}${b.pres >= MIN_DAY ? `上課投影 ${fmtMin(b.pres)}` : ''}
            <ul>${[...b.days.entries()].sort((x, y) => y[0] < x[0] ? -1 : 1).slice(0, 60).map(([k, d]) => `<li>${md(k)}　${fmtMin(d.ms)}・${d.pages} 頁</li>`).join('') || '<li>還沒有每天的紀錄（v0.12 起才開始記）</li>'}</ul></div>
        </div>`;
      }).join('') || '<p>還沒有閱讀紀錄。打開一本書開始讀吧！</p>'}</div>
      ${S.finished.length ? `<h4>讀完的書（${S.finished.length} 本）</h4><ul class="sx-fin">${S.finished.map(b => `<li>✅ ${ymd(b.finishedAt)}　《${esc(b.title)}》</li>`).join('')}</ul>` : ''}`;
    const hm = body.querySelector('.hm');
    if (hm) hm.scrollLeft = hm.scrollWidth;   // 手機上日曆比畫面寬：先看到最近的日子
    body.querySelector('#sxGoal').onchange = e => {
      localStorage.setItem('err.goal', e.target.value);
      localStorage.removeItem('err.goalHit');
      draw();
    };
  };
  body.onclick = e => {
    const cell = e.target.closest('.hm-grid i[data-day]');
    if (cell) {
      body.querySelectorAll('.hm-sel').forEach(x => x.classList.remove('hm-sel'));
      cell.classList.add('hm-sel');
      body.querySelector('#sxDay').innerHTML = dayDetail(S, cell.dataset.day);
      return;
    }
    const bh = e.target.closest('.sx-bh');
    if (bh) { const row = bh.parentElement; row.classList.toggle('open'); open = row.classList.contains('open') ? row.dataset.id : null; }
  };
  await draw();
  await p;
  body.classList.remove('stats-panel');
  body.onclick = null;
  body.closest('dialog').classList.remove('wide');
  onChange && onChange();
}
