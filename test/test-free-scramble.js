// フリースクランブルモードのテスト
// 実行: node test/test-free-scramble.js
// 2手ガードと経路ジャーナルの中核ロジックを cube.js から切り出して
// 実エンジンで検証し、設定・ボタン・状態遷移・記録フラグの配線は
// ソース確認で担保する（実機の接続・操作感はブラウザ側でのみ確認可能）。
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
  if (!cond) failures++;
}

const cubeSrc = fs.readFileSync(path.join(APP, 'cube.js'), 'utf8');
const statsSrc = fs.readFileSync(path.join(APP, 'stats.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');

// ---------- 実エンジン ----------
const engine = {};
new Function('exports',
  cubeSrc.slice(cubeSrc.indexOf('const COLORS'), cubeSrc.indexOf('function createCube3DInstance')) +
  '\nexports.applyMoveToArray = applyMoveToArray;' +
  '\nexports.isCubeSolvedArray = isCubeSolvedArray;' +
  '\nexports.resetStateArray = resetStateArray;')(engine);
check('エンジンを切り出せた', typeof engine.applyMoveToArray === 'function');

// ---------- ジャーナル＋ガードの切り出し ----------
const secStart = cubeSrc.indexOf('// フリースクランブル用：接続後に観測した全ての手のジャーナル');
const secEnd = cubeSrc.indexOf('// 認識精度改善用（イベントのメタデータ追跡）');
check('ジャーナルのセクションがある', secStart !== -1 && secEnd > secStart);
const sectionSrc = cubeSrc.slice(secStart, secEnd);

const cubeState = new Uint8Array(54);
engine.resetStateArray(cubeState);
const api = new Function('applyMoveToArray', 'isCubeSolvedArray', 'cubeState',
  sectionSrc +
  '\nreturn { noteMoveForJournal, noteJournalSync, getFreeStartPath, isWithinTwoMovesOfSolved };'
)(engine.applyMoveToArray, engine.isCubeSolvedArray, cubeState);

function stateAfter(moves) {
  const s = new Uint8Array(54);
  engine.resetStateArray(s);
  for (const m of moves) engine.applyMoveToArray(s, m);
  return s;
}
const eqArr = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// ---------- 2手ガード ----------
check('揃った状態は開始不可（0手）', api.isWithinTwoMovesOfSolved(stateAfter([])) === true);
check('1手で揃う形は開始不可', api.isWithinTwoMovesOfSolved(stateAfter(['R'])) === true);
check("1手で揃う形は開始不可（U'）", api.isWithinTwoMovesOfSolved(stateAfter(["U'"])) === true);
check('2手で揃う形は開始不可', api.isWithinTwoMovesOfSolved(stateAfter(['R', 'U'])) === true);
check('2手で揃う形は開始不可（逆順の組）', api.isWithinTwoMovesOfSolved(stateAfter(['F', "R'"])) === true);
check('4手の形は開始できる', api.isWithinTwoMovesOfSolved(stateAfter(['R', 'U', "R'", "U'"])) === false);
check('通常スクランブル相当の形は開始できる',
  api.isWithinTwoMovesOfSolved(stateAfter(['R', 'U2', 'F', "D'", 'L', 'B2', "R'", 'U', 'F2', 'D', 'L2', "B'", 'R', 'U', "F'", 'D2', 'L', 'B', "U'", 'R2'])) === false);

// ---------- 経路ジャーナル ----------
check('初期状態では経路不明（null）', api.getFreeStartPath() === null);

// 揃った状態から R U F と崩す（wasSolvedBefore は最初の手だけ true）
api.noteMoveForJournal('R', true);
api.noteMoveForJournal('U', false);
api.noteMoveForJournal('F', false);
const path1 = api.getFreeStartPath();
check('揃った起点からの手列が経路になる', Array.isArray(path1) && eqArr(path1, ['R', 'U', 'F']),
  path1 ? path1.join(' ') : 'null');

// その経路を揃った状態へ適用すると、今の形が再現できる（記録・リプレイの前提）
check('経路で開始時の形を再現できる', eqArr(stateAfter(path1), stateAfter(['R', 'U', 'F'])));

// FACELETS補正（揃っていない状態への同期）で経路は途切れる
cubeState.set(stateAfter(['R', 'U', 'F']));
api.noteJournalSync();
check('補正が入ると経路不明に戻る', api.getFreeStartPath() === null);

// 揃った状態への同期なら、そこが新しい起点になる（経路は空＝今が揃った状態）
engine.resetStateArray(cubeState);
api.noteJournalSync();
const path2 = api.getFreeStartPath();
check('揃った状態への同期で起点が移る', Array.isArray(path2) && path2.length === 0);

// 起点のあとの手は新しい経路になる
api.noteMoveForJournal('D', false);
check('起点後の手が新しい経路になる', eqArr(api.getFreeStartPath(), ['D']));

// ジャーナルが上限を超えたら経路不明に倒す（肥大化防止）
for (let i = 0; i < 1001; i++) api.noteMoveForJournal('U', false);
check('ジャーナル上限超過で経路不明になる', api.getFreeStartPath() === null);

// ---------- 配線（ソース確認） ----------
check('⚙メニューにスクランブル方式の行がある',
  indexSrc.includes('id="free-scramble-row"') && indexSrc.includes('id="free-scramble-select"') &&
  indexSrc.includes('スクランブル方式'));
check('インスペクション開始ボタンがある', indexSrc.includes('id="free-inspection-btn"'));
check('フリー設定は localStorage に保存される',
  cubeSrc.includes("const FREE_SCRAMBLE_KEY = 'gan_cube_free_scramble';"));
check('FREE状態への遷移がある', cubeSrc.includes("setAppState('FREE')"));
check('通常スクランブル生成はフリーモードで待機へ回る',
  cubeSrc.includes('if (freeScrambleEnabled) { enterFreeMode(); return; }'));
check('全ての手がジャーナルへ流れる',
  cubeSrc.includes('noteMoveForJournal(move, wasSolvedBefore);'));
check('FACELETS補正がジャーナルへ通知される',
  (cubeSrc.match(/noteJournalSync\(\);/g) || []).length >= 3);
check('フリーのREADYでは照合で状態遷移しない',
  cubeSrc.includes("freeScrambleEnabled && appState === 'READY'"));
check('記録に freeScramble フラグが付く',
  cubeSrc.includes('freeScramble: freeSolveActive'));
check('2手以内の注意書きは出さない（ブラックアウト方式）',
  !cubeSrc.includes('揃うまで2手以内の形からはスタートできません') &&
  cubeSrc.includes('freeInspectionBtn.disabled = !cancelMode && isWithinTwoMovesOfSolved(cubeState);'));
check('経路不明時の案内メッセージがある',
  cubeSrc.includes('開始時の形を記録できないため始められません'));
check('履歴にフリーバッジが出る',
  statsSrc.includes("item.freeScramble ? '<span class=\"free-badge\">フリー</span>'"));
check('APP_VERSION は現行版', cubeSrc.includes("const APP_VERSION = '2026.12.08.3';"));

// ---------- ボタンのブラックアウト ----------
const flatCube = cubeSrc.replace(/\r\n/g, '\n');
const btnMatch = flatCube.match(/function updateFreeInspectionBtn\(\) \{[\s\S]*?\n\}/);
check('updateFreeInspectionBtn がある', !!btnMatch);
const fakeBtn = { disabled: false };
const btnApi = new Function('applyMoveToArray', 'isCubeSolvedArray', 'cubeState', 'freeInspectionBtn',
  'let freeScrambleEnabled = true;\nlet appState = \'FREE\';\n' +
  sectionSrc.replace(/\r\n/g, '\n') + '\n' + (btnMatch ? btnMatch[0] : '') +
  '\nreturn { updateFreeInspectionBtn,' +
  ' setAppState: (v) => { appState = v; },' +
  ' setFreeSolveActive: (v) => { freeSolveActive = v; } };'
)(engine.applyMoveToArray, engine.isCubeSolvedArray, cubeState, fakeBtn);

engine.resetStateArray(cubeState);
btnApi.updateFreeInspectionBtn();
check('揃った状態ではボタンがブラックアウトする', fakeBtn.disabled === true);

cubeState.set(stateAfter(['R', 'U', 'F']));
btnApi.updateFreeInspectionBtn();
check('3手以上崩れていれば押せる', fakeBtn.disabled === false);

cubeState.set(stateAfter(['R', 'U']));
btnApi.updateFreeInspectionBtn();
check('2手で揃う形ではブラックアウトする', fakeBtn.disabled === true);

engine.resetStateArray(cubeState);
btnApi.setAppState('READY');
btnApi.setFreeSolveActive(true);
btnApi.updateFreeInspectionBtn();
check('フリーのREADY中（やめるボタン）は揃っていても押せる', fakeBtn.disabled === false);
btnApi.setFreeSolveActive(false);
btnApi.setAppState('FREE');

check('ブラックアウトの見た目（:disabled）が定義されている',
  indexSrc.includes('#free-inspection-btn:disabled'));
check('ボタンの見直しが定期的に走る',
  cubeSrc.includes('freeBtnTimerId = setInterval(updateFreeInspectionBtn, 150);'));

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
