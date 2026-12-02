// 画面オフ（スリープ／アプリ切り替え）で即切断する仕様のテスト
// - visibilitychange で hidden になったら、その場で切断する（猶予なし）
// - visible では切断しない／未接続では何も起きない
// - 切断理由は「画面オフのため自動切断しました」
// 2026-12-02 本人の決定（アプリ切り替えで切れるのも許容）
// 実行: node test/test-sleep-disconnect.js
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
  if (!cond) failures++;
}

const src = fs.readFileSync(path.join(APP, 'cube.js'), 'utf8');
check('visibilitychange が配線されている', src.includes("document.addEventListener('visibilitychange', disconnectOnHidden);"));
check('無操作切断も理由文で呼ばれる', src.includes("disconnectCube('無操作のため自動切断しました');"));

// ---------- 対象関数を切り出して実挙動を検証 ----------
const dcStart = src.indexOf('async function disconnectCube');
const dcEnd = src.indexOf('// キューブのMACアドレスまわり', dcStart);
const dcCode = src.slice(dcStart, dcEnd).trim();
const hdStart = src.indexOf('function disconnectOnHidden');
const hdEnd = src.indexOf("document.addEventListener('visibilitychange', disconnectOnHidden);", hdStart);
const hdCode = src.slice(hdStart, hdEnd) + "document.addEventListener('visibilitychange', disconnectOnHidden);";
check('対象コードが切り出せた', dcCode.length > 100 && hdCode.includes('disconnectOnHidden'));

const statusLog = [];
let reminderCalls = 0;
let disconnectCalls = 0;
const listeners = {};
const sandbox = `
  let cubeConnection = { disconnect: async () => { disconnectCalls++; } };
  let autoDisconnectNotice = null;
  const connectBtn = { textContent: '', classList: { remove() {}, add() {} } };
  const quickConnectBtn = { disabled: true };
  function updateStatus(msg, cls) { statusLog.push([msg, cls]); }
  function hideDeviceInfo() {}
  function hideBattery() {}
  const documentStub = {
    visibilityState: 'visible',
    addEventListener(type, fn) { listeners[type] = fn; }
  };
  ${dcCode.replace(/\bcubeConnection\b/g, 'cubeConnection')}
  ${hdCode.replace(/\bdocument\b/g, 'documentStub')}
  window.App = { stats: { checkBackupReminder() { reminderCalls++; } } };
`;
global.window = global;
new Function('statusLog', 'listeners', 'documentStubUnused', `
  let disconnectCalls = 0; let reminderCalls = 0;
  ${sandbox.replace(/disconnectCalls\+\+/g, 'disconnectCalls++').replace(/reminderCalls\+\+/g, 'reminderCalls++')}
  global.__hooks = {
    fire: () => listeners['visibilitychange'](),
    setVis: (v) => { documentStub.visibilityState = v; },
    get disconnectCalls() { return disconnectCalls; },
    get reminderCalls() { return reminderCalls; },
    get notice() { return autoDisconnectNotice; },
    dropConnection: () => { cubeConnection = null; },
    reconnect: () => { cubeConnection = { disconnect: async () => { disconnectCalls++; } }; }
  };
`)(statusLog, listeners, null);

(async () => {
  const h = global.__hooks;
  h.setVis('visible');
  h.fire();
  check('visible では切断しない', h.disconnectCalls === 0);

  h.setVis('hidden');
  h.fire();
  await new Promise((r) => setTimeout(r, 10));
  check('hidden で即切断される', h.disconnectCalls === 1);
  check('ステータスが画面オフの理由になる', statusLog.some(([m]) => m === '画面オフのため自動切断しました'));
  check('切断イベント側へ理由が引き継がれる', h.notice === '画面オフのため自動切断しました');
  check('バックアップ確認も呼ばれる', h.reminderCalls === 1);

  h.fire(); // 既に切断済み（cubeConnection=null 相当を再現するため drop してからもう一度）
  h.dropConnection();
  h.fire();
  await new Promise((r) => setTimeout(r, 10));
  check('未接続で hidden になっても何も起きない', h.disconnectCalls === 1);

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
