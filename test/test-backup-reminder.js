// バックアップリマインド（切断時のみ・100件ごと）のテスト
// - 初回は基準を置くだけで聞かない
// - 100件たまるまでは聞かない／たまったら一度だけ聞く
// - 「また今度」でも次の100件まで聞かない
// - 「はい」で全件バックアップの書き出しが走る
// 実行: node test/test-backup-reminder.js
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
  if (!cond) failures++;
}

const statsSrc = fs.readFileSync(path.join(APP, 'stats.js'), 'utf8');
const cubeSrc = fs.readFileSync(path.join(APP, 'cube.js'), 'utf8');
check('checkBackupReminder が公開されている', statsSrc.includes('checkBackupReminder,'));
check('cube.js の切断系3か所から呼ばれる',
  (cubeSrc.match(/window\.App\.stats\.checkBackupReminder\(\);/g) || []).length === 3);
check('間隔は100件', statsSrc.includes('const BACKUP_REMIND_INTERVAL = 100;'));

// ---------- スタブ ----------
const elements = {};
const anchorClicks = [];
function makeEl(tag) {
  const el = {
    style: {}, textContent: '', innerHTML: '', value: '', disabled: false, dataset: {}, href: '', download: '',
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, appendChild() {},
    querySelector() { return makeEl(); },
    getContext() { return {}; },
    click() { if (tag === 'a') anchorClicks.push(el.download); }
  };
  return el;
}
global.window = global;
global.document = {
  getElementById: (id) => (elements[id] = elements[id] || makeEl()),
  querySelectorAll: () => [],
  createElement: (tag) => makeEl(tag),
  createTextNode: (t) => ({ textContent: t })
};
let store = {};
global.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; }
};
global.Chart = class { constructor() {} destroy() {} };
let confirmCalls = [];
let confirmResult = false;
global.confirm = (msg) => { confirmCalls.push(msg); return confirmResult; };
global.alert = () => {};
global.prompt = () => null;
global.URL.createObjectURL = () => 'blob:fake';
global.URL.revokeObjectURL = () => {};

const cubeSrcFull = fs.readFileSync(path.join(APP, 'cube.js'), 'utf8');
const engine = {};
new Function('exports', cubeSrcFull.slice(cubeSrcFull.indexOf('const COLORS'), cubeSrcFull.indexOf('function createCube3DInstance')) + `
  exports.resetStateArray = resetStateArray; exports.applyMoveToArray = applyMoveToArray;
  exports.isCubeSolvedArray = isCubeSolvedArray;
`)(engine);
global.App = { cube: { ...engine, APP_VERSION: 'test' } };
eval(fs.readFileSync(path.join(APP, 'cfop.js'), 'utf8'));
global.App.cfop = global.window.App.cfop;

const rec = (id) => ({
  id, date: new Date(id * 1000).toISOString(), time: 15, scramble: "R U R'",
  moves: ['R'], timeline: null, rawMoves: null, cfop: null, isSolvedComplete: true
});

(async () => {
  store['gan_cube_solves_v1'] = JSON.stringify(Array.from({ length: 250 }, (_, i) => rec(i + 1)));
  eval(statsSrc);
  const stats = global.App.stats;
  await stats.whenStorageReady();
  check('checkBackupReminder が関数', typeof stats.checkBackupReminder === 'function');

  stats.checkBackupReminder();
  check('初回は聞かずに基準だけ置く', confirmCalls.length === 0 && store['gan_timer_last_backup_count'] === '250');

  const push = (n) => {
    const h = stats.getHistory();
    const base = h.length;
    for (let i = 0; i < n; i++) h.push(rec(100000 + base + i));
    stats.saveHistoryWithCleanup(h);
  };

  push(99);
  stats.checkBackupReminder();
  check('99件では聞かない', confirmCalls.length === 0);

  push(1);
  stats.checkBackupReminder();
  check('100件で一度だけ聞く', confirmCalls.length === 1 && confirmCalls[0].includes('100 ソルブ'));
  check('「また今度」でも基準が進む', store['gan_timer_last_backup_count'] === '350');
  stats.checkBackupReminder();
  check('続けて呼んでも二重に出ない', confirmCalls.length === 1);

  push(100);
  confirmResult = true;
  stats.checkBackupReminder();
  check('次の100件でまた聞く', confirmCalls.length === 2);
  await new Promise((r) => setTimeout(r, 30));
  check('「はい」で全件バックアップが書き出される',
    anchorClicks.length === 1 && /^gan-timer-backup-.*\.json$/.test(anchorClicks[0]) && !anchorClicks[0].includes('recent'),
    anchorClicks[0] || 'no click');
  check('書き出し後も基準が最新になる', store['gan_timer_last_backup_count'] === '450');

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
