// リプレイの「1手進む／1手戻す」長押し連続ステップのテスト
// - 押した瞬間に1手ぶん動く
// - 押し続けると少し待ってから一定間隔で繰り返す
// - 離すと止まる／端では止まる（エラーにならない）
// - ポインター由来の click では二重に動かない。キーボードの click では動く
// 実行: node test/test-replay-hold.js
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
  if (!cond) failures++;
}

const replaySrc = fs.readFileSync(path.join(APP, 'replay.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
const cubeSrc = fs.readFileSync(path.join(APP, 'cube.js'), 'utf8');
check('長押しヘルパーがある', replaySrc.includes('function attachHoldStep(btn, stepFn)'));
check('両ボタンに配線されている',
  replaySrc.includes('attachHoldStep(replayPrevBtn, stepPrev);') && replaySrc.includes('attachHoldStep(replayNextBtn, stepNext);'));
check('長押し中の誤動作防止スタイルがある', indexSrc.includes('touch-action: none;'));

// ---------- DOM スタブ（リスナー記録つき） ----------
const elements = {};
function makeEl() {
  const el = {
    style: {}, textContent: '', innerHTML: '', value: '', disabled: false, dataset: {}, children: [],
    __listeners: {},
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); }, remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); }, toggle() {}
    },
    addEventListener(type, fn) { (el.__listeners[type] = el.__listeners[type] || []).push(fn); },
    appendChild(c) { el.children.push(c); },
    querySelector() { return makeEl(); },
    getContext() { return {}; },
    getBoundingClientRect() { return { left: 0, width: 100 }; }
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
global.addEventListener = () => {};
global.requestAnimationFrame = () => 0;
global.cancelAnimationFrame = () => {};

// ---------- エンジン + 3D スタブ ----------
const engine = {};
new Function('exports', cubeSrc.slice(cubeSrc.indexOf('const COLORS'), cubeSrc.indexOf('function createCube3DInstance')) + `
  exports.resetStateArray = resetStateArray; exports.applyMoveToArray = applyMoveToArray;
  exports.isCubeSolvedArray = isCubeSolvedArray;
`)(engine);
global.App = {
  cube: {
    ...engine,
    createCube3DInstance: () => ({
      finishAnimationNow() {}, syncColors() {}, animateMove() {}, setCrossOrientation() {}
    })
  },
  cfop: { buildSimpleTimeline: () => null }
};
eval(replaySrc);
const replay = global.App.replay;

const MOVES = ['R', 'U', 'F', 'D', 'L', 'B', 'R2', 'U2', 'F2', 'D2'];
const timeline = MOVES.map((move, i) => ({ move, time: (i + 1) * 0.5 }));
replay.startReplay({
  time: 5.0, scramble: "R U R'", timeline,
  cfop: { cross: 1, f2lTotal: 2, oll: 1, pll: 0.8, auf: 0.2, ollSkip: false, pllSkip: false, crossFace: 'D' }
});

const nextBtn = elements['replay-next-btn'];
const prevBtn = elements['replay-prev-btn'];
const moveEl = elements['replay-move'];
const fire = (el, type, ev = {}) => (el.__listeners[type] || []).forEach((fn) => fn({ preventDefault() {}, detail: 1, ...ev }));
const idx = () => (moveEl.textContent === '-' ? 0 : MOVES.indexOf(moveEl.textContent) + 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  check('初期位置は0', idx() === 0);
  fire(nextBtn, 'pointerdown');
  check('押した瞬間に1手進む', idx() === 1);
  fire(nextBtn, 'pointerup');
  fire(nextBtn, 'click', { detail: 1 });
  check('ポインター由来の click では二重に進まない', idx() === 1);
  fire(nextBtn, 'click', { detail: 0 });
  check('キーボードの click では1手進む', idx() === 2);

  fire(nextBtn, 'pointerdown');
  check('長押し開始直後は1手だけ', idx() === 3);
  await sleep(680);
  check('押し続けると連続で進む', idx() >= 5, `idx=${idx()}`);
  const heldAt = idx();
  fire(nextBtn, 'pointerup');
  await sleep(300);
  check('離すと止まる', idx() === heldAt, `idx=${idx()}`);

  fire(prevBtn, 'pointerdown');
  check('戻るも押した瞬間に1手', idx() === heldAt - 1);
  await sleep(1500);
  check('先頭まで戻って止まる（エラーなし）', idx() === 0, `idx=${idx()}`);
  fire(prevBtn, 'pointerup');

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
