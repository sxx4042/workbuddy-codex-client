// 回归：同一台电脑同时安装国内版 WorkBuddy 与国际版 WorkBuddy AI 时，
// 设备令牌必须使用当前账号地区的 SDK / channel，不能按「第一个找到的」跨区签发。
// 全部使用临时目录里的假 SDK，不读取真实账号，也不访问网络。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { discoverTuringSdk, createTuringDeviceTokenProvider } from '../app/bridge/turing-device.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-device-region-'));
let passed = 0;
function ok(name) { passed += 1; console.log(`PASS  ${name}`); }

function makeInstall(root, { variant, channelId, applicationName, productName, version, isOversea, exeName }) {
  const resources = path.join(root, 'versions', version, 'resources');
  const unpacked = path.join(resources, 'app.asar.unpacked');
  const sdk = path.join(unpacked, 'native', 'turing-sdk');
  const release = path.join(sdk, 'build', 'Release');
  fs.mkdirSync(release, { recursive: true });
  fs.mkdirSync(path.join(unpacked, 'cli'), { recursive: true });
  fs.writeFileSync(path.join(sdk, 'index.cjs'), '// fake sdk for tests\n');
  fs.writeFileSync(path.join(release, 'turing_sdk.node'), '');
  fs.writeFileSync(path.join(release, 'turing-sdk-variant.json'), JSON.stringify({ variant }));
  fs.writeFileSync(path.join(unpacked, 'cli', 'package.json'), JSON.stringify({ version: '1.0.0' }));
  fs.writeFileSync(path.join(unpacked, 'cli', 'product.json'), JSON.stringify({
    applicationName, productName, isOversea, genieVersion: version,
    config: { turingSdk: { channelId } },
  }));
  fs.writeFileSync(path.join(resources, 'install-manifest.json'), JSON.stringify({ appVersion: version }));
  const exe = path.join(root, 'versions', version, exeName);
  fs.writeFileSync(exe, '');
  return { root, sdk, exe };
}

try {
  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty, { recursive: true });
  const domestic = makeInstall(path.join(tmp, 'WorkBuddy'), {
    variant: 'domestic', channelId: 109144, applicationName: 'WorkBuddy', productName: 'WorkBuddy',
    version: '5.13.2', isOversea: false, exeName: 'WorkBuddy-app.exe',
  });
  const overseas = makeInstall(path.join(tmp, 'WorkBuddyAI'), {
    variant: 'overseas', channelId: 400111, applicationName: 'workbuddy-ai', productName: 'WorkBuddy AI',
    version: '5.12.5', isOversea: true, exeName: 'WorkBuddyAI-app.exe',
  });
  const baseEnv = {
    LOCALAPPDATA: path.join(empty, 'LocalAppData'),
    APPDATA: empty,
    ProgramFiles: empty,
    'ProgramFiles(x86)': empty,
    USERPROFILE: empty,
  };
  const discover = (env, requireVariant, registryRoots) => discoverTuringSdk({
    env: { ...baseEnv, ...env }, platform: 'win32', home: empty, registryRoots, requireVariant,
  });

  // 旧版的环境变量优先落到了国际版目录；国内账号仍必须拿到国内 SDK。
  const cn = discover({ WORKBUDDY_APP_EXECUTABLE: overseas.exe }, 'domestic', [domestic.root]);
  assert.equal(cn.sdk?.variant, 'domestic');
  assert.equal(cn.sdk?.channelId, 109144);
  assert.equal(cn.sdk?.dir, domestic.sdk);
  assert.ok(cn.tried.includes(overseas.sdk), '应先尝试并拒绝环境变量指向的国际版 SDK');
  ok('国内账号 + 环境变量指到国际版：跳过跨区 SDK，选中 109144 / domestic');

  // 反过来，国际账号也不能因为先发现国内版就借国内的 channel。
  const intl = discover({ WORKBUDDY_APP_EXECUTABLE: domestic.exe }, 'overseas', [overseas.root]);
  assert.equal(intl.sdk?.variant, 'overseas');
  assert.equal(intl.sdk?.channelId, 400111);
  assert.equal(intl.sdk?.dir, overseas.sdk);
  assert.ok(intl.tried.includes(domestic.sdk), '应先尝试并拒绝环境变量指向的国内版 SDK');
  ok('国际账号 + 环境变量指到国内版：跳过跨区 SDK，选中 400111 / overseas');

  // 用户显式钉住的 SDK 目录同样不允许跨区回退。
  const pinned = discover({ WORKBUDDY_TURING_SDK_DIR: overseas.sdk }, 'domestic', [domestic.root]);
  assert.equal(pinned.sdk, null);
  assert.match(pinned.error, /地区不匹配/);
  ok('显式 SDK 目录地区不匹配时拒绝签发，而不是静默回退或跨区');

  // 不指定地区时保留原行为（兼容旧调用方，但桥内所有调用都必须带地区）。
  const legacy = discover({ WORKBUDDY_APP_EXECUTABLE: overseas.exe }, '', [domestic.root]);
  assert.equal(legacy.sdk?.variant, 'overseas');
  ok('未指定 requireVariant 的旧调用保持首匹配行为');

  // Provider：把地区传给发现器，并用同地区 SDK 的 channel / 产品版本拉起 worker。
  let seenVariant = null;
  let spawned = null;
  const fakeMeta = {
    dir: domestic.sdk, variant: 'domestic', channelId: 109144,
    productName: 'WorkBuddy', productVersion: '5.13.2',
  };
  const provider = createTuringDeviceTokenProvider({
    env: { WORKBUDDY_DEVICE_TOKEN: 'on' },
    requireVariant: 'domestic',
    discover(opts) { seenVariant = opts.requireVariant; return { sdk: fakeMeta, error: '' }; },
    spawn(execPath, args, opts) {
      spawned = opts;
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      queueMicrotask(() => {
        child.stdout.write(`${JSON.stringify({ ok: true, token: 'v3:test-only-token' })}\n`);
        child.emit('close', 0);
      });
      return child;
    },
    execPath: 'node', workerPath: 'fake-worker.mjs', refreshIntervalMs: 60_000,
  });
  try {
    provider.warmUp();
    const token = await provider.ensure(2000);
    assert.equal(token, 'v3:test-only-token');
    assert.equal(seenVariant, 'domestic');
    assert.equal(spawned.env.TURING_SDK_DIR, domestic.sdk);
    assert.equal(spawned.env.TURING_CHANNEL_ID, '109144');
    assert.equal(spawned.env.TURING_PRODUCT_NAME, 'WorkBuddy');
    assert.equal(spawned.env.TURING_PRODUCT_VERSION, '5.13.2');
    const status = provider.status();
    assert.equal(status.available, true);
    assert.equal(status.requireVariant, 'domestic');
    assert.equal(status.sdk.channelId, 109144);
    ok('设备令牌 provider 按地区取 SDK，并把 109144 / WorkBuddy / 5.13.2 传给 worker');

    provider.pause();
    assert.equal(provider.status().paused, true);
    assert.equal(await provider.ensure(100), '', '暂停地区不应再交出设备令牌');
    provider.resume();
    assert.equal(provider.status().paused, false);
    assert.equal(await provider.ensure(100), 'v3:test-only-token');
    ok('切换账号地区可暂停旧地区刷新，切回来可恢复');
  } finally {
    provider.stop();
  }

  console.log(`\n${passed}/${passed} passed (device region regression)`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
