// 翻頁音效：用 Web Audio 即時合成紙張摩擦聲＋落頁聲（不需音效檔）
let ctx = null;
let noise = null;

export const soundSettings = {
  enabled: true,
  volume: 0.6,
  style: 'paper',
};

const STYLES = {
  // dur 秒、f0→f1 帶通濾波掃頻、q 共振、thump 落頁聲大小、gain 整體大小
  paper: { dur: 0.42, f0: 3400, f1: 1200, q: 0.9, thump: 0.35, gain: 0.9 },
  thick: { dur: 0.55, f0: 1900, f1: 520, q: 0.7, thump: 0.8, gain: 1.0 },
  thin:  { dur: 0.30, f0: 5600, f1: 2400, q: 1.3, thump: 0.08, gain: 0.7 },
};

function ensureCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    // 白噪音＋一點棕噪音，聽起來比較像紙
    const len = ctx.sampleRate * 1.5;
    noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noise.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      brown = (brown + 0.02 * w) / 1.02;
      d[i] = w * 0.55 + brown * 3.2;
    }
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/** 播放一次翻頁聲。speed > 1 翻得比較快（聲音較短） */
export function playFlip(speed = 1) {
  if (!soundSettings.enabled || soundSettings.volume <= 0) return;
  const c = ensureCtx();
  if (!c) return;
  const st = STYLES[soundSettings.style] || STYLES.paper;
  const t = c.currentTime + 0.005;
  const dur = (st.dur * (0.85 + Math.random() * 0.3)) / Math.max(0.5, speed);
  const v = soundSettings.volume * st.gain;

  // 1) 紙張摩擦：帶通濾波的噪音，頻率由高往低掃
  const src = c.createBufferSource();
  src.buffer = noise;
  src.playbackRate.value = 0.9 + Math.random() * 0.2;
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = st.q;
  bp.frequency.setValueAtTime(st.f0, t);
  bp.frequency.exponentialRampToValueAtTime(st.f1, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(v * 0.45, t + 0.03);
  g.gain.linearRampToValueAtTime(v * 0.22, t + dur * 0.35);
  g.gain.linearRampToValueAtTime(v * 0.7, t + dur * 0.62);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(bp).connect(g).connect(c.destination);
  src.start(t, Math.random() * 0.8);
  src.stop(t + dur + 0.05);

  // 2) 落頁：低頻的「啪」
  if (st.thump > 0) {
    const s2 = c.createBufferSource();
    s2.buffer = noise;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 420;
    const g2 = c.createGain();
    const t2 = t + dur * 0.8;
    g2.gain.setValueAtTime(0.0001, t2);
    g2.gain.exponentialRampToValueAtTime(v * st.thump * 1.6, t2 + 0.012);
    g2.gain.exponentialRampToValueAtTime(0.0001, t2 + 0.13);
    s2.connect(lp).connect(g2).connect(c.destination);
    s2.start(t2, Math.random() * 0.8);
    s2.stop(t2 + 0.16);
  }
}
