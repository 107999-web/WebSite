// 小型 ZIP 工具（備份用）
// - 寫：不壓縮（書和音樂本來就壓縮過），用 Blob 拼起來，幾 GB 也不會把整個檔讀進記憶體；超過 4 GB 自動用 ZIP64
// - 讀：只讀目錄，內容用 blob.slice 取（不壓縮的直接切，壓縮過的用 DecompressionStream 解）
// 檔名一律 UTF-8（Windows 檔案總管看得到中文）

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

async function crc32(blob, onBytes) {
  let c = 0xFFFFFFFF;
  const STEP = 8 << 20;
  for (let pos = 0; pos < blob.size; pos += STEP) {
    const buf = new Uint8Array(await blob.slice(pos, pos + STEP).arrayBuffer());
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    if (onBytes) onBytes(buf.length);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

const MAX32 = 0xFFFFFFFF;
function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}
function setU64(v, off, n) { v.setUint32(off, n % 0x100000000, true); v.setUint32(off + 4, Math.floor(n / 0x100000000), true); }
function getU64(v, off) { return v.getUint32(off, true) + v.getUint32(off + 4, true) * 0x100000000; }

export class ZipWriter {
  /** force64：測試用，小檔也用 ZIP64 格式寫 */
  constructor({ force64 = false } = {}) { this.force64 = force64; this.parts = []; this.entries = []; this.offset = 0; this.now = dosTime(new Date()); }
  /** data：Blob 或字串 */
  async add(name, data, onBytes) {
    const blob = typeof data === 'string' ? new Blob([data], { type: 'text/plain' }) : data;
    const crc = await crc32(blob, onBytes);
    const nameB = new TextEncoder().encode(name);
    const size = blob.size, offset = this.offset;
    const big = this.force64 || size >= MAX32 || offset >= MAX32;
    const extra = big ? 20 : 0;
    const h = new DataView(new ArrayBuffer(30 + nameB.length + extra));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, big ? 45 : 20, true);
    h.setUint16(6, 0x0800, true);            // UTF-8 檔名
    h.setUint16(8, 0, true);                 // 不壓縮
    h.setUint16(10, this.now.time, true);
    h.setUint16(12, this.now.date, true);
    h.setUint32(14, crc, true);
    h.setUint32(18, big ? MAX32 : size, true);
    h.setUint32(22, big ? MAX32 : size, true);
    h.setUint16(26, nameB.length, true);
    h.setUint16(28, extra, true);
    new Uint8Array(h.buffer).set(nameB, 30);
    if (big) { const o = 30 + nameB.length; h.setUint16(o, 1, true); h.setUint16(o + 2, 16, true); setU64(h, o + 4, size); setU64(h, o + 12, size); }
    this.parts.push(h.buffer, blob);
    this.offset += h.byteLength + size;
    this.entries.push({ nameB, crc, size, offset });
  }
  finish(type = 'application/zip') {
    const cdStart = this.offset;
    const cd = [];
    let cdSize = 0;
    for (const e of this.entries) {
      const big = this.force64 || e.size >= MAX32 || e.offset >= MAX32;
      const extra = big ? 28 : 0;
      const h = new DataView(new ArrayBuffer(46 + e.nameB.length + extra));
      h.setUint32(0, 0x02014b50, true);
      h.setUint16(4, 0x033F, true);          // 由 Unix 系統做的（讓檔案總管不亂猜編碼）
      h.setUint16(6, big ? 45 : 20, true);
      h.setUint16(8, 0x0800, true);
      h.setUint16(10, 0, true);
      h.setUint16(12, this.now.time, true);
      h.setUint16(14, this.now.date, true);
      h.setUint32(16, e.crc, true);
      h.setUint32(20, big ? MAX32 : e.size, true);
      h.setUint32(24, big ? MAX32 : e.size, true);
      h.setUint16(28, e.nameB.length, true);
      h.setUint16(30, extra, true);
      h.setUint32(38, 0o100644 << 16 >>> 0, true);
      h.setUint32(42, big ? MAX32 : e.offset, true);
      new Uint8Array(h.buffer).set(e.nameB, 46);
      if (big) { const o = 46 + e.nameB.length; h.setUint16(o, 1, true); h.setUint16(o + 2, 24, true); setU64(h, o + 4, e.size); setU64(h, o + 12, e.size); setU64(h, o + 20, e.offset); }
      cd.push(h.buffer);
      cdSize += h.byteLength;
    }
    const n = this.entries.length;
    const z64 = this.force64 || cdStart + cdSize >= MAX32 || n >= 0xFFFF;
    const tail = [];
    if (z64) {
      const r = new DataView(new ArrayBuffer(56));
      r.setUint32(0, 0x06064b50, true); setU64(r, 4, 44);
      r.setUint16(12, 45, true); r.setUint16(14, 45, true);
      setU64(r, 24, n); setU64(r, 32, n); setU64(r, 40, cdSize); setU64(r, 48, cdStart);
      const l = new DataView(new ArrayBuffer(20));
      l.setUint32(0, 0x07064b50, true); setU64(l, 8, cdStart + cdSize); l.setUint32(16, 1, true);
      tail.push(r.buffer, l.buffer);
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, z64 ? 0xFFFF : n, true);
    end.setUint16(10, z64 ? 0xFFFF : n, true);
    end.setUint32(12, z64 ? MAX32 : cdSize, true);
    end.setUint32(16, z64 ? MAX32 : cdStart, true);
    tail.push(end.buffer);
    return new Blob([...this.parts, ...cd, ...tail], { type });
  }
}

/** 讀 ZIP：回傳 Map(檔名 → { size, blob() }) */
export async function readZip(file) {
  const tailLen = Math.min(file.size, 65557);
  const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
  let eo = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eo = i; break; }
  if (eo < 0) throw new Error('不是 ZIP 檔，或檔案不完整');
  let n = tail.getUint16(eo + 10, true), cdSize = tail.getUint32(eo + 12, true), cdStart = tail.getUint32(eo + 16, true);
  if (eo >= 20 && tail.getUint32(eo - 20, true) === 0x07064b50) {
    const recOff = getU64(tail, eo - 20 + 8);
    const r = new DataView(await file.slice(recOff, recOff + 56).arrayBuffer());
    if (r.getUint32(0, true) === 0x06064b50) { n = getU64(r, 32); cdSize = getU64(r, 40); cdStart = getU64(r, 48); }
  }
  const cd = new DataView(await file.slice(cdStart, cdStart + cdSize).arrayBuffer());
  const out = new Map();
  const dec = new TextDecoder();
  let p = 0;
  for (let k = 0; k < n && p + 46 <= cd.byteLength; k++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const method = cd.getUint16(p + 10, true);
    let comp = cd.getUint32(p + 20, true), size = cd.getUint32(p + 24, true);
    const nl = cd.getUint16(p + 28, true), xl = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true);
    let off = cd.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nl));
    let x = p + 46 + nl;
    const xEnd = x + xl;
    while (x + 4 <= xEnd) {   // ZIP64 額外欄位
      const id = cd.getUint16(x, true), len = cd.getUint16(x + 2, true);
      if (id === 1) {
        let q = x + 4;
        if (size === MAX32) { size = getU64(cd, q); q += 8; }
        if (comp === MAX32) { comp = getU64(cd, q); q += 8; }
        if (off === MAX32) { off = getU64(cd, q); }
      }
      x += 4 + len;
    }
    p = xEnd + cl;
    if (name.endsWith('/')) continue;
    out.set(name, {
      size,
      async blob(type = '') {
        const lh = new DataView(await file.slice(off, off + 30).arrayBuffer());
        const start = off + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
        const raw = file.slice(start, start + comp);
        if (method === 0) return raw.slice(0, raw.size, type);
        if (method === 8 && 'DecompressionStream' in window) {
          const s = raw.stream().pipeThrough(new DecompressionStream('deflate-raw'));
          return new Blob([await new Response(s).arrayBuffer()], { type });
        }
        throw new Error(`「${name}」的壓縮方式不支援`);
      },
      async text() { return (await this.blob()).text(); },
    });
  }
  return out;
}
