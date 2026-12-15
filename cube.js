import { connectGanCube } from 'https://esm.sh/gan-web-bluetooth@3.0.2';

window.App = window.App || {};

// アプリのバージョン（日付＋同日内のリリース番号）。
// 更新のたびに上げ、画面上部と各ソルブの記録（appVersion）に残すことで、
// 「いま動いているのがどの版か」をスクショとバックアップの両方で
// 確認できるようにする
const APP_VERSION = '2026.12.15.1';

// DOM要素
const statusBox = document.getElementById('status-box');
const appVersionEl = document.getElementById('app-version');
if (appVersionEl) appVersionEl.textContent = `v${APP_VERSION}`;
const connectBtn = document.getElementById('connect-btn');
const quickConnectBtn = document.getElementById('quick-connect-btn');
const deviceInfoEl = document.getElementById('device-info');
const resetBtn = document.getElementById('reset-btn');
const settingsBtn = document.getElementById('settings-btn');
const settingsMenu = document.getElementById('settings-menu');
const batteryDisplayEl = document.getElementById('battery-display');
const autodisconnectSelect = document.getElementById('autodisconnect-select');
const inspectionSelect = document.getElementById('inspection-select');
const freeScrambleSelect = document.getElementById('free-scramble-select');
const freeInspectionBtn = document.getElementById('free-inspection-btn');
const tabTimerBtn = document.getElementById('tab-timer');
const tabHistoryBtn = document.getElementById('tab-history');
const tabChartBtn = document.getElementById('tab-chart');
const tabAnalysisBtn = document.getElementById('tab-analysis');
const tabMypageBtn = document.getElementById('tab-mypage');
const viewTimer = document.getElementById('view-timer');
const viewHistory = document.getElementById('view-history');
const viewChart = document.getElementById('view-chart');
const viewAnalysis = document.getElementById('view-analysis');
const viewMypage = document.getElementById('view-mypage');

const scrambleMovesEl = document.getElementById('scramble-moves');
const correctionGuideEl = document.getElementById('correction-guide');
const cubeContainer = document.getElementById('cube-container');
const cube3d = document.getElementById('cube-3d');
const cubeOrientation = document.getElementById('cube-orientation');
const turnLayer = document.getElementById('turn-layer');
const timerStateEl = document.getElementById('timer-state');
const timerDisplayEl = document.getElementById('timer-display');
const totalStatsEl = document.getElementById('total-stats');
const gestureHintEl = document.getElementById('gesture-hint');
const cfopPanelEl = document.getElementById('cfop-panel');
const replayStartBtn = document.getElementById('replay-start-btn');
const deleteLastBtn = document.getElementById('delete-last-btn');
const nextScrambleBtn = document.getElementById('next-scramble-btn');

// アプリ状態
let cubeConnection = null;
let appState = 'SCRAMBLE';
let scrambleMoves = [];
let expectedStates = [];
let scrambleIndex = 0;
let halfTurnMove = null;
let isScrambleError = false;
let recoveryGuideText = '';

// ジェスチャー操作用
let gestureMove = null;
let gestureTime = 0;
let gestureInvalid = false;

// タイマー・記録用
let startTime = 0;
let timerInterval = null;
let solveStartState = null;

// フリースクランブル用：接続後に観測した全ての手のジャーナル。
// 「最後に揃った状態だった位置」からの手列が、そのまま今の形を作る
// スクランブルになる（記録・分析・リプレイが通常と全く同じに回る）
let moveJournal = [];
let lastSolvedJournalIdx = -1; // ジャーナル上で最後に揃っていた位置
let journalBroken = true;      // FACELETS補正などで経路が途切れたら true
let freeSolveActive = false;   // フリー由来のREADY／SOLVINGか

function noteMoveForJournal(move, wasSolvedBefore) {
  if (wasSolvedBefore) {
    lastSolvedJournalIdx = moveJournal.length;
    journalBroken = false;
  }
  moveJournal.push(move);
  if (moveJournal.length > 1000) {
    moveJournal = moveJournal.slice(-500);
    lastSolvedJournalIdx = -1;
    journalBroken = true;
  }
}

// FACELETS同期で追跡状態が実状態に直されたときに呼ぶ。揃った状態への
// 同期なら経路の起点にでき、それ以外への補正は経路の途切れを意味する
function noteJournalSync() {
  if (isCubeSolvedArray(cubeState)) {
    lastSolvedJournalIdx = moveJournal.length;
    journalBroken = false;
  } else {
    journalBroken = true;
  }
}

// 今の形を作る手列（揃った状態からの手）。分からなければ null
function getFreeStartPath() {
  if (journalBroken || lastSolvedJournalIdx < 0) return null;
  return moveJournal.slice(lastSolvedJournalIdx);
}

// 揃うまで2手以内かどうか（正式なスクランブルと同様に開始不可にする）
const FREE_GUARD_MOVES = ['U', "U'", 'U2', 'D', "D'", 'D2', 'F', "F'", 'F2', 'B', "B'", 'B2', 'R', "R'", 'R2', 'L', "L'", 'L2'];
function isWithinTwoMovesOfSolved(state) {
  if (isCubeSolvedArray(state)) return true;
  for (const m1 of FREE_GUARD_MOVES) {
    const s1 = new Uint8Array(state);
    applyMoveToArray(s1, m1);
    if (isCubeSolvedArray(s1)) return true;
    for (const m2 of FREE_GUARD_MOVES) {
      const s2 = new Uint8Array(s1);
      applyMoveToArray(s2, m2);
      if (isCubeSolvedArray(s2)) return true;
    }
  }
  return false;
}

// フリー用のスクランブル短縮ソルバー（Kociemba法）。cube-solver の
// 初期化（表の生成に数秒・約24MB）と解法計算は画面の処理を止める
// ので、Web Worker（裏側の別スレッド）で回す。読み込みや初期化に
// 失敗しても、アプリは手列の簡約版でそのまま動く（フォールバック）
const FREE_SOLVER_WORKER_SRC = `
import cubeSolver from 'https://esm.sh/cube-solver@2.4.1';
let ready = false;
self.onmessage = (e) => {
  const msg = e.data || {};
  try {
    if (msg.type === 'init') {
      cubeSolver.initialize('kociemba');
      ready = true;
      self.postMessage({ type: 'ready' });
    } else if (msg.type === 'solve') {
      if (!ready) { cubeSolver.initialize('kociemba'); ready = true; }
      const solution = cubeSolver.solve(msg.scramble, 'kociemba');
      self.postMessage({ type: 'solution', id: msg.id, solution });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, message: String((err && err.message) || err) });
  }
};
`;

let freeSolverWorker = null;
let freeSolverReady = false;
let freeSolverSeq = 0;
const freeSolverPending = new Map(); // id -> resolve

function ensureFreeSolver() {
  if (freeSolverWorker || typeof Worker === 'undefined') return;
  try {
    const url = URL.createObjectURL(new Blob([FREE_SOLVER_WORKER_SRC], { type: 'text/javascript' }));
    freeSolverWorker = new Worker(url, { type: 'module' });
    URL.revokeObjectURL(url);
  } catch (e) {
    freeSolverWorker = null;
    return;
  }
  freeSolverWorker.onmessage = (e) => {
    const msg = e.data || {};
    if (msg.type === 'ready') {
      freeSolverReady = true;
    } else if (msg.type === 'solution' || msg.type === 'error') {
      const resolve = freeSolverPending.get(msg.id);
      if (resolve) {
        freeSolverPending.delete(msg.id);
        resolve(msg.type === 'solution' ? msg.solution : null);
      } else if (msg.type === 'error') {
        // 初期化の失敗：ワーカーごと畳んで簡約版運用にする
        stopFreeSolver();
      }
    }
  };
  freeSolverWorker.onerror = () => stopFreeSolver();
  freeSolverWorker.postMessage({ type: 'init' });
}

// ワーカーを終了してメモリ（表）を解放する。通常モードへ戻した
// ときと、ワーカーが落ちたときに呼ぶ
function stopFreeSolver() {
  if (freeSolverWorker) {
    try { freeSolverWorker.terminate(); } catch (e) {}
    freeSolverWorker = null;
  }
  freeSolverReady = false;
  for (const resolve of freeSolverPending.values()) resolve(null);
  freeSolverPending.clear();
}

// ワーカーへ解法を求める（未準備・失敗なら null）
function requestFreeSolution(scrambleStr) {
  if (!freeSolverWorker || !freeSolverReady) return Promise.resolve(null);
  const id = ++freeSolverSeq;
  return new Promise((resolve) => {
    freeSolverPending.set(id, resolve);
    try {
      freeSolverWorker.postMessage({ type: 'solve', id, scramble: scrambleStr });
    } catch (e) {
      freeSolverPending.delete(id);
      resolve(null);
    }
  });
}

// 手列の簡約：隣り合う同面の手をまとめる（U U' は消去、U U は U2）。
// 回転・スライス・ワイドも同じ書式なのでそのまま扱える
function simplifyMoveList(moves) {
  const quarter = (m) => m.endsWith('2') ? 2 : m.endsWith("'") ? 3 : 1;
  const toMove = (face, t) => t === 2 ? face + '2' : t === 3 ? face + "'" : face;
  let toks = moves.map((m) => ({ face: m[0], t: quarter(m) }));
  let prevLen = -1;
  while (toks.length !== prevLen) {
    prevLen = toks.length;
    const out = [];
    for (const tk of toks) {
      const last = out[out.length - 1];
      if (last && last.face === tk.face) {
        last.t = (last.t + tk.t) % 4;
        if (last.t === 0) out.pop();
      } else {
        out.push({ face: tk.face, t: tk.t });
      }
    }
    toks = out;
  }
  return toks.map((tk) => toMove(tk.face, tk.t));
}

// 手列の逆手順（「その形を作る手順」と「その形を揃える手順」の変換）
function invertMoveList(moves) {
  const inv = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    if (m.endsWith('2')) inv.push(m);
    else if (m.endsWith("'")) inv.push(m.slice(0, -1));
    else inv.push(m + "'");
  }
  return inv;
}

// その手列が「揃った状態から開始時の形を作る」か実エンジンで照合
function verifyFreeScramble(moves, startState) {
  const st = new Uint8Array(54);
  resetStateArray(st);
  for (const m of moves) applyMoveToArray(st, m);
  return statesEqual(st, startState);
}

// 記録用スクランブルの初期値：手列の簡約版（照合に失敗したら元の
// 手列）。ボタン押下時に即座に置き、ソルバーの短縮は後から差し替える
function prepareFreeScramble(pathMoves, startState) {
  const fallback = simplifyMoveList(pathMoves);
  return verifyFreeScramble(fallback, startState) ? fallback : pathMoves.slice();
}

let freeScrambleSeq = 0;
// ソルバー（ワーカー）で約22手に短縮できたら、記録用スクランブルを
// 差し替える。差し替えは「このソルブのもの」である場合だけ行う
// （やめて押し直した・ソルブが終わった後の遅い返事は捨てる）
function refineFreeScramble(fallback, startState) {
  const token = ++freeScrambleSeq;
  if (!freeSolverReady) { ensureFreeSolver(); return; }
  if (!fallback.every((m) => /^[UDFBRL][2']?$/.test(m))) return;
  requestFreeSolution(fallback.join(' ')).then((solution) => {
    if (!solution) return;
    if (token !== freeScrambleSeq || !freeSolveActive) return;
    const candidate = invertMoveList(solution.split(' ').filter(Boolean));
    if (candidate.length > 0 && candidate.length < fallback.length &&
        verifyFreeScramble(candidate, startState)) {
      scrambleMoves = candidate;
    }
  }).catch(() => {});
}
let solveTimeline = [];
let lastSolveData = null;

// 認識精度改善用（イベントのメタデータ追跡）
let lastMoveSerial = -1;      // 直近に処理したMOVEイベントのserial
let solveHadGap = false;      // ソルブ中にserialの欠落（取りこぼし）を検知したか
let solveRecoveredMoves = 0;  // 旧・FACELETS照合パッチ手数（廃止済み。記録形式の互換のため0で残す）
let lastMoveArrivalMs = 0;    // 最後の手が届いた時刻（アイドル検知用）
let lastFaceletsReqMs = 0;    // 最後にREQUEST_FACELETSを送った時刻
let lastAnimMs = 0;           // 最後に3Dアニメーションを実行した時刻
// FACELETSの「揃った」がMOVEイベントを追い越した場合の保留バッファ。
// null=非保留中。配列の間は「完成見込み」として終了を保留し、届いた手を
// ここに集める。集めた手で完成すれば記録に取り込み、完成しなければ
// （完成後の余計な手など）破棄してFACELETSの判定で終了する。
// 猶予の時計は「揃った」応答の時刻（solvedBufferAt）から数える。
// 以前は最後の手の到着時刻から数えていたため、応答時点で既に経過済みで
// 実質ほとんど待てていなかった（実測で末尾2手を取りこぼした）
let solvedBuffer = null;
let solvedBufferAt = 0;
// 「揃った」判定に付いていたserial（判定の時点でキューブが数えて
// いた手数）。記録側の lastMoveSerial がこれに追いつくまでは、まだ
// 配送中の手が残っているということなので、猶予切れでも確定を
// 待つ（上限3秒）。実測（2026-11-21、18.52秒のUa×2の回）：2回目の
// Ua約15手が配送遅延している間に判定が先に届いて確定してしまい、
// 記録から丸ごと抜け落ちた
let solvedVerdictSerial = null;

// 判定serialに記録側が追いついたか。serialは8bitで循環するので、
// 差が0=一致、129〜255=追い越した、1〜127=まだ後ろ、と読む
function isVerdictSerialCaughtUp() {
  if (solvedVerdictSerial === null || lastMoveSerial === -1) return true;
  const diff = (solvedVerdictSerial - lastMoveSerial) & 0xFF;
  return diff === 0 || diff > 128;
}

// READY確定の時点でキューブ側が数えていた手数（serial）の控え。
// スクランブル完成はFACELETS照合で先に確定することがあり、その場合、
// 完成に使った最後の手の「動いた」信号が配送遅延でREADY後に届く
// （実測：2026-11-22、21.96秒の回。スクランブル最後のF2がインスペ
// クション中に届き、タイマーが始まって記録の先頭に混入した）。
// READY中に届いた手のserialがこの控え以下なら、それは確定済みの
// 状態に既に反映されている手なので、新しい手として扱わない
let readySerial = null;

// READY中に届いた手が「反映済みの遅延配送」かどうか。
// serialは8bitで循環するので、控えとの差が0〜127なら「以下」と読む
function isStaleReadyMove(serial) {
  if (readySerial === null || typeof serial !== 'number') return false;
  return ((readySerial - serial) & 0xFF) < 128;
}

// バッファ内の手のうち、判定serial以下（＝完成より前の手）を記録へ
// 取り込む。判定より後の手（完成後の余計な手）は取り込まない。
// serialで前後を検証できない手は取り込まない（保守側：判定serialが
// 取れていない状況では、従来どおりバッファは破棄する）
function adoptBufferMovesUpToVerdict() {
  if (!solvedBuffer || solvedVerdictSerial === null) return;
  for (const b of solvedBuffer) {
    const s = b.meta && typeof b.meta.serial === 'number' ? b.meta.serial : null;
    if (s === null) continue;
    const diff = (solvedVerdictSerial - s) & 0xFF;
    if (diff >= 128) continue;
    const bElapsed = (b.nowMs - startTime) / 1000;
    solveTimeline.push({ move: b.move, time: bElapsed, timeMs: b.nowMs, ...b.meta });
  }
}

// ==========================================
// インスペクション（スクランブル完成→ソルブ開始）
// ==========================================
// スクランブルが完成した（READYに入った）時点からソルブ開始までの
// 時間を測る。制限あり（初期値）のときは15秒のカウントダウンを
// タイマー表示に出し、残り8秒で警告色、残り3秒からは毎秒ビープ、
// 0秒でタイマーを自動スタートする。制限なしでも時間は測り、
// どちらでも開始までの秒数を記録の inspectionTime に残す
const INSPECTION_LIMIT_SEC = 15;
const INSPECTION_SETTING_KEY = 'gan_cube_inspection_limit';
let inspectionLimitEnabled = true;
try { if (localStorage.getItem(INSPECTION_SETTING_KEY) === '0') inspectionLimitEnabled = false; } catch (e) {}
let readyAtMs = null;             // READYに入った時刻（インスペクション開始）
let inspectionTimerId = null;     // カウントダウン表示のinterval
let inspectionLastBeepSec = null; // 最後にビープした残り秒（同じ秒で二度鳴らさない）
let solveInspectionTime = null;   // このソルブのインスペクション秒数（記録用）

let audioCtx = null;
function ensureAudioContext() {
  try {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) {}
  return audioCtx;
}

function playBeep(freq, durationSec) {
  const ctx = ensureAudioContext();
  if (!ctx) return;
  try {
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.22, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + durationSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + durationSec + 0.05);
  } catch (e) {}
}

// READYに入った：計測を始め、制限ありならカウントダウン表示も始める
function startInspection() {
  readyAtMs = performance.now();
  solveInspectionTime = null;
  inspectionLastBeepSec = null;
  if (inspectionTimerId) { clearInterval(inspectionTimerId); inspectionTimerId = null; }
  timerDisplayEl.classList.remove('inspection-warning');
  if (!inspectionLimitEnabled) return;
  timerDisplayEl.textContent = String(INSPECTION_LIMIT_SEC);
  inspectionTimerId = setInterval(updateInspection, 100);
}

// READYを出た：カウントダウンを止める。SCRAMBLEへ戻るときは表示も戻す
function stopInspection(nextState) {
  if (inspectionTimerId) { clearInterval(inspectionTimerId); inspectionTimerId = null; }
  timerDisplayEl.classList.remove('inspection-warning');
  if (nextState === 'SCRAMBLE') timerDisplayEl.textContent = '0.00';
  readyAtMs = null;
  inspectionLastBeepSec = null;
}

function updateInspection() {
  if (appState !== 'READY' || readyAtMs === null) return;
  // リプレイ表示中は裏でソルブを始めない（閉じた次のチェックで判定する）
  if (window.App.replay && window.App.replay.isReplayOpen()) return;
  const remaining = INSPECTION_LIMIT_SEC - (performance.now() - readyAtMs) / 1000;
  if (remaining <= 0) {
    startSolveFromInspection();
    return;
  }
  const remainInt = Math.ceil(remaining);
  timerDisplayEl.textContent = String(remainInt);
  timerDisplayEl.classList.toggle('inspection-warning', remaining <= 8);
  if (remaining <= 3 && inspectionLastBeepSec !== remainInt) {
    inspectionLastBeepSec = remainInt;
    playBeep(880, 0.12);
  }
}

// カウントダウンが0になった：手が無くてもタイマーを開始する。
// ソルブ開始の初期化は、READYで最初の手が来た場合とそろえる
function startSolveFromInspection() {
  solveInspectionTime = readyAtMs !== null
    ? parseFloat(((performance.now() - readyAtMs) / 1000).toFixed(2)) : INSPECTION_LIMIT_SEC;
  solveStartState = new Uint8Array(cubeState);
  solveHadGap = false;
  solveRecoveredMoves = 0;
  solvedBuffer = null;
  solvedVerdictSerial = null;
  readySerial = null;
  lastAnimMs = 0;
  solveTimeline = [];
  setAppState('SOLVING');
  startTimer();
  playBeep(1318, 0.25);
}

// ⚙メニューでの制限の入り切り。READYの最中に切り替えたら表示も追随させる
function applyInspectionLimitSetting(enabled) {
  inspectionLimitEnabled = enabled;
  try { localStorage.setItem(INSPECTION_SETTING_KEY, enabled ? '1' : '0'); } catch (e) {}
  if (appState === 'READY' && readyAtMs !== null) {
    if (inspectionTimerId) { clearInterval(inspectionTimerId); inspectionTimerId = null; }
    timerDisplayEl.classList.remove('inspection-warning');
    inspectionLastBeepSec = null;
    if (enabled) {
      const remaining = INSPECTION_LIMIT_SEC - (performance.now() - readyAtMs) / 1000;
      timerDisplayEl.textContent = String(Math.max(0, Math.ceil(remaining)));
      inspectionTimerId = setInterval(updateInspection, 100);
    } else {
      timerDisplayEl.textContent = '0.00';
    }
  }
}

// ==========================================
// フリースクランブルモード
// ==========================================
// 好きな形からソルブを始めるモード（⚙メニューで通常と切り替え）。
// 待機状態（FREE）ではスクランブル照合をせず、画面のボタンで
// インスペクション（READY）へ入り、最初の手でタイマーが始まる
const FREE_SCRAMBLE_KEY = 'gan_cube_free_scramble';
let freeScrambleEnabled = false;
try { if (localStorage.getItem(FREE_SCRAMBLE_KEY) === '1') freeScrambleEnabled = true; } catch (e) {}

function updateFreeModeUI() {
  if (freeInspectionBtn) freeInspectionBtn.style.display = freeScrambleEnabled ? '' : 'none';
  if (nextScrambleBtn) nextScrambleBtn.style.display = freeScrambleEnabled ? 'none' : '';
}

// インスペクション開始ボタンのブラックアウト管理。揃うまで2手
// 以内の形では押せなくする（注意書きは出さない）。READY中はボタン
// が「やめる」なので常に押せる。キューブの状態は手のたびに変わる
// ので、フリーモードの間だけ短い間隔で見直す
let freeBtnTimerId = null;
function updateFreeInspectionBtn() {
  if (typeof freeInspectionBtn === 'undefined' || !freeInspectionBtn) return;
  if (!freeScrambleEnabled) return;
  const cancelMode = appState === 'READY' && freeSolveActive;
  freeInspectionBtn.disabled = !cancelMode && isWithinTwoMovesOfSolved(cubeState);
}

function startFreeBtnWatch() {
  if (freeBtnTimerId) return;
  updateFreeInspectionBtn();
  freeBtnTimerId = setInterval(updateFreeInspectionBtn, 150);
}

function stopFreeBtnWatch() {
  if (freeBtnTimerId) { clearInterval(freeBtnTimerId); freeBtnTimerId = null; }
  if (typeof freeInspectionBtn !== 'undefined' && freeInspectionBtn) {
    freeInspectionBtn.disabled = false;
  }
}

function renderFreeScramble() {
  scrambleMovesEl.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = 'フリー：好きな形から始められます';
  scrambleMovesEl.appendChild(span);
  correctionGuideEl.textContent = '';
}

// フリーの待機状態に入る（通常スクランブルの generateNewScramble に相当）
function enterFreeMode() {
  freeSolveActive = false;
  if (freeInspectionBtn) freeInspectionBtn.textContent = 'インスペクション開始';
  cfopPanelEl.style.display = 'none';
  totalStatsEl.style.display = 'none';
  replayStartBtn.style.display = 'none';
  deleteLastBtn.style.display = 'none';
  gestureHintEl.style.display = 'none';
  stopTimer();
  timerDisplayEl.textContent = '0.00';
  setAppState('FREE');
  renderFreeScramble();
  updateFreeModeUI();
  ensureFreeSolver();
  startFreeBtnWatch();
}

function applyFreeScrambleSetting(enabled) {
  freeScrambleEnabled = enabled;
  try { localStorage.setItem(FREE_SCRAMBLE_KEY, enabled ? '1' : '0'); } catch (e) {}
  updateFreeModeUI();
  if (enabled) {
    if (appState === 'SCRAMBLE' || appState === 'SOLVED' ||
        (appState === 'READY' && !freeSolveActive)) {
      enterFreeMode();
    }
  } else {
    stopFreeBtnWatch();
    stopFreeSolver();
    if (appState === 'FREE' || (appState === 'READY' && freeSolveActive)) {
      freeSolveActive = false;
      generateNewScramble();
    }
  }
}

if (typeof freeScrambleSelect !== 'undefined' && freeScrambleSelect) {
  freeScrambleSelect.value = freeScrambleEnabled ? '1' : '0';
  freeScrambleSelect.addEventListener('change', () => {
    applyFreeScrambleSetting(freeScrambleSelect.value === '1');
  });
}
const freeScrambleRow = typeof document !== 'undefined' ? document.getElementById('free-scramble-row') : null;
if (freeScrambleRow) freeScrambleRow.addEventListener('click', (e) => e.stopPropagation());

if (typeof freeInspectionBtn !== 'undefined' && freeInspectionBtn) {
  freeInspectionBtn.addEventListener('click', () => {
    if (!freeScrambleEnabled) return;
    if (appState === 'READY' && freeSolveActive) {
      // インスペクションをやめてフリーの待機に戻る
      enterFreeMode();
      return;
    }
    if (appState !== 'FREE' && appState !== 'SOLVED') return;
    if (!cubeConnection) {
      updateStatus('キューブに接続してください', 'error');
      return;
    }
    const path = getFreeStartPath();
    if (!path) {
      updateStatus('開始時の形を記録できないため始められません。一度揃えてから崩してください', 'error');
      return;
    }
    // 揃うまで2手以内の形ではボタンがブラックアウトして押せない。
    // 状態が変わった直後などのための無言の安全弁
    if (isWithinTwoMovesOfSolved(cubeState)) return;
    // 開始時の形を作る手列を、このソルブのスクランブルとして記録
    // する。まず簡約版を置いて即インスペクションに入り、ソルバー
    // （ワーカー）の短縮が届いたら差し替える（分析・リプレイ・
    // 再解析が通常ソルブと全く同じに回る）
    const startStateSnapshot = new Uint8Array(cubeState);
    scrambleMoves = prepareFreeScramble(path, startStateSnapshot);
    freeSolveActive = true;
    readySerial = lastMoveSerial >= 0 ? lastMoveSerial : null;
    freeInspectionBtn.textContent = 'やめる';
    setAppState('READY');
    refineFreeScramble(scrambleMoves, startStateSnapshot);
  });
}

// ==========================================
// タブ切り替え
// ==========================================
function switchTab(tab) {
  tabTimerBtn.classList.toggle('active', tab === 'timer');
  tabHistoryBtn.classList.toggle('active', tab === 'history');
  tabChartBtn.classList.toggle('active', tab === 'chart');
  tabAnalysisBtn.classList.toggle('active', tab === 'analysis');
  tabMypageBtn.classList.toggle('active', tab === 'mypage');
  viewTimer.classList.toggle('active', tab === 'timer');
  viewHistory.classList.toggle('active', tab === 'history');
  viewChart.classList.toggle('active', tab === 'chart');
  viewAnalysis.classList.toggle('active', tab === 'analysis');
  viewMypage.classList.toggle('active', tab === 'mypage');

  if (tab === 'history') window.App.stats.renderHistoryView();
  if (tab === 'chart') window.App.stats.renderChartView();
  if (tab === 'analysis') window.App.stats.renderAnalysisView();
  if (tab === 'mypage') window.App.stats.renderMyPageView();
}

tabTimerBtn.addEventListener('click', () => switchTab('timer'));
tabHistoryBtn.addEventListener('click', () => switchTab('history'));
tabChartBtn.addEventListener('click', () => switchTab('chart'));
tabAnalysisBtn.addEventListener('click', () => switchTab('analysis'));
tabMypageBtn.addEventListener('click', () => switchTab('mypage'));

// ==========================================
// 歯車設定メニュー（接続／状態リセット／保存／復元／再解析）
// ==========================================
function closeSettingsMenu() {
  settingsMenu.style.display = 'none';
}

settingsBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  settingsMenu.style.display = settingsMenu.style.display === 'none' ? 'flex' : 'none';
});

settingsMenu.addEventListener('click', () => {
  closeSettingsMenu();
});

document.addEventListener('click', (e) => {
  if (settingsMenu.style.display !== 'none' &&
      !settingsMenu.contains(e.target) && e.target !== settingsBtn) {
    closeSettingsMenu();
  }
});

// ==========================================
// 54ステッカー状態管理エンジン
// ==========================================
const COLORS = ['#ffffff', '#d50000', '#00c853', '#ffd600', '#ff6d00', '#2962ff'];
const FACE_NAMES = ['U', 'R', 'F', 'D', 'L', 'B'];
const OPPOSITE_FACE = [3, 4, 5, 0, 1, 2];
const ALL_MOVES = [
  'U', "U'", 'U2', 'D', "D'", 'D2',
  'R', "R'", 'R2', 'L', "L'", 'L2',
  'F', "F'", 'F2', 'B', "B'", 'B2'
];
let cubeState = new Uint8Array(54);

function resetStateArray(arr) {
  for (let f = 0; f < 6; f++) {
    for (let i = 0; i < 9; i++) {
      arr[f * 9 + i] = f;
    }
  }
}

function statesEqual(a, b) {
  for (let i = 0; i < 54; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function rotateFaceCW(s, offset) {
  const t0 = s[offset], t1 = s[offset + 1], t2 = s[offset + 2];
  const t3 = s[offset + 3], t5 = s[offset + 5];
  const t6 = s[offset + 6], t7 = s[offset + 7], t8 = s[offset + 8];
  s[offset] = t6; s[offset + 1] = t3; s[offset + 2] = t0;
  s[offset + 3] = t7;                     s[offset + 5] = t1;
  s[offset + 6] = t8; s[offset + 7] = t5; s[offset + 8] = t2;
}

function cycle4(s, a, b, c, d) {
  for (let i = 0; i < 3; i++) {
    const tmp = s[d[i]];
    s[d[i]] = s[c[i]];
    s[c[i]] = s[b[i]];
    s[b[i]] = s[a[i]];
    s[a[i]] = tmp;
  }
}

function applyMoveCW(s, face) {
  switch (face) {
    case 'U': rotateFaceCW(s, 0); cycle4(s, [18, 19, 20], [36, 37, 38], [45, 46, 47], [9, 10, 11]); break;
    case 'R': rotateFaceCW(s, 9); cycle4(s, [20, 23, 26], [2, 5, 8], [51, 48, 45], [29, 32, 35]); break;
    case 'F': rotateFaceCW(s, 18); cycle4(s, [6, 7, 8], [9, 12, 15], [29, 28, 27], [44, 41, 38]); break;
    case 'D': rotateFaceCW(s, 27); cycle4(s, [24, 25, 26], [15, 16, 17], [51, 52, 53], [42, 43, 44]); break;
    case 'L': rotateFaceCW(s, 36); cycle4(s, [18, 21, 24], [27, 30, 33], [53, 50, 47], [0, 3, 6]); break;
    case 'B': rotateFaceCW(s, 45); cycle4(s, [2, 1, 0], [36, 39, 42], [33, 34, 35], [17, 14, 11]); break;
    case 'M': cycle4(s, [1, 4, 7], [19, 22, 25], [28, 31, 34], [52, 49, 46]); break;
    case 'E': cycle4(s, [21, 22, 23], [12, 13, 14], [48, 49, 50], [39, 40, 41]); break;
    case 'S': cycle4(s, [3, 4, 5], [10, 13, 16], [32, 31, 30], [43, 40, 37]); break;
    case 'x':
      applyMoveCW(s, 'R');
      applyMoveCW(s, 'M'); applyMoveCW(s, 'M'); applyMoveCW(s, 'M');
      applyMoveCW(s, 'L'); applyMoveCW(s, 'L'); applyMoveCW(s, 'L');
      break;
    case 'y':
      applyMoveCW(s, 'U');
      rotateFaceCW(s, 27); rotateFaceCW(s, 27); rotateFaceCW(s, 27);
      cycle4(s, [21, 22, 23], [39, 40, 41], [48, 49, 50], [12, 13, 14]);
      cycle4(s, [24, 25, 26], [42, 43, 44], [51, 52, 53], [15, 16, 17]);
      break;
    case 'z':
      applyMoveCW(s, 'F');
      rotateFaceCW(s, 45); rotateFaceCW(s, 45); rotateFaceCW(s, 45);
      cycle4(s, [3, 4, 5], [10, 13, 16], [32, 31, 30], [43, 40, 37]);
      cycle4(s, [0, 1, 2], [11, 14, 17], [35, 34, 33], [42, 39, 36]);
      break;
    case 'r':
      applyMoveCW(s, 'R');
      applyMoveCW(s, 'M'); applyMoveCW(s, 'M'); applyMoveCW(s, 'M');
      break;
    case 'f':
      applyMoveCW(s, 'z');
      applyMoveCW(s, 'B');
      break;
  }
}

function applyMoveToArray(s, move) {
  const face = move[0];
  if (move.endsWith("'")) {
    applyMoveCW(s, face); applyMoveCW(s, face); applyMoveCW(s, face);
  } else if (move.endsWith("2")) {
    applyMoveCW(s, face); applyMoveCW(s, face);
  } else {
    applyMoveCW(s, face);
  }
}

function isCubeSolvedArray(s) {
  for (let f = 0; f < 6; f++) {
    const base = f * 9;
    const color = s[base];
    for (let i = 1; i < 9; i++) {
      if (s[base + i] !== color) return false;
    }
  }
  return true;
}

function isFaceletsStringSolved(facelets) {
  if (typeof facelets !== 'string' || facelets.length !== 54) return false;
  for (let f = 0; f < 6; f++) {
    const base = f * 9;
    const ch = facelets[base];
    for (let i = 1; i < 9; i++) {
      if (facelets[base + i] !== ch) return false;
    }
  }
  return true;
}

function findShortestRecovery(currentState, targetState) {
  if (statesEqual(currentState, targetState)) return [];
  const queue = [{ state: currentState, path: [], lastFace: '' }];
  const visited = new Set([currentState.join(',')]);
  let head = 0;
  while (head < queue.length) {
    const { state, path, lastFace } = queue[head++];
    if (path.length >= 3) continue;
    for (const move of ALL_MOVES) {
      const face = move[0];
      if (face === lastFace) continue;
      const nextState = new Uint8Array(state);
      applyMoveToArray(nextState, move);
      const nextPath = [...path, move];
      if (statesEqual(nextState, targetState)) return nextPath;
      if (nextPath.length < 3) {
        const key = nextState.join(',');
        if (!visited.has(key)) {
          visited.add(key);
          queue.push({ state: nextState, path: nextPath, lastFace: face });
        }
      }
    }
  }
  return null;
}

// FACELETSイベントの文字列（Kociemba表記）を内部の54ステッカー配列へ変換する
const FACELET_FACES = 'URFDLB';
function faceletsToState(facelets) {
  if (typeof facelets !== 'string' || facelets.length !== 54) return null;
  const a = new Uint8Array(54);
  for (let i = 0; i < 54; i++) {
    const v = FACELET_FACES.indexOf(facelets[i]);
    if (v < 0) return null;
    a[i] = v;
  }
  return a;
}

function getInverseMove(move) {
  if (move.endsWith("'")) return move.slice(0, -1);
  if (move.endsWith("2")) return move;
  return move + "'";
}

// 双方向BFSで currentState から targetState への最短手順を探す（最大 maxDepth 手）
// 見つからなければ null。取りこぼした手の補完用。
function findRecoveryPath(currentState, targetState, maxDepth = 6) {
  if (statesEqual(currentState, targetState)) return [];
  const keyOf = (s) => Array.from(s).join('');
  let fwd = new Map([[keyOf(currentState), { state: new Uint8Array(currentState), path: [] }]]);
  let bwd = new Map([[keyOf(targetState), { state: new Uint8Array(targetState), path: [] }]]);
  let fwdDepth = 0;
  let bwdDepth = 0;

  const expandFwd = () => {
    const next = new Map();
    for (const { state, path } of fwd.values()) {
      const lastFace = path.length > 0 ? path[path.length - 1][0] : '';
      for (const move of ALL_MOVES) {
        if (move[0] === lastFace) continue;
        const ns = new Uint8Array(state);
        applyMoveToArray(ns, move);
        const k = keyOf(ns);
        if (!next.has(k)) next.set(k, { state: ns, path: [...path, move] });
      }
    }
    fwd = next;
    fwdDepth++;
  };

  const expandBwd = () => {
    const next = new Map();
    for (const { state, path } of bwd.values()) {
      const firstFace = path.length > 0 ? path[0][0] : '';
      for (const move of ALL_MOVES) {
        if (move[0] === firstFace) continue;
        const ns = new Uint8Array(state);
        applyMoveToArray(ns, getInverseMove(move));
        const k = keyOf(ns);
        if (!next.has(k)) next.set(k, { state: ns, path: [move, ...path] });
      }
    }
    bwd = next;
    bwdDepth++;
  };

  const tryMeet = () => {
    for (const [k, f] of fwd) {
      const b = bwd.get(k);
      if (b) return [...f.path, ...b.path];
    }
    return null;
  };

  while (fwdDepth + bwdDepth < maxDepth) {
    if (fwd.size <= bwd.size) expandFwd(); else expandBwd();
    const met = tryMeet();
    if (met) return met;
    if (fwd.size === 0 || bwd.size === 0) return null;
  }
  return null;
}

// キューブ内蔵時計（cubeTimestamp）をホスト時刻（localTimestamp）へ線形フィットし、
// タイムライン各手の補正済み時刻（ms・初手を0）を返す。材料不足なら null。
// 到着がバッチ化しても、キューブ時刻ベースなら手ごとの間隔が復元できる。
function fitTimelineTimes(entries) {
  const n = entries.length;
  if (n === 0) return null;
  const cube = entries.map((e) => (typeof e.cubeTimestamp === 'number' ? e.cubeTimestamp : null));

  // cubeTimestamp の欠けを前後から線形補間する
  for (let i = 0; i < n; i++) {
    if (cube[i] !== null) continue;
    let prev = i - 1;
    while (prev >= 0 && cube[prev] === null) prev--;
    let next = i + 1;
    while (next < n && cube[next] === null) next++;
    if (prev >= 0 && next < n) {
      cube[i] = cube[prev] + (cube[next] - cube[prev]) * ((i - prev) / (next - prev));
    } else if (prev >= 0) {
      cube[i] = cube[prev] + 50 * (i - prev);
    } else if (next < n) {
      cube[i] = cube[next] - 50 * (next - i);
    }
  }
  if (cube[0] === null) return null;

  const pairs = [];
  for (let i = 0; i < n; i++) {
    if (typeof entries[i].localTimestamp === 'number') pairs.push([cube[i], entries[i].localTimestamp]);
  }
  if (pairs.length < 2) return null;

  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  const m = pairs.length;
  for (const [x, y] of pairs) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
  const denom = m * sxx - sx * sx;
  const a = Math.abs(denom) < 1e-9 ? 1 : (m * sxy - sx * sy) / denom;
  const b = (sy - a * sx) / m;
  if (!(a > 0.5 && a < 2)) return null; // 傾きが異常なら採用しない

  const base = a * cube[0] + b;
  const fitted = cube.map((c) => Math.max(0, Math.round(a * c + b - base)));
  for (let i = 1; i < n; i++) {
    if (fitted[i] < fitted[i - 1]) fitted[i] = fitted[i - 1]; // 単調性を保証
  }
  return fitted;
}

function countHTM(moves) {
  const stack = [];
  for (const m of moves) {
    if (!m) continue;
    const face = m[0];
    const amt = m.endsWith("'") ? 3 : m.endsWith("2") ? 2 : 1;
    if (stack.length > 0 && stack[stack.length - 1].face === face) {
      const combined = (stack[stack.length - 1].amt + amt) % 4;
      if (combined === 0) stack.pop();
      else stack[stack.length - 1].amt = combined;
    } else {
      stack.push({ face, amt });
    }
  }
  return stack.length;
}

function calcTPS(movesCount, timeSec) {
  if (timeSec <= 0.005) return 0;
  return parseFloat((movesCount / timeSec).toFixed(2));
}

// ==========================================
// 27キュービー 3Dパーツ回転アニメーション（インスタンス化）
// ==========================================
function createCube3DInstance(containerEl, cube3dEl, orientationEl, turnLayerEl) {
  const CUBIE_SIZE = 36;
  const cubies = [];
  let animTimeout = null;
  let rotX = -25;
  let rotY = -35;
  let isDragging = false;
  let lastX = 0;
  let lastY = 0;

  for (let x = -1; x <= 1; x++) {
    for (let y = -1; y <= 1; y++) {
      for (let z = -1; z <= 1; z++) {
        const el = document.createElement('div');
        el.className = 'cubie';
        el.style.transform = `translate3d(${x * CUBIE_SIZE}px, ${y * CUBIE_SIZE}px, ${z * CUBIE_SIZE}px)`;

        const faces = {};
        ['U', 'R', 'F', 'D', 'L', 'B'].forEach((dir) => {
          const f = document.createElement('div');
          f.className = `cubie-face cf-${dir}`;
          el.appendChild(f);
          faces[dir] = f;
        });

        orientationEl.appendChild(el);
        cubies.push({ el, x, y, z, faces });
      }
    }
  }

  function syncColors(stateArray) {
    cubies.forEach(({ x, y, z, faces }) => {
      faces.U.style.backgroundColor = y === -1 ? COLORS[stateArray[0 + (z + 1) * 3 + (x + 1)]] : '#111';
      faces.D.style.backgroundColor = y === 1 ? COLORS[stateArray[27 + (1 - z) * 3 + (x + 1)]] : '#111';
      faces.F.style.backgroundColor = z === 1 ? COLORS[stateArray[18 + (y + 1) * 3 + (x + 1)]] : '#111';
      faces.B.style.backgroundColor = z === -1 ? COLORS[stateArray[45 + (y + 1) * 3 + (1 - x)]] : '#111';
      faces.R.style.backgroundColor = x === 1 ? COLORS[stateArray[9 + (y + 1) * 3 + (1 - z)]] : '#111';
      faces.L.style.backgroundColor = x === -1 ? COLORS[stateArray[36 + (y + 1) * 3 + (z + 1)]] : '#111';
    });
  }

  function finishAnimationNow(stateArray) {
    if (animTimeout !== null) {
      clearTimeout(animTimeout);
      animTimeout = null;
    }
    turnLayerEl.style.transition = 'none';
    turnLayerEl.style.transform = 'none';
    while (turnLayerEl.firstChild) {
      orientationEl.appendChild(turnLayerEl.firstChild);
    }
    if (stateArray) syncColors(stateArray);
  }

  // 高速連打時用：アニメーションを省略し、色の同期だけをrAFで間引いて行う
  let rafSyncId = null;
  let rafSyncState = null;
  function fastSync(stateArray) {
    if (animTimeout !== null) {
      clearTimeout(animTimeout);
      animTimeout = null;
    }
    turnLayerEl.style.transition = 'none';
    turnLayerEl.style.transform = 'none';
    while (turnLayerEl.firstChild) {
      orientationEl.appendChild(turnLayerEl.firstChild);
    }
    rafSyncState = stateArray;
    if (rafSyncId === null) {
      rafSyncId = requestAnimationFrame(() => {
        rafSyncId = null;
        if (rafSyncState) syncColors(rafSyncState);
        rafSyncState = null;
      });
    }
  }

  function animateMove(move, stateArray, durationMs = 70) {
    finishAnimationNow(stateArray);
    if (!move) return;

    const face = move[0];
    const isPrime = move.endsWith("'");
    const isDouble = move.endsWith("2");
    const angle = isDouble ? 180 : (isPrime ? 90 : -90);

    let filterFn;
    let transformStr = '';

    switch (face) {
      case 'U': filterFn = (c) => c.y === -1; transformStr = `rotateY(${angle}deg)`; break;
      case 'D': filterFn = (c) => c.y === 1; transformStr = `rotateY(${-angle}deg)`; break;
      case 'R': filterFn = (c) => c.x === 1; transformStr = `rotateX(${-angle}deg)`; break;
      case 'L': filterFn = (c) => c.x === -1; transformStr = `rotateX(${angle}deg)`; break;
      case 'F': filterFn = (c) => c.z === 1; transformStr = `rotateZ(${-angle}deg)`; break;
      case 'B': filterFn = (c) => c.z === -1; transformStr = `rotateZ(${angle}deg)`; break;
      case 'M': filterFn = (c) => c.x === 0; transformStr = `rotateX(${angle}deg)`; break;
      case 'E': filterFn = (c) => c.y === 0; transformStr = `rotateY(${-angle}deg)`; break;
      case 'S': filterFn = (c) => c.z === 0; transformStr = `rotateZ(${-angle}deg)`; break;
      default: return;
    }

    cubies.filter(filterFn).forEach((c) => turnLayerEl.appendChild(c.el));
    void turnLayerEl.offsetWidth;
    turnLayerEl.style.transition = `transform ${durationMs}ms ease-out`;
    turnLayerEl.style.transform = transformStr;

    animTimeout = setTimeout(() => {
      finishAnimationNow(stateArray);
    }, durationMs + 5);
  }

  function resetAngle() {
    rotX = -25;
    rotY = -35;
    cube3dEl.style.transform = `rotateX(${rotX}deg) rotateY(${rotY}deg)`;
  }

  function setCrossOrientation(crossFace) {
    let transform = 'none';
    switch (crossFace) {
      case 'U': transform = 'rotateX(180deg)'; break;
      case 'F': transform = 'rotateX(-90deg)'; break;
      case 'B': transform = 'rotateX(90deg)'; break;
      case 'R': transform = 'rotateZ(90deg)'; break;
      case 'L': transform = 'rotateZ(-90deg)'; break;
      case 'D': default: transform = 'none'; break;
    }
    orientationEl.style.transform = transform;
    resetAngle();
  }

  containerEl.addEventListener('pointerdown', (e) => {
    isDragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
  });

  window.addEventListener('pointermove', (e) => {
    if (!isDragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    rotY += dx * 0.6;
    rotX -= dy * 0.6;
    cube3dEl.style.transform = `rotateX(${rotX}deg) rotateY(${rotY}deg)`;
    lastX = e.clientX;
    lastY = e.clientY;
  });

  window.addEventListener('pointerup', () => {
    isDragging = false;
  });

  return {
    syncColors,
    finishAnimationNow,
    fastSync,
    animateMove,
    resetAngle,
    setCrossOrientation
  };
}

const timerCube3D = createCube3DInstance(cubeContainer, cube3d, cubeOrientation, turnLayer);

// ==========================================
// メインロジック
// ==========================================
function resetCubeState() {
  resetStateArray(cubeState);
  timerCube3D.finishAnimationNow(cubeState);
  timerCube3D.resetAngle();
}

function generateNewScramble(keepMoves = false) {
  // フリーモード中は通常スクランブルを作らず、フリーの待機へ戻る
  if (freeScrambleEnabled) { enterFreeMode(); return; }
  // keepMoves=true のときは表示中のスクランブルをそのままに、現在の
  // cubeState を起点として期待状態列だけを作り直す（状態リセット用）
  if (!keepMoves || !scrambleMoves || scrambleMoves.length === 0) {
    const faces = ['U', 'D', 'L', 'R', 'F', 'B'];
    const modifiers = ['', "'", '2'];
    const axis = { U: 0, D: 0, L: 1, R: 1, F: 2, B: 2 };

    const moves = [];
    let lastFace = '';
    let secondLastFace = '';

    while (moves.length < 20) {
      const face = faces[Math.floor(Math.random() * faces.length)];
      if (face === lastFace) continue;
      if (secondLastFace && axis[face] === axis[lastFace] && face === secondLastFace) continue;

      const mod = modifiers[Math.floor(Math.random() * modifiers.length)];
      moves.push(face + mod);
      secondLastFace = lastFace;
      lastFace = face;
    }

    scrambleMoves = moves;
  }
  scrambleIndex = 0;
  halfTurnMove = null;
  isScrambleError = false;
  recoveryGuideText = '';
  readySerial = null;
  solveHadGap = false;
  solveRecoveredMoves = 0;

  gestureMove = null;
  gestureInvalid = false;

  expectedStates = [new Uint8Array(cubeState)];
  let simState = new Uint8Array(cubeState);
  for (const m of scrambleMoves) {
    applyMoveToArray(simState, m);
    expectedStates.push(new Uint8Array(simState));
  }

  cfopPanelEl.style.display = 'none';
  totalStatsEl.style.display = 'none';
  replayStartBtn.style.display = 'none';
  deleteLastBtn.style.display = 'none';
  gestureHintEl.style.display = 'none';
  setAppState('SCRAMBLE');
  stopTimer();
  timerDisplayEl.textContent = '0.00';
  renderScramble();
}

function renderScramble() {
  scrambleMovesEl.innerHTML = '';
  scrambleMoves.forEach((move, idx) => {
    const span = document.createElement('span');
    span.className = 's-move';
    span.textContent = move;
    if (idx < scrambleIndex) {
      span.classList.add('done');
    } else if (idx === scrambleIndex && !isScrambleError) {
      span.classList.add('current');
    }
    scrambleMovesEl.appendChild(span);
  });

  correctionGuideEl.textContent = isScrambleError ? recoveryGuideText : '';
}

function setAppState(newState) {
  const prevState = appState;
  appState = newState;
  timerStateEl.textContent = newState;
  timerStateEl.className = '';
  if (newState === 'READY') timerStateEl.classList.add('state-ready');
  if (newState === 'SOLVING') timerStateEl.classList.add('state-solving');
  if (newState === 'SOLVED') timerStateEl.classList.add('state-solved');
  // インスペクションの計測はREADYの出入りで開始・停止する
  if (newState === 'READY' && prevState !== 'READY') startInspection();
  else if (newState !== 'READY' && prevState === 'READY') stopInspection(newState);
}

function startTimer() {
  startTime = performance.now();
  timerInterval = setInterval(() => {
    const elapsed = (performance.now() - startTime) / 1000;
    timerDisplayEl.textContent = elapsed.toFixed(2);
  }, 10);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

// 3D表示：ソルブ中の高速連打ではアニメーションを省略して色同期だけにする
function renderMove(move) {
  const now = performance.now();
  if (appState === 'SOLVING' && now - lastAnimMs < 80) {
    timerCube3D.fastSync(cubeState);
  } else {
    lastAnimMs = now;
    timerCube3D.animateMove(move, cubeState);
  }
}

function handleMove(move, ev) {
  if (window.App.replay.isReplayOpen()) return;

  const nowMs = performance.now();
  const wasSolvedBefore = isCubeSolvedArray(cubeState);
  noteMoveForJournal(move, wasSolvedBefore);
  lastMoveArrivalMs = nowMs;

  // イベントのメタデータ（キューブ時刻・serial）を取り込む
  const meta = {
    cubeTimestamp: ev && typeof ev.cubeTimestamp === 'number' ? ev.cubeTimestamp : null,
    localTimestamp: ev && typeof ev.localTimestamp === 'number' ? ev.localTimestamp : null,
    serial: ev && typeof ev.serial === 'number' ? ev.serial : null
  };
  if (meta.serial !== null) {
    if (lastMoveSerial !== -1 && appState === 'SOLVING' &&
        meta.serial !== ((lastMoveSerial + 1) & 0xFF)) {
      solveHadGap = true; // MOVEのserialが飛んだ＝ライブラリ側でも復元しきれなかった手がある
    }
    lastMoveSerial = meta.serial;
  }

  if (appState === 'READY') {
    // 反映済みの手の遅延配送ではソルブを始めない（タイマーも記録も
    // 状態も触らない）。READY確定後に物理的に回した手はserialが
    // 控えより進んでいるので、通常どおりここを通って開始する
    if (isStaleReadyMove(meta.serial)) return;
    solveInspectionTime = readyAtMs !== null
      ? parseFloat(((nowMs - readyAtMs) / 1000).toFixed(2)) : null;
    solveStartState = new Uint8Array(cubeState);
    solveHadGap = false;
    solveRecoveredMoves = 0;
    solvedBuffer = null;
    solvedVerdictSerial = null;
    readySerial = null;
    lastAnimMs = 0;
    applyMoveToArray(cubeState, move);
    solveTimeline = [{ move, time: 0, timeMs: nowMs, ...meta }];
    setAppState('SOLVING');
    startTimer();
    checkSolved();
    renderMove(move);
    return;
  }

  applyMoveToArray(cubeState, move);

  if (appState === 'SOLVED') {
    renderMove(move);

    if (gestureMove === null) {
      if (wasSolvedBefore && !gestureInvalid) {
        gestureMove = move;
        gestureTime = nowMs;
      }
    } else {
      const elapsed = nowMs - gestureTime;
      if (!gestureInvalid && elapsed <= 2000 && move === getInverseMove(gestureMove)) {
        gestureMove = null;
        generateNewScramble();
        return;
      } else {
        gestureMove = null;
        gestureInvalid = true;
      }
    }

    if (isCubeSolvedArray(cubeState)) {
      gestureInvalid = false;
    }
    return;
  }

  if (appState === 'SOLVING') {
    if (solvedBuffer !== null) {
      // 「揃った」信号に追い越された可能性のある手：まず保留バッファへ。
      // cubeState には既に適用済みなので、完成したかどうかで振り分ける
      solvedBuffer.push({ move, nowMs, meta });
      if (isCubeSolvedArray(cubeState)) {
        // 遅れて届いた手で完成した：バッファを正規の記録として取り込む
        for (const b of solvedBuffer) {
          const bElapsed = (b.nowMs - startTime) / 1000;
          solveTimeline.push({ move: b.move, time: bElapsed, timeMs: b.nowMs, ...b.meta });
        }
        solvedBuffer = null;
        solvedVerdictSerial = null;
        checkSolved();
      } else if (solvedBuffer.length >= 12) {
        // 完成しない手が続く場合は完成後の余計な手とみなし、破棄して
        // FACELETSの「揃った」判定で終了する。ただし判定serialに
        // 追いついていない間は、完成前の手がまだ配送中の可能性が
        // 高いので見切らず、バッファを続ける（見切りはポーリング側の
        // 上限3秒に任せる）。見切るときは、判定までの手を記録へ
        // 取り込んでから終了する
        if (isVerdictSerialCaughtUp()) {
          adoptBufferMovesUpToVerdict();
          solvedBuffer = null;
          const fallbackTime = parseFloat(((nowMs - startTime) / 1000).toFixed(2));
          finalizeSolve(fallbackTime, true);
        }
      }
    } else {
      const elapsed = (nowMs - startTime) / 1000;
      solveTimeline.push({ move, time: elapsed, timeMs: nowMs, ...meta });
      checkSolved();
    }
  } else if (appState === 'SCRAMBLE') {
    let matchedIdx = -1;
    for (let i = expectedStates.length - 1; i >= 0; i--) {
      if (statesEqual(cubeState, expectedStates[i])) {
        matchedIdx = i;
        break;
      }
    }

    if (matchedIdx !== -1) {
      scrambleIndex = matchedIdx;
      halfTurnMove = null;
      isScrambleError = false;
      recoveryGuideText = '';
      if (scrambleIndex >= scrambleMoves.length) {
        readySerial = lastMoveSerial >= 0 ? lastMoveSerial : null;
        setAppState('READY');
      }
    } else {
      const expectedMove = scrambleMoves[scrambleIndex];
      if (!isScrambleError && expectedMove && expectedMove.endsWith('2') && halfTurnMove === null && (move === expectedMove[0] || move === expectedMove[0] + "'")) {
        halfTurnMove = move;
      } else {
        halfTurnMove = null;
        isScrambleError = true;
        const path = findShortestRecovery(cubeState, expectedStates[scrambleIndex]);
        if (path && path.length > 0) {
          recoveryGuideText = `間違い！戻してください → ${path.join(' ')}`;
        } else {
          recoveryGuideText = '大きくズレました（状態リセット推奨）';
        }
      }
    }
    renderScramble();
  }

  renderMove(move);
}

function finalizeSolve(fallbackTimeSec, fromVerdict = false) {
  stopTimer();
  solvedBuffer = null;
  solvedBufferAt = 0;
  solvedVerdictSerial = null;
  // 完成したので、フリー用の経路の起点はここ（ジャーナルの末尾）に移る
  lastSolvedJournalIdx = moveJournal.length;
  journalBroken = false;
  // FACELETSの「揃った」判定で終了する回（猶予切れ／12手見切りの両方）は、
  // 遅れて届いた手の一部が適用済みだったり未着だったりして、追跡状態
  // （cubeState）が実物（揃っている）からズレたまま残る。3D表示が崩れた
  // ままになり、次のスクランブルの照合や戻すジェスチャーも壊れるため、
  // 実物の実測である判定に合わせて追跡状態を揃った状態に直してから
  // 終了する。記録（solveTimeline）には触らない
  if (fromVerdict && !isCubeSolvedArray(cubeState)) {
    resetStateArray(cubeState);
    timerCube3D.finishAnimationNow(cubeState);
  }
  setAppState('SOLVED');

  gestureMove = null;
  gestureInvalid = false;
  gestureHintEl.style.display = 'block';

  // キューブ内蔵時計でタイムラインの時刻を再構築する（到着バッチ化の影響を受けない）
  const fittedMs = fitTimelineTimes(solveTimeline);
  const t0 = solveTimeline.length > 0 ? solveTimeline[0].timeMs : 0;
  // 記録の0点は「タイマーが始まった時刻」に合わせる。通常は最初の手と
  // ほぼ同時だが、インスペクションの自動スタートでは最初の手までに
  // 空きができるので、その分を先頭に足して時計どおりの記録にする
  const startOffsetMs = solveTimeline.length > 0 ? Math.max(0, Math.round(t0 - startTime)) : 0;
  const rawMovesSnapshot = solveTimeline.map((s, i) => {
    const relMs = (fittedMs ? fittedMs[i] : Math.round(s.timeMs - t0)) + startOffsetMs;
    const entry = {
      move: s.move,
      time: parseFloat((relMs / 1000).toFixed(3)),
      timeMs: relMs,
      cubeTimestamp: typeof s.cubeTimestamp === 'number' ? s.cubeTimestamp : null,
      localTimestamp: typeof s.localTimestamp === 'number' ? s.localTimestamp : null,
      serial: typeof s.serial === 'number' ? s.serial : null,
      arrivalTimeMs: s.timeMs
    };
    if (s.recovered) entry.recovered = true;
    return entry;
  });

  const { postProcessSolve } = window.App.cfop;
  const result = postProcessSolve(rawMovesSnapshot, solveStartState, fallbackTimeSec);

  timerDisplayEl.textContent = result.trueTime.toFixed(2);

  const cleanedMoves = result.cleanedTimeline.map((s) => s.move);
  lastSolveData = window.App.stats.saveSolve(
    result.trueTime,
    scrambleMoves.join(' '),
    cleanedMoves,
    result.cleanedTimeline,
    result.cfop,
    rawMovesSnapshot,
    { hadMoveGap: solveHadGap, recoveredMoves: solveRecoveredMoves, sliceFusions: result.sliceFusions, tailRecoveredMoves: result.tailRecoveredMoves || 0, inspectionTime: solveInspectionTime, freeScramble: freeSolveActive }
  );

  if (freeSolveActive) {
    freeSolveActive = false;
    if (freeInspectionBtn) freeInspectionBtn.textContent = 'インスペクション開始';
  }

  // 記録された手を再生しても完成しない場合は、誤った分割を出さず「分析不可」と表示する
  if (lastSolveData && lastSolveData.isSolvedComplete === false) {
    window.App.cfop.renderAnalysisUnavailable();
  } else {
    window.App.cfop.renderCFOP(result.cfop);
  }

  replayStartBtn.style.display = 'block';
  deleteLastBtn.style.display = 'block';
}

function checkSolved() {
  if (isCubeSolvedArray(cubeState)) {
    const fallbackTime = parseFloat(((performance.now() - startTime) / 1000).toFixed(2));
    finalizeSolve(fallbackTime);
  }
}

// FACELETSイベントによる状態照合：取りこぼした手の検知
// ※ソルブ中のズレを検知しても、記録（solveTimeline）へは絶対に手を
// 書き込まない。以前はBFSで求めたパッチ手を挿入していたが、古い・
// ズレたFACELETSをもとに計算すると実在しない手が記録に入り、その
// ソルブが丸ごと分析不可になる事故が多発した（2026-11-19の実測で、
// パッチが発動した記録は全て分析不可だった）。ここでは表示用の状態
// だけを実状態に同期し、ズレがあった事実を solveHadGap に残す。
// 欠けた手の扱いは解析側（末尾補完・分析不可表示）に任せる。
function handleFaceletsEvent(event) {
  const realState = faceletsToState(event.facelets);
  if (!realState) return;

  if (appState === 'SOLVING') {
    if (isFaceletsStringSolved(event.facelets)) {
      // 「揃った」信号が最後の数手の「動いた」信号を追い越すことがある
      // （実測：末尾3手が未記録のまま終了した）。即終了せず保留バッファを
      // 開き、遅れて届く手を待つ。手で完成すればそちらで終了し、手が
      // 来なければアイドル検知側がこの判定で終了させる
      if (solvedBuffer === null) {
        solvedBuffer = [];
        solvedBufferAt = performance.now();
      }
      // 判定の時点でキューブが数えていた手数を覚える。以後の確定は
      // 記録側の手数がこれに追いついてから（配送中の手の取り込み待ち）
      if (typeof event.serial === 'number') solvedVerdictSerial = event.serial;
      return;
    }
    // 保留中は照合しない（届きつつある手と二重にずれるのを避ける）
    if (solvedBuffer !== null) return;
    if (statesEqual(realState, cubeState)) return;

    // まだ届いていない手が混ざっている可能性がある間は判定しない
    // （serialが一致している＝同じ状態のはず、または手の流れが止まって落ち着いた場合のみ）
    const serialSynced = typeof event.serial !== 'number' || lastMoveSerial === -1 ||
      ((event.serial - lastMoveSerial) & 0xFF) === 0;
    const settled = performance.now() - lastMoveArrivalMs > 250;
    if (!serialSynced && !settled) return;

    // ズレを検知：記録には触らず、表示状態だけ実状態に同期する
    solveHadGap = true;
    cubeState.set(realState);
    noteJournalSync();
    if (typeof event.serial === 'number') lastMoveSerial = event.serial;
    timerCube3D.finishAnimationNow(cubeState);
  } else if (appState === 'SOLVED') {
    // ソルブ後は記録を取っていないので、整合性チェックなしで表示を
    // 実物に合わせる（スライスを面ペアとして適用したことによる表示の
    // ズレもここで直る）。回している最中に届いた古い応答で上書き
    // しないよう、手が止まっているときだけ反映する
    if (performance.now() - lastMoveArrivalMs > 150 && !statesEqual(realState, cubeState)) {
      cubeState.set(realState);
      noteJournalSync();
      timerCube3D.finishAnimationNow(cubeState);
    }
  } else if (freeScrambleEnabled && appState === 'READY') {
    // フリーのインスペクション中は照合で状態遷移させない（表示の同期のみ）
    if (!statesEqual(realState, cubeState)) {
      cubeState.set(realState);
      timerCube3D.finishAnimationNow(cubeState);
    }
  } else if (appState === 'FREE') {
    // フリー待機中も、手が止まっているときは実状態へ同期する
    // （取りこぼしの検知と、経路の起点・2手判定の正確さのため）
    if (performance.now() - lastMoveArrivalMs > 150 && !statesEqual(realState, cubeState)) {
      cubeState.set(realState);
      noteJournalSync();
      timerCube3D.finishAnimationNow(cubeState);
    }
  } else if (appState === 'SCRAMBLE' || appState === 'READY') {
    // スクランブル中に手が欠けていた場合は、実状態に同期して照合し直す
    if (!statesEqual(realState, cubeState)) {
      cubeState.set(realState);
      noteJournalSync();
      let matchedIdx = -1;
      for (let i = expectedStates.length - 1; i >= 0; i--) {
        if (statesEqual(cubeState, expectedStates[i])) { matchedIdx = i; break; }
      }
      if (matchedIdx !== -1) {
        scrambleIndex = matchedIdx;
        halfTurnMove = null;
        isScrambleError = false;
        recoveryGuideText = '';
        if (scrambleIndex >= scrambleMoves.length) {
          // このFACELETSが映している状態までにキューブが数えた手数を
          // 控える。以後READY中にserialがこれ以下の手が届いても、
          // 既にこの状態へ反映済みなのでソルブ開始に使わない
          readySerial = typeof event.serial === 'number' ? event.serial
            : (lastMoveSerial >= 0 ? lastMoveSerial : null);
          setAppState('READY');
        }
        else if (appState === 'READY') { readySerial = null; setAppState('SCRAMBLE'); }
        renderScramble();
      }
      // 照合に一致しなくても、表示は実物に合わせておく
      timerCube3D.finishAnimationNow(cubeState);
    }
  }
}

resetBtn.addEventListener('click', async () => {
  // 状態リセットは毎回、アプリ側とキューブ側の両方を行う。
  // アプリ側だけ戻しても、キューブ内部の追跡が実物からずれている場合
  // （例：接続が切れている間の取りこぼしで D2 B' 分ずれた状態）は、
  // 直後のFACELETS同期でキューブ側の申告に上書きされて直らないため。
  // キューブ側リセット（REQUEST_RESET）はキューブ内部の状態を
  // 「揃った状態」に初期化するコマンドで、実物が揃っている前提で使う。
  // 未接続時はアプリ側だけをリセットする
  if (cubeConnection) {
    try { await cubeConnection.sendCubeCommand({ type: 'REQUEST_RESET' }); } catch (e) {}
  }
  lastMoveSerial = -1;
  lastMoveArrivalMs = performance.now();
  solvedBuffer = null;
  solvedBufferAt = 0;
  solvedVerdictSerial = null;
  readySerial = null;
  resetCubeState();
  moveJournal = [];
  lastSolvedJournalIdx = 0;
  journalBroken = false;
  // 表示中のスクランブルは変えず、揃った状態を起点に照合を作り直す
  generateNewScramble(true);
});

nextScrambleBtn.addEventListener('click', () => {
  generateNewScramble();
});

replayStartBtn.addEventListener('click', () => {
  if (lastSolveData) window.App.replay.startReplay(lastSolveData, 'timer');
});

deleteLastBtn.addEventListener('click', () => {
  if (!lastSolveData) return;
  if (confirm('直前の記録を削除します。よろしいですか？')) {
    const updated = window.App.stats.getHistory().filter((h) => h.id !== lastSolveData.id);
    window.App.stats.saveHistoryWithCleanup(updated);
    lastSolveData = null;
    generateNewScramble();
  }
});

function updateStatus(text, type) {
  statusBox.textContent = text;
  statusBox.className = `status-badge status-${type}`;
}

// ==========================================
// 電池残量の表示と、無操作での自動切断
// ==========================================
// 自動切断までの時間（分）。0=しない。⚙メニューの選択をlocalStorageに保存する
const AUTODISCONNECT_KEY = 'gan_cube_autodisconnect_min';
let autoDisconnectMin = 5;
try {
  const savedMin = parseInt(localStorage.getItem(AUTODISCONNECT_KEY), 10);
  if ([0, 3, 5, 10, 15].includes(savedMin)) autoDisconnectMin = savedMin;
} catch (e) {}
if (autodisconnectSelect) {
  autodisconnectSelect.value = String(autoDisconnectMin);
  autodisconnectSelect.addEventListener('change', () => {
    autoDisconnectMin = parseInt(autodisconnectSelect.value, 10) || 0;
    try { localStorage.setItem(AUTODISCONNECT_KEY, String(autoDisconnectMin)); } catch (e) {}
  });
}
// 設定行をタップしてもメニューが閉じないようにする（選択肢が選べなくなるため）
const autodisconnectRow = document.getElementById('autodisconnect-row');
if (autodisconnectRow) autodisconnectRow.addEventListener('click', (e) => e.stopPropagation());

// インスペクションタイム制限の入り切り（⚙メニュー）。既定はあり（15秒）。
// 選択は localStorage に保存し、実際の開始・停止は applyInspectionLimitSetting が行う
if (inspectionSelect) {
  inspectionSelect.value = inspectionLimitEnabled ? '1' : '0';
  inspectionSelect.addEventListener('change', () => {
    applyInspectionLimitSetting(inspectionSelect.value !== '0');
  });
}
const inspectionRow = document.getElementById('inspection-row');
if (inspectionRow) inspectionRow.addEventListener('click', (e) => e.stopPropagation());
// 音声はユーザー操作のついでに初期化しておく（ブラウザの自動再生制限対策）
document.addEventListener('pointerdown', () => ensureAudioContext());

let lastBatteryReqMs = 0;       // 最後にREQUEST_BATTERYを送った時刻
let autoDisconnectNotice = null; // 自動切断の理由文。切断イベント側の表示に使う

function hideBattery() {
  if (batteryDisplayEl) batteryDisplayEl.style.display = 'none';
}

// 能動的な切断（自動切断用）。reason は自動切断の理由文（手動相当は null）。
// 手動切断は接続ボタンの処理が従来どおり行う
async function disconnectCube(reason) {
  if (!cubeConnection) return;
  if (reason) autoDisconnectNotice = reason;
  const conn = cubeConnection;
  cubeConnection = null;
  try { await conn.disconnect(); } catch (e) {}
  updateStatus(reason || '未接続', 'disconnected');
  connectBtn.textContent = '接続';
  connectBtn.classList.remove('btn-disconnect');
  if (quickConnectBtn) quickConnectBtn.disabled = false;
  hideDeviceInfo();
  hideBattery();
  window.App.stats.checkBackupReminder();
}

// キューブのMACアドレスまわり。暗号鍵の生成にMACが必要で、ライブラリは
// 通常、キューブのアドバタイズ電波から自動で読み取る。読み取りに対応
// していないブラウザ／端末では「Unable to determine cube MAC address」
// になるため、(1) この端末に覚えたMACを返す、(2) 自動で分からなかった
// ときだけ手入力してもらう、の2段構えをライブラリへ渡す
// （macAddressProvider。ライブラリは最初に promptUser=false で呼び、
// 電波からの読み取りも失敗した場合に promptUser=true で呼び直す）。
const MAC_STORAGE_PREFIX = 'gan_cube_mac_';

function normalizeMacAddress(input) {
  if (typeof input !== 'string') return null;
  const hex = input.replace(/[^0-9A-Fa-f]/g, '');
  if (hex.length !== 12) return null;
  return hex.toUpperCase().match(/.{2}/g).join(':');
}

async function cubeMacAddressProvider(device, promptUser) {
  const name = (device && device.name) || '';
  const key = MAC_STORAGE_PREFIX + name;
  try {
    const stored = localStorage.getItem(key);
    if (stored) return stored;
  } catch (e) {}
  if (!promptUser) return null;
  const input = window.prompt(
    'キューブのMACアドレスが自動で分かりませんでした。\n' +
    'MACアドレスを入力すると接続できます（例: 12:34:56:78:9A:BC）。\n' +
    '他の端末で接続できる場合は、その端末の⚙メニュー末尾に表示されます。'
  );
  const mac = normalizeMacAddress(input);
  if (mac) {
    try { localStorage.setItem(key, mac); } catch (e) {}
    return mac;
  }
  return null;
}

// クイック接続の試行用プロバイダ。MAC が分からなくても手入力は求めず
// null を返して失敗扱いにし、次の候補へ進ませる（手元にない個体で
// 入力欄が開く事故を防ぐ）
async function cubeMacAddressProviderNoPrompt(device) {
  return cubeMacAddressProvider(device, false);
}

function hideDeviceInfo() {
  if (deviceInfoEl) deviceInfoEl.style.display = 'none';
}

// 接続が確立したら、MACをこの端末に覚え、⚙メニュー末尾に表示する
// （他の端末で手入力が必要になったとき、ここを見て写せるように）
function updateDeviceInfo() {
  if (!cubeConnection) return;
  const name = cubeConnection.deviceName || '';
  const mac = cubeConnection.deviceMAC;
  const hasMac = !!mac && mac !== '00:00:00:00:00:00';
  if (hasMac && name) {
    try { localStorage.setItem(MAC_STORAGE_PREFIX + name, mac); } catch (e) {}
  }
  if (deviceInfoEl) {
    deviceInfoEl.textContent = hasMac ? `接続中: ${name} ／ MAC: ${mac}` : `接続中: ${name}`;
    deviceInfoEl.style.display = '';
  }
}

// 接続が確立した後の共通処理（通常接続・クイック接続の両方から使う）
function attachCubeConnection() {
  // 接続時点の形は作り方が分からないので、フリー用の経路は「不明」から
  // 始める（揃った状態を一度観測すればそこが起点になる）
  moveJournal = [];
  if (isCubeSolvedArray(cubeState)) {
    lastSolvedJournalIdx = 0;
    journalBroken = false;
  } else {
    lastSolvedJournalIdx = -1;
    journalBroken = true;
  }
  updateStatus(`接続済: ${cubeConnection.deviceName || 'GAN'}`, 'connected');
  connectBtn.textContent = '切断';
  connectBtn.classList.add('btn-disconnect');
  connectBtn.disabled = false;
  if (quickConnectBtn) quickConnectBtn.disabled = true;

  lastMoveSerial = -1;
  lastMoveArrivalMs = performance.now();
  cubeConnection.events$.subscribe((event) => {
    if (event.type === 'MOVE') {
      handleMove(event.move, event);
    } else if (event.type === 'FACELETS') {
      handleFaceletsEvent(event);
    } else if (event.type === 'BATTERY') {
      if (batteryDisplayEl) {
        batteryDisplayEl.textContent = `🔋${event.batteryLevel}%`;
        batteryDisplayEl.style.display = '';
      }
    } else if (event.type === 'DISCONNECT') {
      cubeConnection = null;
      lastMoveSerial = -1;
      updateStatus(autoDisconnectNotice || '切断されました', 'disconnected');
      autoDisconnectNotice = null;
      connectBtn.textContent = '接続';
      connectBtn.classList.remove('btn-disconnect');
      if (quickConnectBtn) quickConnectBtn.disabled = false;
      hideDeviceInfo();
      hideBattery();
      window.App.stats.checkBackupReminder();
    }
  });
  cubeConnection.sendCubeCommand({ type: 'REQUEST_BATTERY' }).catch(() => {});
  lastBatteryReqMs = performance.now();
  updateDeviceInfo();
}

connectBtn.addEventListener('click', async () => {
  if (cubeConnection) {
    try { await cubeConnection.disconnect(); } catch (e) {}
    cubeConnection = null;
    updateStatus('未接続', 'disconnected');
    connectBtn.textContent = '接続';
    connectBtn.classList.remove('btn-disconnect');
    if (quickConnectBtn) quickConnectBtn.disabled = false;
    hideDeviceInfo();
    hideBattery();
    window.App.stats.checkBackupReminder();
    return;
  }

  if (!navigator.bluetooth) {
    updateStatus('Web Bluetooth非対応', 'error');
    return;
  }

  try {
    await window.App.stats.whenStorageReady();
    updateStatus('接続中...', 'connecting');
    connectBtn.disabled = true;
    if (quickConnectBtn) quickConnectBtn.disabled = true;

    cubeConnection = await connectGanCube(cubeMacAddressProvider);
    attachCubeConnection();
  } catch (err) {
    cubeConnection = null;
    updateStatus(`エラー: ${err.message || err}`, 'error');
    connectBtn.textContent = '接続';
    connectBtn.classList.remove('btn-disconnect');
    connectBtn.disabled = false;
    if (quickConnectBtn) quickConnectBtn.disabled = false;
  }
});

// クイック接続:過去に通常接続で許可したキューブへ、ブラウザの
// デバイス選択ダイアログを出さずに直接つなぐ。人混みではダイアログ
// 側のスキャン一覧が極端に重くなるため、それを丸ごと飛ばすのが目的。
// ライブラリの connectGanCube は内部で navigator.bluetooth
// .requestDevice() を呼ぶので、その呼び出しの間だけ requestDevice を
// 「許可済みデバイスを返す関数」に差し替えて流用する。MACアドレスの
// 取得（watchAdvertisements）もデバイスに対して動くため、通常接続と
// 同じ経路で接続が完了する。差し替えは接続試行の間だけ有効で、
// 終わったら必ず元に戻す（delete で標準のメソッドを再び見せる）。
// クイック接続の前に、そのキューブの電波を短時間スキャンして「近くに
// いる」ことを Chrome に認識させる。ページを開いた直後は、許可済みでも
// Chrome がまだ電波を見ていないため、直接つなぐと
// 「Bluetooth Device is no longer in range」になる（通常接続のダイアログは
// 開くときにスキャンするので、その後はクイック接続も使える、という挙動）。
// 電波を捕まえたら true、タイムアウトや未対応なら false を返す
// （false でも接続自体は試す。未対応環境では従来どおりになる）
async function primeDeviceAvailability(device, timeoutMs = 5000) {
  if (!device || typeof device.watchAdvertisements !== 'function') return false;
  const seen = new Promise((resolve) => {
    const onAdv = () => { cleanup(); resolve(true); };
    const timer = setTimeout(() => { cleanup(); resolve(false); }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      try { device.removeEventListener('advertisementreceived', onAdv); } catch (e) {}
    };
    device.addEventListener('advertisementreceived', onAdv);
  });
  try { await device.watchAdvertisements(); } catch (e) { return false; }
  const ok = await seen;
  try { device.unwatchAdvertisements(); } catch (e) {}
  return ok;
}

async function connectGanCubeWithDevice(device, provider = cubeMacAddressProvider) {
  const bt = navigator.bluetooth;
  const stub = async () => device;
  bt.requestDevice = stub;
  if (bt.requestDevice !== stub) {
    throw new Error('このブラウザではクイック接続が使えません');
  }
  try {
    return await connectGanCube(provider);
  } finally {
    try { delete bt.requestDevice; } catch (e) {}
  }
}

if (quickConnectBtn) {
  quickConnectBtn.addEventListener('click', async () => {
    if (cubeConnection) return;
    if (!navigator.bluetooth || typeof navigator.bluetooth.getDevices !== 'function') {
      updateStatus('このブラウザはクイック接続に未対応です', 'error');
      return;
    }
    try {
      updateStatus('クイック接続中...', 'connecting');
      connectBtn.disabled = true;
      quickConnectBtn.disabled = true;
      const devices = await navigator.bluetooth.getDevices();
      const candidates = (devices || []).filter((d) => /^(GAN|MG|AiCube)/.test(d.name || ''));
      if (candidates.length === 0) {
        updateStatus('許可済みのキューブが見つかりません。先に通常の「接続」で一度つないでください', 'error');
        connectBtn.disabled = false;
        quickConnectBtn.disabled = false;
        return;
      }
      await window.App.stats.whenStorageReady();
      // 許可済みが複数ある場合（例：i4 と i Carry E の両方を許可済み）に、
      // 手元にない方を掴んで失敗することがあるため、候補を順番に全部試す。
      // 試行中は MAC の手入力を求めない（外れた個体で入力欄が開く事故防止）
      let lastErr = null;
      for (const device of candidates) {
        try {
          updateStatus(`クイック接続中...（${device.name || 'キューブ'}）`, 'connecting');
          await primeDeviceAvailability(device);
          cubeConnection = await connectGanCubeWithDevice(device, cubeMacAddressProviderNoPrompt);
          attachCubeConnection();
          return;
        } catch (err) {
          lastErr = err;
          cubeConnection = null;
        }
      }
      throw lastErr || new Error('接続できませんでした');
    } catch (err) {
      cubeConnection = null;
      updateStatus(`エラー: ${err.message || err}`, 'error');
      connectBtn.textContent = '接続';
      connectBtn.classList.remove('btn-disconnect');
      connectBtn.disabled = false;
      quickConnectBtn.disabled = false;
    }
  });
}

// 手が止まったらFACELETSを要求する。ソルブ中は状態照合（取りこぼし
// 補完）のため、ソルブ外は表示を実物に合わせ続けるため（記録を取って
// いない状態では実測に合わせておけば、スライス等の解釈ずれが残らない）
setInterval(() => {
  if (!cubeConnection) return;
  const now = performance.now();
  if (appState === 'SOLVING') {
    // 「揃った」保留中：応答から500ms以上が経ち、かつ手の流れが300ms
    // 止まったら、FACELETSの「揃った」判定で終了する。その際、保留
    // した手のうち判定までの手は記録へ取り込む（完成に寄与しな
    // かったのではなく、スライス等で追跡状態が揃わないだけのことが
    // あるため）。判定serialに記録が追いついていない間は、配送中の
    // 手が残っているので確定を待つ（上限3秒。超えたら来ないものと
    // して、取り込める分だけ取り込んで確定する）
    if (solvedBuffer !== null && now - solvedBufferAt >= 500 && now - lastMoveArrivalMs > 300) {
      if (isVerdictSerialCaughtUp() || now - solvedBufferAt >= 3000) {
        adoptBufferMovesUpToVerdict();
        solvedBuffer = null;
        const fallbackTime = parseFloat(((now - startTime) / 1000).toFixed(2));
        finalizeSolve(fallbackTime, true);
        return;
      }
    }
  }
  if (now - lastMoveArrivalMs > 300 && now - lastFaceletsReqMs > 1000) {
    lastFaceletsReqMs = now;
    cubeConnection.sendCubeCommand({ type: 'REQUEST_FACELETS' }).catch(() => {});
  }
}, 200);

// 電池残量の定期取得（1分ごと）と、無操作での自動切断（1秒ごとに確認）
setInterval(() => {
  if (!cubeConnection) return;
  const now = performance.now();
  if (now - lastBatteryReqMs > 60000) {
    lastBatteryReqMs = now;
    cubeConnection.sendCubeCommand({ type: 'REQUEST_BATTERY' }).catch(() => {});
  }
  // ソルブ中は切らない。最後にキューブを回してから（なければ接続して
  // から）設定時間を過ぎていたら、つなぎっぱなし防止のため切断する
  if (autoDisconnectMin > 0 && appState !== 'SOLVING' &&
      lastMoveArrivalMs > 0 && now - lastMoveArrivalMs > autoDisconnectMin * 60000) {
    disconnectCube('無操作のため自動切断しました');
  }
}, 1000);

// 画面が消えたら（スリープ／アプリ切り替え）その場で切断する。
// スリープ中はプログラム自体が止まるため、消えた瞬間に切るのが唯一確実。
// 猶予（バッファ）は置かない仕様（2026-12-02 本人の決定：アプリ切り替えで
// 切れてしまうのも許容）。ソルブ中でも切る（画面が消えた時点でそのソルブは
// 継続できず、放置すると復帰後の手で異常な記録が残り得るため）
function disconnectOnHidden() {
  if (document.visibilityState !== 'hidden') return;
  if (!cubeConnection) return;
  disconnectCube('画面オフのため自動切断しました');
}
document.addEventListener('visibilitychange', disconnectOnHidden);

// 公開API
window.App.cube = {
  APP_VERSION,
  FACE_NAMES,
  OPPOSITE_FACE,
  resetStateArray,
  applyMoveCW,
  applyMoveToArray,
  isCubeSolvedArray,
  countHTM,
  calcTPS,
  getInverseMove,
  faceletsToState,
  findRecoveryPath,
  fitTimelineTimes,
  createCube3DInstance,
  switchTab
};

// 初期化
resetCubeState();
window.App.stats.updateSolveCount();
window.App.stats.updateTimerStatsPanel();
generateNewScramble();
