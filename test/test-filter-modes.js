// 絞り込み改善のUIテスト
// - 「📌 保護のみ」ボタンで保護したソルブだけに絞れる
// - OLL/PLL パネルの「含む／除く」切替で除外モードになる
//   （PLL Skip だけ除きたい、がチェック1つで済む）
// - リセットで全部戻る
// 実行: node test/test-filter-modes.js
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
  if (!cond) failures++;
}

const indexSrc = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
check('📌ボタンがある', indexSrc.includes('id="filter-pinned-btn"'));
check('モード切替がある', indexSrc.includes('id="filter-oll-mode-exc"') && indexSrc.includes('id="filter-pll-mode-exc"'));

// ---------- DOM スタブ ----------
const elements = {};
function makeEl() {
  const el = {
    style: {}, textContent: '', value: '', checked: false, disabled: false, dataset: {}, children: [],
    __listeners: {},
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); },
      toggle(c, force) { if (force === undefined) force = !this._set.has(c); if (force) this._set.add(c); else this._set.delete(c); }
    },
    addEventListener(type, fn) { (el.__listeners[type] = el.__listeners[type] || []).push(fn); },
    appendChild(c) { el.children.push(c); },
    querySelector() { return makeEl(); },
    querySelectorAll() { return []; },
    getContext() { return {}; }
  };
  let html = '';
  Object.defineProperty(el, 'innerHTML', {
    get() { return html; },
    set(v) { html = v; if (v === '') el.children.length = 0; }
  });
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
global.confirm = () => false;
global.alert = () => {};
global.prompt = () => null;

const cubeSrc = fs.readFileSync(path.join(APP, 'cube.js'), 'utf8');
const engine = {};
new Function('exports', cubeSrc.slice(cubeSrc.indexOf('const COLORS'), cubeSrc.indexOf('function createCube3DInstance')) + `
  exports.resetStateArray = resetStateArray; exports.applyMoveToArray = applyMoveToArray;
  exports.isCubeSolvedArray = isCubeSolvedArray; exports.calcTPS = calcTPS;
`)(engine);
global.App = { cube: { ...engine, APP_VERSION: 'test' } };
eval(fs.readFileSync(path.join(APP, 'cfop.js'), 'utf8'));
global.App.cfop = global.window.App.cfop;

const rec = (id, oll, pll, pinned, time) => ({
  id, date: new Date(id * 100000000).toISOString(), time, scramble: '',
  moves: [], timeline: null, rawMoves: null, pinned, isSolvedComplete: true,
  cfop: { ollName: oll, collName: oll, pllName: pll, totalMoves: 50, totalTps: 3 }
});
store['gan_cube_solves_v1'] = JSON.stringify([
  rec(1, 'OLL #27', 'Ua-perm', true, 11),
  rec(2, 'OLL #27', 'Ua-perm', false, 12),
  rec(3, 'OLL #33', 'PLL Skip', false, 13),
  rec(4, 'OLL Skip', 'PLL Skip', true, 14)
]);

const fire = (el, type) => (el.__listeners[type] || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {} }));
const rows = () => elements['history-tbody'].children;
const rowTimes = () => rows().map((tr) => tr.innerHTML.match(/(\d+\.\d+)s/)?.[1]).join(',');
const findCheckbox = (listEl, value) => {
  for (const label of listEl.children) {
    const cb = label.children[0];
    if (cb && cb.value === value) return cb;
  }
  return null;
};
const setCheck = (listEl, value, on) => {
  const cb = findCheckbox(listEl, value);
  cb.checked = on;
  fire(cb, 'change');
};

(async () => {
  eval(fs.readFileSync(path.join(APP, 'stats.js'), 'utf8'));
  const stats = global.App.stats;
  await stats.whenStorageReady();
  stats.renderHistoryView();

  check('初期は4件すべて', rows().length === 4, rowTimes());

  fire(elements['filter-pinned-btn'], 'click');
  check('📌保護のみで2件', rows().length === 2 && rowTimes() === '14.00,11.00', rowTimes());
  check('件数表示が出る', elements['filter-count-info'].textContent === '該当: 2件 / 全4件');
  fire(elements['filter-pinned-btn'], 'click');
  check('📌解除で4件に戻る', rows().length === 4, rowTimes());

  setCheck(elements['filter-oll-list'], 'OLL Skip', true);
  check('OLL含む：Skipは1件', rows().length === 1 && rowTimes() === '14.00', rowTimes());
  fire(elements['filter-oll-mode-exc'], 'click');
  check('OLL除く：Skip以外3件', rows().length === 3 && rowTimes() === '13.00,12.00,11.00', rowTimes());
  check('OLLボタンが除外表示', elements['filter-oll-btn'].textContent.includes('除外1'));
  fire(elements['filter-oll-mode-inc'], 'click');
  check('OLL含むに戻る', rows().length === 1, rowTimes());
  setCheck(elements['filter-oll-list'], 'OLL Skip', false);
  check('OLL解除で4件', rows().length === 4, rowTimes());

  setCheck(elements['filter-pll-list'], 'PLL Skip', true);
  check('PLL含む：Skipは2件', rows().length === 2 && rowTimes() === '14.00,13.00', rowTimes());
  fire(elements['filter-pll-mode-exc'], 'click');
  check('PLL除く：Skip以外2件（本来の目的）', rows().length === 2 && rowTimes() === '12.00,11.00', rowTimes());

  fire(elements['filter-reset-btn'], 'click');
  check('リセットで4件・モードも含むに戻る', rows().length === 4 && elements['filter-pll-btn'].textContent === 'PLL ▾', rowTimes());

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
