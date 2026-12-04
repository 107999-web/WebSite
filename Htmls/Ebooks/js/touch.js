// P5 觸控：兩指縮放、手指滑動翻頁（平板、觸控螢幕）
// - 手指動的時候先用 CSS 放大縮小預覽（順、不卡），放開才真的換縮放倍率（重畫成清楚的頁面）
// - 縮放中不讓翻頁元件、拖曳畫面、畫筆收到手指（否則會順便翻頁或畫一筆）
const MIN = 0.5, MAX = 4;

export function bindPinch(reader) {
  const st = reader.stage;
  let pz = null;          // 縮放中
  let swallow = false;    // 縮放結束，還有手指沒離開：這些手指的事件也不要給翻頁元件
  const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

  st.addEventListener('touchstart', e => {
    if (!reader.isOpen) return;
    if (swallow || pz) { e.stopPropagation(); return; }
    if (e.touches.length < 2) return;
    e.stopPropagation();
    reader.anno && reader.anno.cancelAct();
    reader.cancelPan && reader.cancelPan();
    const [a, b] = e.touches;
    const cx = (a.clientX + b.clientX) / 2, cy = (a.clientY + b.clientY) / 2;
    const hr = reader.holder.getBoundingClientRect();
    reader.holder.style.transformOrigin = `${cx - hr.left}px ${cy - hr.top}px`;
    pz = { d0: Math.max(10, dist(a, b)), z0: reader.zoom, s: 1 };
  }, { capture: true, passive: true });

  st.addEventListener('touchmove', e => {
    if (!pz && !swallow) return;
    e.stopPropagation();
    e.preventDefault();
    if (!pz || e.touches.length < 2) return;
    const s = dist(e.touches[0], e.touches[1]) / pz.d0;
    pz.s = Math.max(MIN / pz.z0, Math.min(MAX / pz.z0, s));
    reader.holder.style.transform = `scale(${pz.s})`;
  }, { capture: true, passive: false });

  const end = e => {
    if (!pz && !swallow) return;
    e.stopPropagation();
    if (pz && e.touches.length < 2) {
      const z = pz.z0 * pz.s;
      pz = null;
      reader.holder.style.transform = '';
      reader.holder.style.transformOrigin = '';
      if (Math.abs(z - reader.zoom) > 0.04) reader.setZoom(z);
    }
    swallow = e.touches.length > 0;
  };
  st.addEventListener('touchend', end, true);
  st.addEventListener('touchcancel', end, true);
}

/**
 * 手指滑動翻頁（補翻頁元件的不足）：翻頁元件只認 0.25 秒內完成的快速滑動，
 * 比較慢的滑動（0.3～0.8 秒，很多人是這樣滑）會變成「拖頁角」，拖不夠遠就彈回去、什麼都沒發生。
 * 這裡在手指放開後看一下：翻頁元件沒有翻，就幫忙翻。
 */
export function bindSwipe(reader) {
  const st = reader.stage;
  let sw = null;
  st.addEventListener('touchstart', e => {
    sw = null;
    if (!reader.isOpen || e.touches.length !== 1 || reader.pan) return;
    const a = reader.anno;
    if (a && a.tool !== 'browse' && !a.fingerBrowses()) return;   // 拿著畫筆：手指是在畫
    if (e.target.closest('button, .anno-note, mark.hl, .anno-text')) return;
    const t = e.touches[0];
    sw = { x: t.clientX, y: t.clientY, t: performance.now(), page: reader.page };
  }, { capture: true, passive: true });
  st.addEventListener('touchmove', e => { if (sw && e.touches.length > 1) sw = null; }, { capture: true, passive: true });
  st.addEventListener('touchend', e => {
    if (!sw || e.touches.length) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - sw.x, dy = t.clientY - sw.y, dt = performance.now() - sw.t;
    const start = sw;
    sw = null;
    if (Math.abs(dx) < 50 || Math.abs(dy) > Math.abs(dx) * 0.7 || dt > 900) return;
    // 等翻頁元件做完它的事（快速滑動它自己會翻；拖頁角放開會有彈回的動畫）
    setTimeout(() => {
      if (!reader.isOpen || reader.page !== start.page) return;
      const f = reader.flip;
      if (f && f.getState && f.getState() === 'flipping') {
        // 正在彈回或正在翻：等它停下來再決定
        const wait = () => {
          if (!reader.isOpen) return;
          if (f.getState() === 'flipping' || f.getState() === 'fold_corner' || f.getState() === 'user_fold') { setTimeout(wait, 80); return; }
          if (reader.page === start.page) (dx < 0 ? reader.right() : reader.left());
        };
        setTimeout(wait, 80);
        return;
      }
      dx < 0 ? reader.right() : reader.left();
    }, 80);
  }, { capture: true, passive: true });
  st.addEventListener('touchcancel', () => { sw = null; }, true);
}
