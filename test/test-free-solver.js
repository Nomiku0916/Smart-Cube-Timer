// フリースクランブルのソルバー短縮のテスト
// 実行: node test/test-free-solver.js
// 簡約・逆手順・computeFreeScramble を cube.js から切り出し、偽ソルバー
// で「短縮が効く／壊れた解法は弾く／例外時は倒れる／回転が混ざると
// ソルバーを使わない」を検証する。実ソルバー（cube-solver, Kociemba法）
// 自体の正しさは、導入前に実物でランダム検証済み（20件全て再現・
// 平均21.8手）。配線はソース確認で担保する。
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
  if (!cond) failures++;
}

const cubeSrc = fs.readFileSync(path.join(APP, 'cube.js'), 'utf8');
const flatSrc = cubeSrc.replace(/\r\n/g, '\n');

// ---------- 実エンジン ----------
const engine = {};
new Function('exports',
  cubeSrc.slice(cubeSrc.indexOf('const COLORS'), cubeSrc.indexOf('function createCube3DInstance')) +
  '\nexports.applyMoveToArray = applyMoveToArray;' +
  '\nexports.resetStateArray = resetStateArray;' +
  '\nexports.statesEqual = statesEqual;')(engine);
check('エンジンを切り出せた', typeof engine.applyMoveToArray === 'function' && typeof engine.statesEqual === 'function');

// ---------- 対象関数の切り出し ----------
function grab(name) {
  const re = new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}');
  const m = flatSrc.match(re);
  if (!m) throw new Error('not found: ' + name);
  return m[0];
}
const api = new Function('applyMoveToArray', 'resetStateArray', 'statesEqual',
  'let freeSolverLib = null;\nlet freeSolverReady = false;\n' +
  grab('simplifyMoveList') + '\n' + grab('invertMoveList') + '\n' + grab('computeFreeScramble') +
  '\nreturn { simplifyMoveList, invertMoveList, computeFreeScramble,' +
  ' setSolver: (lib, ready) => { freeSolverLib = lib; freeSolverReady = ready; } };'
)(engine.applyMoveToArray, engine.resetStateArray, engine.statesEqual);

function stateAfter(moves) {
  const s = new Uint8Array(54);
  engine.resetStateArray(s);
  for (const m of moves) engine.applyMoveToArray(s, m);
  return s;
}
const eqArr = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ---------- 簡約 ----------
check("簡約：U U' は消える", eqArr(api.simplifyMoveList(['U', "U'"]), []));
check('簡約：U U は U2', eqArr(api.simplifyMoveList(['U', 'U']), ['U2']));
check('簡約：U2 U2 は消える', eqArr(api.simplifyMoveList(['U2', 'U2']), []));
check('簡約：間が消えると隣同士もまとまる', eqArr(api.simplifyMoveList(['R', 'U', "U'", 'R']), ['R2']));
check('簡約：回転も同じ書式でまとまる', eqArr(api.simplifyMoveList(['x', 'x', 'x']), ["x'"]));
check('簡約：違う面はそのまま', eqArr(api.simplifyMoveList(['R', 'U', 'F']), ['R', 'U', 'F']));

// ---------- 逆手順 ----------
check('逆手順：順序反転＋各手反転', eqArr(api.invertMoveList(['R', "U'", 'F2']), ['F2', 'U', "R'"]));
check('逆手順：二度かけると元に戻る',
  eqArr(api.invertMoveList(api.invertMoveList(['R', 'U2', "F'", 'x'])), ['R', 'U2', "F'", 'x']));

// ---------- computeFreeScramble：ソルバーなし（簡約版） ----------
{
  const p = ['R', 'U', "U'", 'F', 'F'];
  const result = api.computeFreeScramble(p, stateAfter(p));
  check('ソルバーなしでは簡約版になる', eqArr(result, ['R', 'F2']), result.join(' '));
  check('簡約版は開始時の形を再現する', engine.statesEqual(stateAfter(result), stateAfter(p)));
}

// ---------- computeFreeScramble：ソルバーが短縮する ----------
const Q = ['R', 'U', 'F', 'D', 'L', 'B', "R'", "U'", "F'", "D'", "L'", "B'"];
const longPath = Q.concat(api.invertMoveList(Q), ['R', 'U']); // 行って戻って R U（最終状態は R U と同じ）
const targetState = stateAfter(['R', 'U']);
{
  let calls = 0;
  api.setSolver({ solve: () => { calls++; return "U' R'"; } }, true);
  const result = api.computeFreeScramble(longPath, targetState);
  check('ソルバーの解法の逆手順が採用される', eqArr(result, ['R', 'U']), result.join(' '));
  check('ソルバーは1回だけ呼ばれる', calls === 1);
  check('採用された手順は開始時の形を再現する', engine.statesEqual(stateAfter(result), targetState));
}

// ---------- computeFreeScramble：壊れた解法・例外はフォールバック ----------
{
  api.setSolver({ solve: () => 'R R R' }, true);
  const result = api.computeFreeScramble(longPath, targetState);
  check('再現できない解法は採用されない', eqArr(result, api.simplifyMoveList(longPath)));
  check('フォールバックは開始時の形を再現する', engine.statesEqual(stateAfter(result), targetState));
}
{
  api.setSolver({ solve: () => { throw new Error('boom'); } }, true);
  const result = api.computeFreeScramble(longPath, targetState);
  check('ソルバーが例外を投げても簡約版で記録できる', eqArr(result, api.simplifyMoveList(longPath)));
}

// ---------- computeFreeScramble：回転が混ざるとソルバーを使わない ----------
{
  let calls = 0;
  api.setSolver({ solve: () => { calls++; return "U' R'"; } }, true);
  const p = ['x', 'R', 'U'];
  const result = api.computeFreeScramble(p, stateAfter(p));
  check('回転が混ざる手列ではソルバーを呼ばない', calls === 0);
  check('回転入りの手列は簡約版で記録される', eqArr(result, ['x', 'R', 'U']));
}

// ---------- computeFreeScramble：準備前はソルバーを使わない ----------
{
  let calls = 0;
  api.setSolver({ solve: () => { calls++; return "U' R'"; } }, false);
  const result = api.computeFreeScramble(longPath, targetState);
  check('準備前はソルバーを呼ばない', calls === 0);
  check('準備前は簡約版になる', eqArr(result, api.simplifyMoveList(longPath)));
  api.setSolver(null, false);
}

// ---------- 配線（ソース確認） ----------
check('ソルバーは esm.sh から動的 import される',
  flatSrc.includes("await import('https://esm.sh/cube-solver@2.4.1')"));
check('Kociemba で初期化する', flatSrc.includes("freeSolverLib.initialize('kociemba')"));
check('初期化はアイドル時間に回す', flatSrc.includes('requestIdleCallback(runInit'));
check('フリー待機に入るとソルバー準備が始まる',
  flatSrc.includes('updateFreeModeUI();\n  ensureFreeSolver();'));
check('開始ボタンで computeFreeScramble が使われる',
  flatSrc.includes('scrambleMoves = computeFreeScramble(path, cubeState);'));
check('APP_VERSION は現行版', flatSrc.includes("const APP_VERSION = '2026.12.08.3';"));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
