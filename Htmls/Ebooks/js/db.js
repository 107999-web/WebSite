// IndexedDB：books（書的資料、封面、進度）＋ files（原始書檔）＋ notes（註記：每頁圖層、劃重點、索引標籤、白板）
//           ＋ readlog（v5：閱讀紀錄，一天一本書一台電腦一筆；移除書也留著，所以書名一起存）
//           ＋ pagecache（v4：PDF／漫畫畫好的頁面 JPEG，下次翻到直接拿來用；可以隨時清掉，不備份）
//           ＋ handles（v6：🔗 直接讀原本資料夾的書，記住資料夾在哪；瀏覽器專用的東西，不備份）
const DB_NAME = 'ebook-reading-room';
const DB_VER = 6;   // v2 加 notes、v3 加音樂庫（tracks、audio、playlists）、v4 加 pagecache、v5 加 readlog、v6 加 handles
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('books')) d.createObjectStore('books', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' });
        for (const st of ['tracks', 'audio', 'playlists']) if (!d.objectStoreNames.contains(st)) d.createObjectStore(st, { keyPath: 'id' });
        if (!d.objectStoreNames.contains('notes')) d.createObjectStore('notes', { keyPath: 'id' }).createIndex('bookId', 'bookId');
        if (!d.objectStoreNames.contains('readlog')) { const st = d.createObjectStore('readlog', { keyPath: 'id' }); st.createIndex('bookId', 'bookId'); st.createIndex('date', 'date'); }
        if (!d.objectStoreNames.contains('pagecache')) d.createObjectStore('pagecache', { keyPath: 'id' }).createIndex('bookId', 'bookId');
        if (!d.objectStoreNames.contains('handles')) d.createObjectStore('handles', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run(stores, mode, fn) {
  const d = await openDb();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let result;
    const req = fn(t);
    if (req) req.onsuccess = () => { result = req.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('交易中止（可能是儲存空間不足）'));
  });
}

export const db = {
  allBooks: () => run('books', 'readonly', t => t.objectStore('books').getAll()),
  getBook: id => run('books', 'readonly', t => t.objectStore('books').get(id)),
  putBook: book => run('books', 'readwrite', t => t.objectStore('books').put(book)),
  async getFile(id) {
    const rec = await run('files', 'readonly', t => t.objectStore('files').get(id));
    return rec ? rec.blob : null;
  },
  addBookWithFile: (book, blob) => run(['books', 'files'], 'readwrite', t => {
    t.objectStore('files').put({ id: book.id, blob });
    t.objectStore('books').put(book);
  }),
  // 🔗 直接讀資料夾的書：書的資料＋資料夾的位置（FileSystemDirectoryHandle），沒有書檔
  async getHandle(id) {
    const rec = await run('handles', 'readonly', t => t.objectStore('handles').get(id));
    return rec ? rec.handle : null;
  },
  putHandle: (id, handle) => run('handles', 'readwrite', t => t.objectStore('handles').put({ id, handle })),
  /** 新增或改成「直接讀資料夾」：寫書、記資料夾位置、刪掉複製的書檔（如果有） */
  putLinkedBook: (book, handle) => run(['books', 'files', 'handles'], 'readwrite', t => {
    t.objectStore('handles').put({ id: book.id, handle });
    t.objectStore('files').delete(book.id);
    t.objectStore('books').put(book);
  }),
  /** 改成「複製進書櫃」：寫書和書檔，不再記資料夾位置 */
  putCopiedBook: (book, blob) => run(['books', 'files', 'handles'], 'readwrite', t => {
    t.objectStore('files').put({ id: book.id, blob });
    t.objectStore('handles').delete(book.id);
    t.objectStore('books').put(book);
  }),
  deleteBook: id => run(['books', 'files', 'notes', 'pagecache', 'handles'], 'readwrite', t => {
    t.objectStore('books').delete(id);
    t.objectStore('files').delete(id);
    t.objectStore('handles').delete(id);
    for (const st of ['notes', 'pagecache']) {
      const req = t.objectStore(st).index('bookId').openKeyCursor(IDBKeyRange.only(id));
      req.onsuccess = () => { const c = req.result; if (c) { t.objectStore(st).delete(c.primaryKey); c.continue(); } };
    }
  }),

  // 頁面暫存（翻頁加速）：{ id: 書id|頁, bookId, p, w, h, blob }
  getPage: (bookId, p) => run('pagecache', 'readonly', t => t.objectStore('pagecache').get(bookId + '|' + p)),
  putPage: rec => run('pagecache', 'readwrite', t => t.objectStore('pagecache').put(rec)),
  /** 每本書暫存了幾頁、多大：Map(bookId → { n, bytes }) */
  async pageCacheStats() {
    const d = await openDb(), out = new Map();
    await new Promise((ok, bad) => {
      const req = d.transaction('pagecache').objectStore('pagecache').openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) { ok(); return; }
        const v = c.value, o = out.get(v.bookId) || { n: 0, bytes: 0, pages: new Map() };
        o.n++; o.bytes += v.blob ? v.blob.size : 0; o.pages.set(v.p, v.w);
        out.set(v.bookId, o);
        c.continue();
      };
      req.onerror = () => bad(req.error);
    });
    return out;
  },
  clearPageCache: bookId => run('pagecache', 'readwrite', t => {
    const st = t.objectStore('pagecache');
    if (!bookId) return st.clear();
    const req = st.index('bookId').openKeyCursor(IDBKeyRange.only(bookId));
    req.onsuccess = () => { const c = req.result; if (c) { st.delete(c.primaryKey); c.continue(); } };
  }),
  // 閱讀紀錄：{ id: 日期|書id|裝置, date: 'YYYY-MM-DD', bookId, title, dev, ms, pres（投影的毫秒）, pages: [頁…] }
  allLogs: () => run('readlog', 'readonly', t => t.objectStore('readlog').getAll()),
  logsOn: date => run('readlog', 'readonly', t => t.objectStore('readlog').index('date').getAll(date)),
  getLog: id => run('readlog', 'readonly', t => t.objectStore('readlog').get(id)),
  putLog: rec => run('readlog', 'readwrite', t => t.objectStore('readlog').put(rec)),
  notesOf: bookId => run('notes', 'readonly', t => t.objectStore('notes').index('bookId').getAll(bookId)),
  allNotes: () => run('notes', 'readonly', t => t.objectStore('notes').getAll()),
  getNote: id => run('notes', 'readonly', t => t.objectStore('notes').get(id)),
  putNote: rec => run('notes', 'readwrite', t => t.objectStore('notes').put(rec)),
  deleteNote: id => run('notes', 'readwrite', t => t.objectStore('notes').delete(id)),

  // 音樂庫
  allTracks: () => run('tracks', 'readonly', t => t.objectStore('tracks').getAll()),
  putTrack: tr => run('tracks', 'readwrite', t => t.objectStore('tracks').put(tr)),
  addTrackWithAudio: (tr, blob) => run(['tracks', 'audio'], 'readwrite', t => {
    t.objectStore('audio').put({ id: tr.id, blob });
    t.objectStore('tracks').put(tr);
  }),
  async getAudio(id) {
    const rec = await run('audio', 'readonly', t => t.objectStore('audio').get(id));
    return rec ? rec.blob : null;
  },
  deleteTrack: id => run(['tracks', 'audio'], 'readwrite', t => {
    t.objectStore('tracks').delete(id);
    t.objectStore('audio').delete(id);
  }),
  allPlaylists: () => run('playlists', 'readonly', t => t.objectStore('playlists').getAll()),
  putPlaylist: pl => run('playlists', 'readwrite', t => t.objectStore('playlists').put(pl)),
  deletePlaylist: id => run('playlists', 'readwrite', t => t.objectStore('playlists').delete(id)),
  async updateBook(id, patch) {
    const b = await this.getBook(id);
    if (!b) return;
    Object.assign(b, patch);
    await this.putBook(b);
    return b;
  },
};
