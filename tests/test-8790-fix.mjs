// 回归测试：8790「端口已被另一个账号的桥占用」修复与「503 桥停不掉」修复。
// 直接把 dashboard/server.mjs 里的函数源码抽出来，用桩替换网络/进程依赖后跑场景。
// 运行：node tests/test-8790-fix.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = join(here, '..', 'app', 'dashboard', 'server.mjs');
const src = readFileSync(serverPath, 'utf8');

function cut(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  if (a < 0) throw new Error(`marker not found: ${startMarker}`);
  const b = src.indexOf(endMarker, a);
  if (b < 0) throw new Error(`end marker not found: ${endMarker}`);
  return src.slice(a, b);
}

const isOurBridgeSrc = cut(src, 'async function isOurBridge(', 'async function stopBridge(');
const startWaitsFull = cut(src, 'async function startBridgeAndWait(', 'async function applyAccountPinCorrection(');
const startWaitsSrc = startWaitsFull.slice(0, startWaitsFull.lastIndexOf('/**'));
assert(isOurBridgeSrc.includes('function looksLikeOurBridgeBody'), 'isOurBridge block should include looksLikeOurBridgeBody');

const PORT = 8790;
const HEALTH_503 = JSON.stringify({
  ok: false, error: '未登录：找不到可用的 WorkBuddy 凭据', pid: 21228, build: 'abc123',
  authFile: 'C:\\Users\\Administrator\\.workbuddy\\auth\\workbuddy-desktop-ai.info', credential: {},
});

function makeFetch(responder) {
  return async (url) => {
    const path = String(url).replace(`http://127.0.0.1:${PORT}`, '');
    const r = responder(path);
    if (!r) throw new Error('fetch failed: ECONNREFUSED');
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return {
      status: r.status, ok: r.status >= 200 && r.status < 300,
      text: async () => text, json: async () => JSON.parse(text),
    };
  };
}

function makeSandbox({ responder, initialBefore, startBridge, stopBridgeAndWait, now }) {
  const cfg = { bridge: { port: PORT, script: 'bridge.mjs' }, paths: { bridgeScript: 'bridge.mjs' } };
  const calls = { start: [], stop: 0 };
  const fns = new Function(
    'config', 'fetch', 'normalizePath', 'effectiveAuthFile', 'bridgeHealth', 'authFileMatches',
    'fileBuildHash', 'startBridge', 'stopBridgeAndWait', 'sleep', 'console',
    `${isOurBridgeSrc}\n${startWaitsSrc}\nreturn { isOurBridge, startBridgeAndWait };`,
  )(
    cfg, makeFetch(responder), (p) => String(p || '').toLowerCase(),
    () => 'C:\\Users\\Administrator\\.workbuddy\\auth\\workbuddy-desktop.info',
    async () => now.health(),
    (body, expected) => String(body?.authFile || '').toLowerCase() === String(expected || '').toLowerCase(),
    () => 'build-new',
    (opts) => { calls.start.push(opts); return startBridge(); },
    async () => { calls.stop += 1; return stopBridgeAndWait(); },
    async () => {},
    { log: () => {}, warn: () => {} },
  );
  return { ...fns, calls, cfg };
}

const EXPECTED = 'C:\\Users\\Administrator\\.workbuddy\\auth\\workbuddy-desktop.info';
const OTHER = 'C:\\Users\\Administrator\\.workbuddy\\auth\\workbuddy-desktop-ai.info';
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('isOurBridge 认领带自身 pid+build 的 503 桥；pid 不符或普通 503 不认', async () => {
  const { isOurBridge } = makeSandbox({ responder: () => ({ status: 503, body: HEALTH_503 }) });
  assert.equal(await isOurBridge(PORT, 21228), true);
  assert.equal(await isOurBridge(PORT, 9999), false);
  assert.equal(await isOurBridge(PORT, null), true);
  const foreign = makeSandbox({ responder: () => ({ status: 503, body: { ok: false, error: 'upstream unavailable' } }) });
  assert.equal(await foreign.isOurBridge(PORT, 21228), false);
  const fakeShape = makeSandbox({ responder: () => ({ status: 503, body: { ok: false, error: 'x', pid: 1, build: 'y' } }) });
  assert.equal(await fakeShape.isOurBridge(PORT, 21228), false, 'pid mismatch must not be claimed');
  const text503 = makeSandbox({ responder: () => ({ status: 503, body: '<html>busy</html>' }) });
  assert.equal(await text503.isOurBridge(PORT, 21228), false);
});

test('同账号同构建：直接复用，不 stop 不 start', async () => {
  const health = { running: true, ok: true, status: 200, body: { ok: true, pid: 3000, build: 'build-new', authFile: EXPECTED } };
  const sb = makeSandbox({
    responder: () => ({ status: 200, body: health.body }),
    initialBefore: health, now: { health: () => health },
    startBridge: () => ({ started: true, pid: 5555, exited: false }),
    stopBridgeAndWait: () => ({ stopped: true }),
  });
  const r = await sb.startBridgeAndWait();
  assert.equal(r.started, true);
  assert.equal(r.reused, true);
  assert.equal(sb.calls.stop, 0);
  assert.equal(sb.calls.start.length, 0);
});

test('同账号旧构建：先停后启', async () => {
  const health = { running: true, ok: true, status: 200, body: { ok: true, pid: 3000, build: 'build-old', authFile: EXPECTED } };
  let started = false;
  const sb = makeSandbox({
    responder: () => ({ status: 200, body: health.body }),
    initialBefore: health, now: { health: () => health },
    startBridge: () => { started = true; return { started: true, pid: 5555, exited: false }; },
    stopBridgeAndWait: () => ({ stopped: true }),
  });
  const r = await sb.startBridgeAndWait();
  assert.equal(r.started, true);
  assert.equal(sb.calls.stop, 1);
  assert.equal(sb.calls.start.length, 1);
});

test('复现用户报错：端口上是另一账号的桥 → 先停旧桥再起新桥，不再 EADDRINUSE', async () => {
  let current = { pid: 3000, build: 'build-new', authFile: OTHER, ok: true };
  const sb = makeSandbox({
    responder: () => ({ status: 200, body: current }),
    now: { health: () => ({ running: true, ok: current.ok, status: current.ok ? 200 : 503, body: current }) },
    startBridge: () => {
      if (sb.calls.stop === 0) return { started: true, pid: 4444, exited: true, spawnError: 'Error: listen EADDRINUSE: address already in use 127.0.0.1:8790' };
      current = { pid: 5555, build: 'build-new', authFile: EXPECTED, ok: true };
      return { started: true, pid: 5555, exited: false };
    },
    stopBridgeAndWait: () => { current = null; return { stopped: true, pid: 3000 }; },
  });
  const r = await sb.startBridgeAndWait();
  assert.equal(r.started, true);
  assert.equal(r.pid, 5555);
  assert.equal(sb.calls.stop, 1);
  assert.equal(sb.calls.start.length, 1, 'must not spawn before old bridge is stopped');
  assert.equal(r.error, undefined);
});

test('复现登出 503：旧桥钉在别的账号 → 认领并停掉，重新起桥', async () => {
  let current = { pid: 21228, build: 'build-old', authFile: OTHER, ok: false, error: '未登录：找不到可用的 WorkBuddy 凭据' };
  let healthCalls = 0;
  const sb = makeSandbox({
    responder: () => ({ status: 503, body: JSON.stringify(current) }),
    now: { health: () => { healthCalls += 1; return { running: true, ok: current.ok, status: current.ok ? 200 : 503, body: { ...current } }; } },
    startBridge: () => { current = { pid: 5555, build: 'build-new', authFile: EXPECTED, ok: true }; return { started: true, pid: 5555, exited: false }; },
    stopBridgeAndWait: async () => {
      // 走真实的 isOurBridge 归属判定
      const owner = await sb.isOurBridge(PORT, 21228);
      if (owner !== true) return { stopped: false, error: 'refused' };
      current = null;
      return { stopped: true, pid: 21228 };
    },
  });
  const r = await sb.startBridgeAndWait();
  assert.equal(r.started, true);
  assert.equal(sb.calls.stop, 1);
  assert.equal(r.pid, 5555);
});

test('端口被无关服务占用：不误杀、不 spawn，返回明确原因', async () => {
  let starts = 0;
  const sb = makeSandbox({
    responder: () => ({ status: 503, body: JSON.stringify({ ok: false, error: 'busy', pid: 7777, build: 'other-app' }) }),
    now: { health: () => ({ running: true, ok: false, status: 503, body: { ok: false, error: 'busy', pid: 7777, build: 'other-app', authFile: OTHER } }) },
    startBridge: () => { starts += 1; return { started: true, pid: 5555, exited: false }; },
    stopBridgeAndWait: async () => {
      const owner = await sb.isOurBridge(PORT, 21228);
      return owner === true ? { stopped: true } : { stopped: false, error: '端口 8790 上的进程（PID 21228）不是 workbuddy-bridge，已拒绝结束它。' };
    },
  });
  const r = await sb.startBridgeAndWait();
  assert.equal(r.started, false);
  assert.equal(starts, 0);
  assert.match(r.error, /不是 workbuddy-bridge，已拒绝结束它/);
});

test('同账号健康应答者仍在但新进程已退出：原逻辑仍能复用同账号应答者', async () => {
  let healthCalls = 0;
  const sb = makeSandbox({
    responder: () => ({ status: 200, body: { ok: true, pid: 3000, build: 'build-new', authFile: EXPECTED } }),
    now: { health: () => { healthCalls += 1; if (healthCalls === 1) return { running: false, ok: false }; return { running: true, ok: true, status: 200, body: { ok: true, pid: 3000, build: 'build-new', authFile: EXPECTED } }; } },
    startBridge: () => ({ started: true, pid: 4444, exited: true, spawnError: 'EADDRINUSE' }),
    stopBridgeAndWait: () => ({ stopped: true }),
  });
  const r = await sb.startBridgeAndWait();
  assert.equal(r.started, true);
  assert.equal(r.reused, true);
  assert.equal(r.pid, 3000);
});

let failed = 0;
for (const t of tests) {
  try { await t.fn(); console.log(`PASS  ${t.name}`); }
  catch (e) { failed += 1; console.log(`FAIL  ${t.name}\n      ${e && e.stack ? e.stack.split('\n').slice(0, 8).join('\n      ') : e}`); }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);
