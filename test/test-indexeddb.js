// 保存層の IndexedDB 化のテスト
// - 旧 localStorage データの自動移行（件数検証つき、旧データは残る）
// - 保存・削除・編集が IndexedDB へ差分で反映されること
// - 再読み込み時は IndexedDB が正（古い localStorage より優先）
// - getHistory() は従来どおり同期で配列を返すこと
// Node には IndexedDB がないため、最小限のフェイクで検証する。
// 実行: node test/test-indexeddb.js
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
  if (!cond) failures++;
}

// ---------- ソース配線 ----------
const statsSrc = fs.readFileSync(path.join(APP, 'stats.js'), 'utf8');
const cubeSrc = fs.readFileSync(path.join(APP, 'cube.js'), 'utf8');
check('objectStore を keyPath id で作る', statsSrc.includes("createObjectStore(IDB_STORE, { keyPath: 'id' })"));
check('whenStorageReady が公開されている', statsSrc.includes('whenStorageReady,'));
check('接続前に読み込み完了を待つ（2経路）',
  (cubeSrc.match(/await window\.App\.stats\.whenStorageReady\(\);/g) || []).length === 2);
// 保存先フォルダ（v2026.11.29.3）
const indexSrc = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
check('DB バージョンは2（設定ストア追加）', statsSrc.includes('indexedDB.open(IDB_NAME, 2)'));
check('設定ストアを作る', statsSrc.includes('createObjectStore(IDB_SETTINGS)'));
check('フォルダ選択を使う', statsSrc.includes('window.showDirectoryPicker({ mode: \'readwrite\' })'));
check('フォルダへ直接書き込む', statsSrc.includes('getFileHandle(filename, { create: true })') && statsSrc.includes('createWritable()'));
check('index.html に保存先フォルダのボタンがある', indexSrc.includes('id="btn-backup-folder"'));

// ---------- DOM / localStorage スタブ ----------
const elements = {};
function makeEl() {
  const el = {
    style: {}, textContent: '', innerHTML: '', value: '', disabled: false, dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, appendChild() {},
    querySelector() { return makeEl(); },
    getContext() { return {}; }
  };
  return el;
}
global.window = global;
global.document = {
  getElementById: (id) => (elements[id] = elements[id] || makeEl()),
  querySelectorAll: () => [],
  createElement: () => makeEl(),
  createTextNode: (t) => ({ textContent: t })
};
let store = {};
global.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; }
};
global.Chart = class { constructor() {} destroy() {} };

// ---------- IndexedDB フェイク ----------
function createFakeIndexedDB() {
  const data = new Map();
  const settingsData = new Map();
  function request(exec) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => {
      try { req.result = exec(); if (req.onsuccess) req.onsuccess(); }
      catch (e) { req.error = e; if (req.onerror) req.onerror(); }
    });
    return req;
  }
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => {},
    transaction: (name) => {
      const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
      tx.objectStore = () => (name === 'settings' ? {
        put: (value, key) => request(() => { settingsData.set(key, value); }),
        get: (key) => request(() => settingsData.get(key)),
        delete: (key) => request(() => { settingsData.delete(key); })
      } : {
        put: (rec) => request(() => { data.set(rec.id, JSON.parse(JSON.stringify(rec))); }),
        delete: (id) => request(() => { data.delete(id); }),
        getAll: () => request(() => [...data.values()].sort((a, b) => a.id - b.id).map((r) => JSON.parse(JSON.stringify(r))))
      });
      setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0);
      return tx;
    }
  };
  return {
    data,
    open: () => {
      const req = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
      return req;
    }
  };
}
const fakeIdb = createFakeIndexedDB();
global.indexedDB = fakeIdb;

// ---------- エンジン（saveSolve の内部処理用） ----------
const engine = {};
new Function('exports', cubeSrc.slice(cubeSrc.indexOf('const COLORS'), cubeSrc.indexOf('function createCube3DInstance')) + `
  exports.resetStateArray = resetStateArray; exports.applyMoveToArray = applyMoveToArray;
  exports.isCubeSolvedArray = isCubeSolvedArray;
`)(engine);
global.App = { cube: { ...engine, APP_VERSION: 'test' } };
eval(fs.readFileSync(path.join(APP, 'cfop.js'), 'utf8'));
global.App.cfop = global.window.App.cfop;

async function waitFor(cond, what) {
  for (let i = 0; i < 100; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timeout: ' + what);
}

const seedRec = (id, time) => ({
  id, date: new Date(id).toISOString(), time, scramble: "R U R'",
  moves: ['R', 'U'], timeline: null, rawMoves: null,
  cfop: null, isSolvedComplete: true, appVersion: 'test'
});

(async () => {
  // ===== 1. 自動移行 =====
  store['gan_cube_solves_v1'] = JSON.stringify([seedRec(1000, 15), seedRec(2000, 16), seedRec(3000, 17)]);
  eval(statsSrc);
  let stats = global.App.stats;
  await stats.whenStorageReady();
  check('getHistory は同期で配列を返す', Array.isArray(stats.getHistory()));
  check('移行後に3件読める', stats.getHistory().length === 3);
  check('IndexedDB 側にも3件入った', fakeIdb.data.size === 3);
  check('旧 localStorage データは残っている（切り戻し用）',
    JSON.parse(store['gan_cube_solves_v1']).length === 3);

  // ===== 2. 保存が差分で届く =====
  stats.saveSolve(18.5, 'R U', ["U'", "R'"],
    [{ move: "U'", time: 0.5 }, { move: "R'", time: 1.0 }],
    { phaseIdx: { valid: false } }, [{ move: "U'" }], {});
  check('キャッシュは即4件', stats.getHistory().length === 4);
  await waitFor(() => fakeIdb.data.size === 4, 'save to IDB');
  check('IndexedDB も4件になった', fakeIdb.data.size === 4);

  // ===== 3. 編集（pin）と削除が届く =====
  const hist = stats.getHistory();
  const target = hist.find((h) => h.id === 2000);
  target.pinned = true;
  stats.saveHistoryWithCleanup(hist);
  await waitFor(() => fakeIdb.data.get(2000) && fakeIdb.data.get(2000).pinned === true, 'pin to IDB');
  check('pin の編集が IndexedDB に反映された', fakeIdb.data.get(2000).pinned === true);
  stats.saveHistoryWithCleanup(hist.filter((h) => h.id !== 1000));
  await waitFor(() => !fakeIdb.data.has(1000), 'delete from IDB');
  check('削除が IndexedDB に反映された', !fakeIdb.data.has(1000) && fakeIdb.data.size === 3);

  // ===== 4. 再読み込みでは IndexedDB が正 =====
  store['gan_cube_solves_v1'] = JSON.stringify([seedRec(9999, 99)]); // 古い残骸を置く
  eval(statsSrc);
  stats = global.App.stats;
  await stats.whenStorageReady();
  check('再読み込みで IndexedDB の3件が読める', stats.getHistory().length === 3);
  check('古い localStorage の残骸は混ざらない', !stats.getHistory().some((h) => h.id === 9999));
  check('pin 状態も保持されている', stats.getHistory().find((h) => h.id === 2000).pinned === true);

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
