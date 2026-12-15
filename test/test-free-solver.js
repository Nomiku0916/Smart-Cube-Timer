// フリースクランブルのソルバー短縮（ワーカー方式）のテスト
// 実行: node test/test-free-solver.js
// 簡約・逆手順・prepareFreeScramble・refineFreeScramble を cube.js から
// 切り出し、偽のワーカー応答で「短縮が差し替わる／壊れた解法は弾く／
// 古い返事は捨てる／未準備・回転混在では頼まない」を検証する。
// 実ソルバーとワーカーのプロトコルは、導入時に実物で検証済み
// （init→ready、solve→22手の解法が実エンジンで揃うことを確認）。
// ワーカーの配線はソース確認で担保する。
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
const refineSrc = (() => {
  const start = flatSrc.indexOf('let freeScrambleSeq = 0;');
  const fn = grab('refineFreeScramble');
  const end = flatSrc.indexOf(fn) + fn.length;
  if (start === -1 || end <= start) throw new Error('refineFreeScramble slice failed');
  return flatSrc.slice(start, end);
})();

const api = new Function('applyMoveToArray', 'resetStateArray', 'statesEqual',
  'let freeSolverReady = false;\n' +
  'let freeSolveActive = false;\n' +
  'let scrambleMoves = [];\n' +
  'let ensureCalls = 0;\n' +
  'let requestImpl = null;\n' +
  'function ensureFreeSolver() { ensureCalls++; }\n' +
  'function requestFreeSolution(s) { return requestImpl(s); }\n' +
  grab('simplifyMoveList') + '\n' + grab('invertMoveList') + '\n' +
  grab('verifyFreeScramble') + '\n' + grab('prepareFreeScramble') + '\n' +
  refineSrc +
  '\nreturn { simplifyMoveList, invertMoveList, prepareFreeScramble, refineFreeScramble,' +
  ' setReady: (v) => { freeSolverReady = v; },' +
  ' setActive: (v) => { freeSolveActive = v; },' +
  ' setRequest: (fn) => { requestImpl = fn; },' +
  ' setScramble: (m) => { scrambleMoves = m; },' +
  ' getScramble: () => scrambleMoves,' +
  ' getEnsureCalls: () => ensureCalls };'
)(engine.applyMoveToArray, engine.resetStateArray, engine.statesEqual);

function stateAfter(moves) {
  const s = new Uint8Array(54);
  engine.resetStateArray(s);
  for (const m of moves) engine.applyMoveToArray(s, m);
  return s;
}
const eqArr = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const tick = () => new Promise((r) => setImmediate(r));

// ---------- 簡約・逆手順 ----------
check("簡約：U U' は消える", eqArr(api.simplifyMoveList(['U', "U'"]), []));
check('簡約：U U は U2', eqArr(api.simplifyMoveList(['U', 'U']), ['U2']));
check('簡約：間が消えると隣同士もまとまる', eqArr(api.simplifyMoveList(['R', 'U', "U'", 'R']), ['R2']));
check('逆手順：順序反転＋各手反転', eqArr(api.invertMoveList(['R', "U'", 'F2']), ['F2', 'U', "R'"]));

// ---------- prepareFreeScramble（即時の簡約版） ----------
{
  const p = ['R', 'U', "U'", 'F', 'F'];
  const result = api.prepareFreeScramble(p, stateAfter(p));
  check('初期値は簡約版になる', eqArr(result, ['R', 'F2']), result.join(' '));
  check('簡約版は開始時の形を再現する', engine.statesEqual(stateAfter(result), stateAfter(p)));
}

const Q = ['R', 'U', 'F', 'D', 'L', 'B', "R'", "U'", "F'", "D'", "L'", "B'"];
const longPath = Q.concat(api.invertMoveList(Q), ['R', 'U']); // 行って戻って R U
const targetState = stateAfter(['R', 'U']);

async function main() {
  // ---------- refine：短縮が差し替わる ----------
  {
    const fallback = api.prepareFreeScramble(longPath, targetState);
    api.setScramble(fallback);
    api.setActive(true);
    api.setReady(true);
    api.setRequest(async () => "U' R'");
    api.refineFreeScramble(fallback, targetState);
    await tick(); await tick();
    check('ソルバーの短縮が差し替わる', eqArr(api.getScramble(), ['R', 'U']), api.getScramble().join(' '));
    check('差し替え後は開始時の形を再現する', engine.statesEqual(stateAfter(api.getScramble()), targetState));
  }

  // ---------- refine：壊れた解法は採用されない ----------
  {
    const fallback = api.prepareFreeScramble(longPath, targetState);
    api.setScramble(fallback);
    api.setRequest(async () => 'R R R');
    api.refineFreeScramble(fallback, targetState);
    await tick(); await tick();
    check('再現できない解法は採用されない', eqArr(api.getScramble(), fallback));
  }

  // ---------- refine：未準備なら頼まず、準備を促す ----------
  {
    const before = api.getEnsureCalls();
    let requested = false;
    api.setReady(false);
    api.setRequest(async () => { requested = true; return "U' R'"; });
    const fallback = api.prepareFreeScramble(longPath, targetState);
    api.setScramble(fallback);
    api.refineFreeScramble(fallback, targetState);
    await tick();
    check('未準備ではワーカーに頼まない', requested === false);
    check('未準備では準備を開始する', api.getEnsureCalls() === before + 1);
    check('未準備では簡約版のまま', eqArr(api.getScramble(), fallback));
    api.setReady(true);
  }

  // ---------- refine：回転が混ざると頼まない ----------
  {
    let requested = false;
    api.setRequest(async () => { requested = true; return "U' R'"; });
    const p = ['x', 'R', 'U'];
    const fallback = api.prepareFreeScramble(p, stateAfter(p));
    api.setScramble(fallback);
    api.refineFreeScramble(fallback, stateAfter(p));
    await tick();
    check('回転が混ざる手列ではワーカーに頼まない', requested === false);
  }

  // ---------- refine：古い返事は捨てる（押し直し） ----------
  {
    const resolvers = [];
    api.setRequest(() => new Promise((r) => resolvers.push(r)));
    const fallback1 = api.prepareFreeScramble(longPath, targetState);
    api.setScramble(fallback1);
    api.refineFreeScramble(fallback1, targetState);
    const longPath2 = Q.concat(api.invertMoveList(Q), ['F', 'U']);
    const target2 = stateAfter(['F', 'U']);
    const fallback2 = api.prepareFreeScramble(longPath2, target2);
    api.setScramble(fallback2);
    api.refineFreeScramble(fallback2, target2);
    resolvers[1]("U' F'");           // 新しい方の返事が先に届く
    await tick(); await tick();
    check('新しい短縮が差し替わる', eqArr(api.getScramble(), ['F', 'U']), api.getScramble().join(' '));
    resolvers[0]("U' R'");           // 古い返事が遅れて届く
    await tick(); await tick();
    check('古い返事では上書きされない', eqArr(api.getScramble(), ['F', 'U']));
  }

  // ---------- refine：ソルブ終了後の返事は捨てる ----------
  {
    const fallback = api.prepareFreeScramble(longPath, targetState);
    api.setScramble(fallback);
    api.setRequest(async () => "U' R'");
    api.refineFreeScramble(fallback, targetState);
    api.setActive(false);            // 返事が届く前にソルブが終わった
    await tick(); await tick();
    check('ソルブ終了後の返事は捨てる', eqArr(api.getScramble(), fallback));
    api.setActive(true);
  }

  // ---------- 配線（ソース確認） ----------
  check('ソルバーはワーカー（Blob）で起動する',
    flatSrc.includes('new Worker(url, { type: \'module\' })') &&
    flatSrc.includes('new Blob([FREE_SOLVER_WORKER_SRC]'));
  check('ワーカー側で esm.sh から読み込んで初期化する',
    flatSrc.includes("import cubeSolver from 'https://esm.sh/cube-solver@2.4.1';") &&
    flatSrc.includes("cubeSolver.initialize('kociemba')"));
  check('メインスレッドでは初期化しない（旧方式の残骸がない）',
    !flatSrc.includes('requestIdleCallback(runInit') &&
    !flatSrc.includes("await import('https://esm.sh/cube-solver"));
  check('通常モードへ戻すとワーカーを終了する',
    flatSrc.includes('stopFreeBtnWatch();\n    stopFreeSolver();') &&
    flatSrc.includes('freeSolverWorker.terminate()'));
  check('開始ボタンで簡約版を置いて短縮を後追いする',
    flatSrc.includes('scrambleMoves = prepareFreeScramble(path, startStateSnapshot);') &&
    flatSrc.includes('refineFreeScramble(scrambleMoves, startStateSnapshot);'));
  check('APP_VERSION は現行版', flatSrc.includes("const APP_VERSION = '2026.12.15.1';"));

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
