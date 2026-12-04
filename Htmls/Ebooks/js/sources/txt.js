// TXT：自動判斷編碼（UTF-8／UTF-16／Big5／GBK）、依「第X章／回／節」切章節
import { FlowBook } from './flow.js';

// 繁簡常用字（判斷 Big5 與 GBK 哪個解得比較像中文）
const COMMON = '的一是不了在人有我他這个們中來上大為和國地到以說時要就出會可也你對生能而子那得於著下自之年過發後作裡用道行所然家種事成方多經麼去法學如都同現當沒動面起看定天分還進好小部其些主樣理心她本前開但因只從想實日軍者意無力它與長把機十民第公此已工使情明性知全三又關點正業外將兩高間由問很最重並物手應戰向頭文體政美相見被利什二等產或新己制身果加西斯月話合回特代內信表化老給世位次度門任常先海通教兒原東聲提立及比員解水名真論處走義各入幾口認條平系氣題活爾更別打女變四神總何電數安少報才結反受目太量再感建務做接必場件計管期市直德資命山金指克許統區保至隊形社便空決治展馬科司五基眼書非則聽白卻界達光放強即像難且權思王象完設式色路記南品住告類求據程北邊死張該交規萬取拉格望覺術領共確傳師觀清今切院讓識候帶導爭運笑飛風步改收根干造言聯持組每濟車親極林服快辦議往元英士證近失轉夫令準布始怎呢存未遠叫台單影具羅字愛擊流備兵連調深商算質團集百需價花黨華城石級整府離況亞請技際約示復病息究線似官火斷精滿支視消越器容照須九增研寫稱企八功嗎包片史委乎查輕易早曾除農找裝廣顯吧阿李標談吃圖念六引歷首醫局突專費號盡另周較注語僅考落青隨選列武紅響雖推勢參希古眾構房半節土投某案黑維革劃敵致陳律足態護七興派孩驗責營星夠章音跟志底站嚴巴例防族供效續施留講型料終答緊黃絕奇察母京段依批群項故按河米圍江織害斗雙境客紀採舉殺攻父蘇密低朝友訴止細願千值仍男錢破網熱助倒育屬坐帝限船臉職速刻樂否剛威毛狀率甚獨球般普怕彈校苦創假久錯承印晚蘭試股拿腦預誰益陽若哪微尼繼送急血驚傷素藥適波夜省初喜衛源食險待述陸習置居勞財環排福納歡雷警獲模充負雲停木游龍樹疑層冷洲衝射略範竟句室異激漢村哈策演簡卡罪判擔州靜退既衣您宗積餘痛檢差富靈協角佔配征修皮擇慢唐訪仁仙尚觀這個们来为国说时会对现当么还进样经开从实发过动种几里于后们长门问间关东车马见无与亚业两个这为们说时发会经实还进现学国过动种当发长';
const COMMON_SET = new Set(COMMON);

function scoreText(s) {
  let hit = 0, bad = 0, n = 0;
  const len = Math.min(s.length, 60000);
  for (let i = 0; i < len; i++) {
    const c = s[i];
    if (c === '�') bad++;
    else if (c >= '一' && c <= '鿿') { n++; if (COMMON_SET.has(c)) hit++; }
  }
  return (hit - bad * 4) / Math.max(1, len);
}

export function decodeText(buf, forced) {
  const u8 = new Uint8Array(buf);
  if (forced && forced !== 'auto') return { text: new TextDecoder(forced).decode(u8), encoding: forced };
  if (u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) return { text: new TextDecoder('utf-8').decode(u8), encoding: 'utf-8' };
  if (u8[0] === 0xFF && u8[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(u8), encoding: 'utf-16le' };
  if (u8[0] === 0xFE && u8[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(u8), encoding: 'utf-16be' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(u8), encoding: 'utf-8' };
  } catch {}
  const sample = u8.subarray(0, 200000);
  let best = null;
  for (const enc of ['big5', 'gbk']) {
    const s = scoreText(new TextDecoder(enc).decode(sample));
    if (!best || s > best.s) best = { enc, s };
  }
  return { text: new TextDecoder(best.enc).decode(u8), encoding: best.enc };
}

const NUM = '0-9０-９零〇一二三四五六七八九十百千萬万两兩廿卅';
const HEAD_RE = new RegExp(
  `^(?:第[${NUM}]+[章回節节卷集部篇幕話话](?:\\s|　|[:：、.．]|$).{0,40}|第[${NUM}]+[章回節节卷集部篇幕話话]|` +
  `(?:序章|序言|序|楔子|引子|前言|尾聲|尾声|後記|后记|番外|終章|终章|附錄|附录)(?:\\s|　|[:：]|$).{0,30}|` +
  `chapter\\s+[0-9ivxlc]+\\b.{0,40}|prologue|epilogue)$`, 'i');

function esc(s) { return s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

function paras(lines) {
  return lines.map(l => l.replace(/^[\s　]+|\s+$/g, ''))
    .filter(l => l.length)
    .map(l => `<p>${esc(l)}</p>`).join('');
}

const PART_CHARS = 14000;

/** 太長的章節切成幾段（同一個目錄項目），避免一章排版太久 */
function splitLong(title, lines, out, withHeading) {
  let buf = [], size = 0, first = true;
  const flush = () => {
    if (!buf.length) return;
    out.push({ title, html: (first && withHeading ? `<h2>${esc(title)}</h2>` : '') + paras(buf) });
    first = false; buf = []; size = 0;
  };
  for (const l of lines) {
    buf.push(l); size += l.length;
    if (size > PART_CHARS) flush();
  }
  flush();
}

export async function openTxt(blob, prefs = {}, name = '') {
  const { text, encoding } = decodeText(await blob.arrayBuffer(), prefs.encoding);
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const heads = [];
  lines.forEach((l, i) => { const t = l.trim(); if (t.length && t.length <= 42 && HEAD_RE.test(t)) heads.push(i); });

  const chapters = [], toc = [];
  if (heads.length >= 2) {
    if (heads[0] > 0 && lines.slice(0, heads[0]).some(l => l.trim())) {
      toc.push({ title: '開頭', ch: chapters.length, level: 0 });
      splitLong('', lines.slice(0, heads[0]), chapters, false);
    }
    heads.forEach((h, k) => {
      const title = lines[h].trim().replace(/[\s　]+/g, ' ');
      toc.push({ title, ch: chapters.length, level: 0 });
      splitLong(title, lines.slice(h + 1, k + 1 < heads.length ? heads[k + 1] : lines.length), chapters, true);
    });
  } else {
    splitLong('', lines, chapters, false);
    if (chapters.length > 1) chapters.forEach((c, i) => toc.push({ title: `第 ${i + 1} 部分`, ch: i, level: 0 }));
  }
  if (!chapters.length) chapters.push({ title: '', html: '<p>（這個檔案沒有文字）</p>' });

  const vertical = !!prefs.vertical;
  const book = new FlowBook({
    chapters, toc, vertical, rtl: prefs.rtl != null ? prefs.rtl : vertical,
    title: name.replace(/\.[^.]+$/, ''), author: '',
  });
  book.encoding = encoding;
  book.defaultVertical = false;
  book.defaultRtl = false;
  book.isTxt = true;
  return book;
}
