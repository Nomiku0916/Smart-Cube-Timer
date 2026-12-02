// 復元の仕様（統合／やめる の2択）と、書き出しボタンの統合のテスト
// - [OK] で重複を除いて統合される
// - [キャンセル] では何も変わらない（上書き復元は廃止）
// - 「保存」ボタンは無く、「直近を保存」は「バックアップ」に改名
// 実行: node test/test-import-merge.js
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
  if (!cond) failures++;
}

const statsSrc = fs.readFileSync(path.join(APP, 'stats.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
check('「保存」ボタンは無い', !indexSrc.includes('id="btn-export"'));
check('「直近を保存」は「バックアップ」に改名',
  indexSrc.includes('<button id="btn-export-recent" class="menu-item">📤 バックアップ</button>'));
check('復元の確認文が新しい2択', statsSrc.includes('復元データを現在のデータに統合しますか') && statsSrc.includes('復元をやめる'));
check('上書き復元の文言が残っていない', !statsSrc.includes('上書き復元') && !statsSrc.includes('上書きしますか'));
check('バックアップの件数入力はデフォルト全件', statsSrc.includes("直近何件を保存しますか？（全${history.length}件）`, String(history.length))"));

// ---------- スタブ ----------
const elements = {};
function makeEl() {
  const el = {
    style: {}, textContent: '', innerHTML: '', value: '', disabled: false, dataset: {}, children: [],
    __listeners: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(type, fn) { (el.__listeners[type] = el.__listeners[type] || []).push(fn); },
    appendChild(c) { el.children.push(c); },
    querySelector() { return makeEl(); },
    querySelectorAll() { return []; },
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
let confirmResult = true;
let confirmMsgs = [];
let alertMsgs = [];
global.confirm = (msg) => { confirmMsgs.push(msg); return confirmResult; };
global.alert = (msg) => { alertMsgs.push(msg); };
global.prompt = () => null;
global.FileReader = class {
  readAsText(file) {
    this.result = file.__text;
    if (this.onload) this.onload({ target: this });
  }
};

const cubeSrc = fs.readFileSync(path.join(APP, 'cube.js'), 'utf8');
const engine = {};
new Function('exports', cubeSrc.slice(cubeSrc.indexOf('const COLORS'), cubeSrc.indexOf('function createCube3DInstance')) + `
  exports.resetStateArray = resetStateArray; exports.applyMoveToArray = applyMoveToArray;
  exports.isCubeSolvedArray = isCubeSolvedArray;
`)(engine);
global.App = { cube: { ...engine, APP_VERSION: 'test' } };
eval(fs.readFileSync(path.join(APP, 'cfop.js'), 'utf8'));
global.App.cfop = global.window.App.cfop;

const rec = (id) => ({
  id, date: new Date(id * 100000).toISOString(), time: 15, scramble: '',
  moves: [], timeline: null, rawMoves: null, cfop: null, isSolvedComplete: false
});

(async () => {
  store['gan_cube_solves_v1'] = JSON.stringify([rec(1), rec(2)]);
  eval(statsSrc);
  const stats = global.App.stats;
  await stats.whenStorageReady();
  check('初期は2件', stats.getHistory().length === 2);

  const fireImport = (records) => {
    const input = elements['import-file-input'];
    const fns = input.__listeners.change || [];
    fns.forEach((fn) => fn({ target: { files: [{ __text: JSON.stringify(records) }] } }));
  };

  // [OK] ＝ 統合（id=2 は重複で除外、id=3 が増える）
  confirmResult = true;
  fireImport([rec(2), rec(3)]);
  check('統合で3件になる', stats.getHistory().length === 3);
  check('id の並びは 1,2,3', JSON.stringify(stats.getHistory().map((h) => h.id)) === '[1,2,3]');
  check('統合の完了メッセージ', alertMsgs.some((m) => m.includes('統合しました')));

  // [キャンセル] ＝ やめる（何も変わらない）
  confirmResult = false;
  const before = JSON.stringify(stats.getHistory().map((h) => h.id));
  fireImport([rec(9), rec(10)]);
  check('キャンセルでは件数が変わらない', stats.getHistory().length === 3);
  check('キャンセルでは中身も変わらない', JSON.stringify(stats.getHistory().map((h) => h.id)) === before);
  check('確認は2回とも出ている', confirmMsgs.length === 2);

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
