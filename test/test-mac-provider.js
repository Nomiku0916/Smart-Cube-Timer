// MACアドレス入力の仕組み（macAddressProvider）のテスト
// 背景：ライブラリは暗号鍵に必要なキューブのMACを、アドバタイズ電波
// から自動取得する。未対応のブラウザ／端末では「Unable to determine
// cube MAC address」になるため、(1) 端末に覚えたMACを返す
// (2) 自動取得も失敗したときだけ手入力してもらう、の2段構えを渡す。
// - 配線：両接続経路がプロバイダを渡すこと、接続後にMACを覚えて
//   ⚙メニューに表示すること
// - 振る舞い：normalizeMacAddress の整形と、プロバイダの分岐
//   （保存済み優先／promptUser=false では聞かない／true で聞いて保存）
// 実行: node test/test-mac-provider.js
const fs = require('fs');
const path = require('path');
const APP = path.join(__dirname, '..');

let failures = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
  if (!cond) failures++;
}

const cubeSrc = fs.readFileSync(path.join(APP, 'cube.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');

// ---------- ソース配線 ----------
check('cube.js にプロバイダがある', cubeSrc.includes('async function cubeMacAddressProvider(device, promptUser)'));
check('保存キーの接頭辞がある', cubeSrc.includes("const MAC_STORAGE_PREFIX = 'gan_cube_mac_';"));
check('promptUser=false では入力を求めない分岐がある', cubeSrc.includes('if (!promptUser) return null;'));
check('通常・クイック両経路がプロバイダを渡す',
  cubeSrc.includes('connectGanCube(cubeMacAddressProvider)') &&
  cubeSrc.includes('provider = cubeMacAddressProvider'));
check('接続後に MAC を覚えて表示する', cubeSrc.includes('function updateDeviceInfo()') && cubeSrc.includes('updateDeviceInfo();'));
check('切断時にデバイス情報を隠す', (cubeSrc.match(/hideDeviceInfo\(\);/g) || []).length >= 3);
check('index.html にデバイス情報の表示欄がある', indexSrc.includes('id="device-info"'));
check('cube.js がデバイス情報欄を取得している', cubeSrc.includes("getElementById('device-info')"));

// ---------- 関数を取り出して振る舞いを検証 ----------
function extractFn(src, signature) {
  const start = src.indexOf(signature);
  if (start === -1) return null;
  const end = src.indexOf('\n}', start);
  return src.slice(start, end + 2);
}
const normalizeSrc = extractFn(cubeSrc, 'function normalizeMacAddress');
const providerSrc = extractFn(cubeSrc, 'async function cubeMacAddressProvider');
check('関数を取り出せる', !!normalizeSrc && !!providerSrc);

let store = {};
let promptCalls = 0;
let promptResult = null;
global.localStorage = {
  getItem: (k) => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; }
};
global.window = { prompt: () => { promptCalls++; return promptResult; } };
const MAC_STORAGE_PREFIX = 'gan_cube_mac_';
eval(normalizeSrc);
eval(providerSrc.replace('async function', 'global.__provider = async function'));
// eval の都合で provider は global 経由、normalize はこのスコープの関数宣言
const provider = global.__provider;

check('normalize: コロン区切り小文字→大文字コロン',
  normalizeMacAddress('12:34:56:78:9a:bc') === '12:34:56:78:9A:BC');
check('normalize: ハイフン区切り', normalizeMacAddress('12-34-56-78-9A-BC') === '12:34:56:78:9A:BC');
check('normalize: 区切りなし12桁', normalizeMacAddress('123456789abc') === '12:34:56:78:9A:BC');
check('normalize: 短い入力は null', normalizeMacAddress('12:34:56') === null);
check('normalize: 空・null は null', normalizeMacAddress('') === null && normalizeMacAddress(null) === null);

(async () => {
  const device = { name: 'GAN356iCarryE-1234' };
  store = {}; promptCalls = 0; promptResult = 'aa:bb:cc:dd:ee:ff';
  check('provider: 未保存・promptUser=false は null（聞かない）',
    (await provider(device, false)) === null && promptCalls === 0);
  check('provider: promptUser=true で入力を受けて正規化して返す',
    (await provider(device, true)) === 'AA:BB:CC:DD:EE:FF' && promptCalls === 1);
  check('provider: 入力した MAC が端末に保存される',
    store['gan_cube_mac_GAN356iCarryE-1234'] === 'AA:BB:CC:DD:EE:FF');
  promptCalls = 0;
  check('provider: 保存済みがあれば聞かずにそれを返す',
    (await provider(device, true)) === 'AA:BB:CC:DD:EE:FF' && promptCalls === 0);
  store = {}; promptResult = 'not-a-mac';
  check('provider: 不正な入力は null', (await provider(device, true)) === null);
  promptResult = null;
  check('provider: キャンセルは null', (await provider(device, true)) === null);

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`);
  process.exit(failures === 0 ? 0 : 1);
})();
