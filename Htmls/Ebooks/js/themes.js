// 風格選單：顏色都在 css/themes.css，這裡只負責清單、切換與記住
export const THEMES = [
  { id: 'wood',    name: '溫暖木質書房', bg: 'linear-gradient(#3a2618,#24170f)', plank: '#8a5a33', books: ['#c0392b', '#e6c27a', '#2e86ab'] },
  { id: 'modern',  name: '簡潔現代',     bg: 'linear-gradient(#f9fafb,#e5e7eb)', plank: '#d1d5db', books: ['#2563eb', '#111827', '#9ca3af'] },
  { id: 'night',   name: '深夜書房',     bg: 'linear-gradient(#18203a,#0b0f1d)', plank: '#3a3f5a', books: ['#7d9dff', '#c7d5ff', '#4b5a8f'] },
  { id: 'kawaii',  name: '日式可愛',     bg: 'linear-gradient(#fff7fa,#ffe4ef)', plank: '#ffb7cf', books: ['#ff7fab', '#a8e6cf', '#ffd36e'] },
  { id: 'library', name: '復古圖書館',   bg: 'linear-gradient(#1f3d2e,#0e1f16)', plank: '#62210f', books: ['#d4af37', '#8a3524', '#efe4c8'] },
  { id: 'washi',   name: '和紙書齋',     bg: 'linear-gradient(#f7f1e4,#e6d9bb)', plank: '#c9ad73', books: ['#b5332e', '#3d342a', '#6b8e5a'] },
];

export function currentTheme() {
  const t = localStorage.getItem('err.theme');
  return THEMES.some(x => x.id === t) ? t : 'wood';
}

export function applyTheme(id) {
  if (!THEMES.some(x => x.id === id)) id = 'wood';
  document.documentElement.dataset.theme = id;
  localStorage.setItem('err.theme', id);
}

function closePop() { document.querySelectorAll('.theme-pop').forEach(p => p.remove()); }

export function openThemePicker(anchor) {
  if (document.querySelector('.theme-pop')) { closePop(); return; }
  const pop = document.createElement('div');
  pop.className = 'theme-pop';
  pop.innerHTML = '<h4>🎨 選擇風格</h4><div class="theme-grid"></div>';
  const grid = pop.querySelector('.theme-grid');
  const cur = currentTheme();
  for (const t of THEMES) {
    const b = document.createElement('button');
    b.className = 'theme-card' + (t.id === cur ? ' on' : '');
    b.dataset.theme = t.id;
    const books = t.books.map((c, i) => `<b style="left:${22 + i * 20}%;background:${c};height:${26 - (i % 2) * 5}px"></b>`).join('');
    b.innerHTML = `<span class="sw" style="background:${t.bg}">${books}<i style="background:${t.plank}"></i></span><span>${t.name}</span>`;
    b.onclick = () => {
      applyTheme(t.id);
      grid.querySelectorAll('.theme-card').forEach(x => x.classList.toggle('on', x === b));
    };
    grid.appendChild(b);
  }
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  pop.style.top = Math.min(r.bottom + 6, innerHeight - pop.offsetHeight - 8) + 'px';
  pop.style.left = Math.max(8, Math.min(r.right - pop.offsetWidth, innerWidth - pop.offsetWidth - 8)) + 'px';
}

document.addEventListener('mousedown', e => {
  if (!e.target.closest('.theme-pop') && !e.target.closest('.theme-btn')) closePop();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closePop(); });
