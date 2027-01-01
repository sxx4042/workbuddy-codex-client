import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createTabbitConsole,
  maskUserId,
  parseCookieInput,
  signatureHeaders,
  summarizeQuota,
  summarizeStatus,
  TabbitConsoleError,
} from './tabbit-console.mjs';

const NOW = Date.parse('2026-12-24T06:00:00+08:00');
const nowSeconds = Math.floor(NOW / 1000);

function b64url(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function token(userId, exp = nowSeconds + 3600) {
  return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ user_id: userId, exp })}.fake-signature`;
}

function cookieArray(userId, extra = {}) {
  return [
    { name: 'token', value: token(userId, extra.exp), domain: 'web.tabbit.com', path: '/', expires: extra.cookieExpires ?? nowSeconds + 7200, httpOnly: true, secure: true, sameSite: 'Lax' },
    { name: 'user_id', value: String(userId), domain: 'web.tabbit.com', path: '/', expires: -1 },
    { name: 'theme', value: 'dark', domain: 'web.tabbit.com', path: '/', expires: -1 },
    { name: 'token', value: 'evil', domain: 'evil.example.com', path: '/', expires: -1 },
    { name: 'collapsed', value: 'yes', domain: '.tabbit.com', path: '/', expires: -1 },
    { name: 'old', value: 'gone', domain: 'web.tabbit.com', path: '/', expires: nowSeconds - 1 },
  ];
}

function makeState() {
  const dir = mkdtempSync(join(tmpdir(), 'tabbit-console-test-'));
  const cookieFile = join(dir, 'tabbit-cookies.json');
  const registryFile = join(dir, 'tabbit-accounts.json');
  const env = { ...process.env, DSH_HOME: dir, TABBIT_COOKIE_FILE: cookieFile, TABBIT_ACCOUNTS_FILE: registryFile };
  writeFileSync(cookieFile, JSON.stringify(cookieArray(10000001), null, 2));
  return { dir, env, cookieFile, registryFile };
}

function cleanup(state) {
  rmSync(state.dir, { recursive: true, force: true });
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

function statusPayload(signedToday) {
  return {
    sign_in_date: '2026-12-24',
    results: [
      { scene_code: 'daily_sign_in', activity_open: true, signed_today: signedToday, signed_days: signedToday ? 6 : 5, total_signed_days: 22, can_adopt: true },
      { scene_code: 'desktop_pet', activity_open: true, signed_today: false, signed_days: 1, total_signed_days: 1, can_adopt: true },
    ],
  };
}

function quotaPayload() {
  return {
    usage_percentage: '11.10%',
    remaining_reset_hours: 38.41,
    current_cycle_start: '2026-12-18 00:00:00',
    current_cycle_end: '2026-12-25 00:00:00',
    member_level: 'standard',
    membership_plan_details: [{ plan_display_name: '标准版' }],
  };
}

test('parseCookieInput: filters domains/expiry, sees JWT uid, keeps token server-side', () => {
  const creds = parseCookieInput(cookieArray(10000001), { now: NOW });
  assert.equal(creds.userId, '10000001');
  assert.match(creds.header, /token=/);
  assert.match(creds.header, /user_id=10000001/);
  assert.match(creds.header, /collapsed=yes/);
  assert.ok(!creds.header.includes('evil.example.com'));
  assert.ok(!creds.cookies.some((c) => c.name === 'old'));
  assert.equal(creds.expiresAt, NOW + 3600 * 1000);
});

test('parseCookieInput: accepts raw Cookie header, derives missing user_id, rejects bad/expired cookies', () => {
  const derived = parseCookieInput(`Cookie: token=${token(20000002)}; theme=light`, { now: NOW });
  assert.equal(derived.userId, '20000002');
  assert.match(derived.header, /user_id=20000002/);
  assert.match(derived.header, /theme=light/);
  assert.equal(parseCookieInput({ cookie: `token=${token(20000002)}; user_id=20000002` }, { now: NOW }).userId, '20000002');
  assert.throws(() => parseCookieInput('not a cookie', { now: NOW }), (e) => e instanceof TabbitConsoleError && e.code === 'INVALID_COOKIE');
  assert.throws(() => parseCookieInput({ hello: 'world' }, { now: NOW }), (e) => e.code === 'INVALID_COOKIE');
  assert.throws(
    () => parseCookieInput([{ name: 'token', value: token(1, nowSeconds - 10), domain: 'web.tabbit.com', expires: nowSeconds - 10 }], { now: NOW }),
    (e) => e.code === 'COOKIE_EXPIRED',
  );
  assert.throws(
    () => parseCookieInput('token=opaque-token; other=1', { now: NOW }),
    (e) => e.code === 'INVALID_COOKIE',
  );
});

test('parseCookieInput: huge/broken input has a readable error', () => {
  assert.throws(() => parseCookieInput('', { now: NOW }), (e) => e.code === 'NO_COOKIE');
  assert.throws(() => parseCookieInput('[{"name":', { now: NOW }), (e) => e.code === 'INVALID_COOKIE');
  assert.throws(() => parseCookieInput('x'.repeat(300000), { now: NOW }), (e) => e.code === 'COOKIE_TOO_LARGE');
});

test('maskUserId hides raw ids', () => {
  assert.equal(maskUserId('10000001'), '100***01');
  assert.equal(maskUserId('abc'), 'a***');
  assert.equal(maskUserId(''), '未识别');
  assert.ok(!maskUserId('330147433169').includes('330147433169'));
});

test('signatureHeaders follows the web signing contract', () => {
  const body = Buffer.from('{"request_no":"abc"}');
  const headers = signatureHeaders('test-sign-key', body, {
    now: 1700000000000,
    requestUuid: '00000000-0000-4000-8000-000000000000',
  });
  const sha = createHash('sha256').update(body).digest('hex');
  const expected = createHmac('sha256', 'test-sign-key')
    .update(`1700000000000.00000000-0000-4000-8000-000000000000.${sha}`)
    .digest('hex');
  assert.deepEqual(headers, {
    'x-timestamp': '1700000000000',
    'x-signature': '00000000-0000-4000-8000-000000000000',
    'x-nonce': expected,
  });
  const empty = signatureHeaders('k', Buffer.alloc(0), { now: 1, requestUuid: 'r' });
  assert.equal(empty['x-nonce'], createHmac('sha256', 'k').update(`1.r.${createHash('sha256').update('').digest('hex')}`).digest('hex'));
});

test('summarizeQuota / summarizeStatus map upstream shapes and reject contract breaks', () => {
  const quota = summarizeQuota(quotaPayload(), { now: NOW });
  assert.equal(quota.usagePercentage, '11.10%');
  assert.equal(quota.usageNumber, 11.1);
  assert.equal(quota.remainingResetHours, 38.41);
  assert.equal(quota.planName, '标准版');
  assert.equal(quota.resetAt, new Date(NOW + 38.41 * 3600000).toISOString());
  const nested = summarizeQuota({ code: 0, data: quotaPayload() }, { now: NOW });
  assert.equal(nested.usagePercentage, '11.10%');
  assert.throws(() => summarizeQuota({ data: {} }, { now: NOW }), (e) => e.code === 'CONTRACT');

  const status = summarizeStatus(statusPayload(true));
  assert.equal(status.signedToday, true);
  assert.equal(status.activityOpen, true);
  assert.equal(status.signedDays, 6);
  assert.equal(status.desktopPet.canAdopt, true);
  assert.equal(summarizeStatus(statusPayload(1)).signedToday, true);
  assert.equal(summarizeStatus({ results: [{ scene_code: 'daily_sign_in', activity_open: 0 }] }).activityOpen, false);
  assert.throws(() => summarizeStatus({ results: [] }), (e) => e.code === 'CONTRACT');
  assert.throws(() => summarizeStatus({ nope: true }), (e) => e.code === 'CONTRACT');
});

test('account store seeds from active cookie, switches gateway cookie file, masks output, blocks deleting active/last', () => {
  const state = makeState();
  try {
    const svc = createTabbitConsole({ env: state.env, now: () => NOW });
    let view = svc.listAccounts();
    assert.equal(view.accounts.length, 1);
    assert.equal(view.account.active, true);
    assert.equal(view.account.name, '当前登录');
    assert.equal(view.account.userId, '100***01');
    assert.equal(view.account.loginOk, true);
    assert.ok(!JSON.stringify(view).includes(token(10000001)));
    assert.ok(!JSON.stringify(view).includes('fake-signature'));
    assert.ok(!JSON.stringify(view).includes('token='));

    const added = svc.addAccount({ name: '备用账号', cookies: cookieArray(20000002) });
    assert.equal(added.accounts.length, 2);
    assert.equal(added.accounts.filter((a) => a.active).length, 1);
    assert.equal(added.account.name, '备用账号');
    let disk = JSON.parse(readFileSync(state.cookieFile, 'utf8'));
    assert.ok(disk.some((c) => c.name === 'token' && c.value.includes('.') && c.value.startsWith('ey')));
    let parsed = parseCookieInput(disk, { now: NOW });
    assert.equal(parsed.userId, '20000002');

    const first = added.accounts.find((a) => !a.active);
    const switched = svc.activateAccount({ id: first.id });
    assert.equal(switched.account.id, first.id);
    parsed = parseCookieInput(JSON.parse(readFileSync(state.cookieFile, 'utf8')), { now: NOW });
    assert.equal(parsed.userId, '10000001');

    const renamed = svc.renameAccount({ id: first.id, name: '<img src=x onerror=alert(1)> 我的号' });
    assert.ok(!renamed.account.name.includes('\n'));
    assert.equal(svc.renameAccount({ id: first.id, name: '   ' }).account.name, renamed.account.name);

    assert.throws(() => svc.removeAccount({ id: first.id }), (e) => e.code === 'ACTIVE_ACCOUNT');
    const second = switched.accounts.find((a) => !a.active);
    const afterRemove = svc.removeAccount({ id: second.id });
    assert.equal(afterRemove.accounts.length, 1);
    assert.throws(() => svc.removeAccount({ id: afterRemove.accounts[0].id }), (e) => e.code === 'ACTIVE_ACCOUNT' || e.code === 'LAST_ACCOUNT');
    assert.throws(() => svc.activateAccount({ id: 'missing' }), (e) => e.code === 'ACCOUNT_NOT_FOUND');

    const updated = svc.addAccount({ cookies: cookieArray(10000001, { cookieExpires: nowSeconds + 900 }), activate: false });
    assert.equal(updated.accounts.length, 1);
    assert.equal(updated.updated, true);
    assert.equal(updated.activated, false);
  } finally { cleanup(state); }
});

test('overview reads quota/checkin from active account without exposing credentials', async () => {
  const state = makeState();
  try {
    const calls = [];
    const fakeFetch = async (url, init = {}) => {
      calls.push({ url: String(url), headers: init.headers || {}, method: init.method || 'GET' });
      if (String(url).endsWith('/health')) return json({ ok: true, service: 'tabbit-gateway', model: 'tabbit/default', version: '0.2.0' });
      if (String(url).endsWith('/chat/sign-key')) return new Response('abcdef0123456789', { status: 200 });
      if (String(url).includes('/api/commerce/quota/v1/usage')) return json(quotaPayload());
      if (String(url).includes('/api/commerce/activity/v1/sign-in/status')) return json(statusPayload(false));
      throw new Error(`unexpected url ${url}`);
    };
    const svc = createTabbitConsole({ env: state.env, now: () => NOW, fetchImpl: fakeFetch });
    const view = await svc.overview();
    assert.equal(view.ok, true);
    assert.equal(view.gateway.available, true);
    assert.equal(view.gateway.version, '0.2.0');
    assert.equal(view.quota.usagePercentage, '11.10%');
    assert.equal(view.checkin.signedToday, false);
    assert.equal(view.account.name, '当前登录');
    const serialized = JSON.stringify(view);
    assert.ok(!serialized.includes('fake-signature'));
    assert.ok(!serialized.includes('token='));
    assert.ok(!serialized.includes('eyJ'));
    const quotaCall = calls.find((c) => c.url.includes('/usage'));
    assert.match(quotaCall.url, /user_id=10000001/);
    assert.match(quotaCall.url, /timezone=Asia%2FShanghai/);
    assert.match(quotaCall.headers.Cookie, /token=/);
    assert.match(quotaCall.headers.Authorization, /^Bearer /);

    // 没有账号时也能安全返回，不把上游异常当控制台崩溃。
    const empty = makeState();
    try {
      rmSync(empty.cookieFile);
      const svcEmpty = createTabbitConsole({ env: empty.env, now: () => NOW, fetchImpl: async () => { throw new Error('offline'); } });
      const viewEmpty = await svcEmpty.overview();
      assert.equal(viewEmpty.account, null);
      assert.equal(viewEmpty.quota.code, 'NO_ACCOUNT');
      assert.equal(viewEmpty.gateway.available, false);
    } finally { cleanup(empty); }
  } finally { cleanup(state); }
});

test('checkIn: already signed never POSTs, and signs status GET with cached sign-key', async () => {
  const state = makeState();
  try {
    const calls = [];
    const fakeFetch = async (url, init = {}) => {
      const u = String(url);
      calls.push({ u, init });
      if (u.endsWith('/chat/sign-key')) return new Response('abcdef0123456789', { status: 200 });
      if (u.includes('/sign-in/status')) {
        assert.equal(init.headers['x-signature'].length, 36);
        assert.match(init.headers['x-timestamp'], /^\d+$/);
        assert.match(init.headers['x-nonce'], /^[0-9a-f]{64}$/);
        assert.equal(init.headers.Authorization, `Bearer ${token(10000001)}`);
        return json(statusPayload(true));
      }
      throw new Error(`unexpected ${u}`);
    };
    const svc = createTabbitConsole({ env: state.env, now: () => NOW, fetchImpl: fakeFetch });
    const result = await svc.checkIn();
    assert.equal(result.ok, true);
    assert.equal(result.outcome, 'already_signed');
    assert.equal(result.succeeded, false);
    assert.equal(result.status.signedToday, true);
    assert.equal(calls.filter((c) => c.u.endsWith('/chat/sign-key')).length, 1);
    assert.equal(calls.filter((c) => c.u.includes('/sign-in/status')).length, 1);
    assert.equal(calls.some((c) => c.init.method === 'POST'), false);
    assert.ok(!JSON.stringify(result).includes('fake-signature'));
    // 同一条状态 GET 的签名必须匹配 sign-key 和请求体（GET 是空 body）。
    const statusCall = calls.find((c) => c.u.includes('/sign-in/status'));
    const timestamp = statusCall.init.headers['x-timestamp'];
    const rid = statusCall.init.headers['x-signature'];
    const expected = createHmac('sha256', 'abcdef0123456789')
      .update(`${timestamp}.${rid}.${createHash('sha256').update('').digest('hex')}`).digest('hex');
    assert.equal(statusCall.init.headers['x-nonce'], expected);
  } finally { cleanup(state); }
});

function signingFetch({ afterStatus = 'success', readback = true, rejectFirst = false } = {}) {
  let signed = false;
  const calls = [];
  let postCount = 0;
  const fakeFetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ u, init });
    if (u.endsWith('/chat/sign-key')) return new Response('abcdef0123456789', { status: 200 });
    if (u.includes('/sign-in/status')) return json(statusPayload(signed));
    if (u.includes('/api/commerce/quota/v1/usage')) return json(quotaPayload());
    if (u.includes('/api/commerce/activity/v1/sign-in') && init.method === 'POST') {
      postCount += 1;
      const body = JSON.parse(Buffer.from(init.body).toString('utf8'));
      const sha = createHash('sha256').update(init.body).digest('hex');
      const expected = createHmac('sha256', 'abcdef0123456789')
        .update(`${init.headers['x-timestamp']}.${init.headers['x-signature']}.${sha}`).digest('hex');
      assert.equal(init.headers['x-nonce'], expected);
      // 参考实现里 x-signature 的随机 UUID 与 body.request_no 是各自独立的。
      assert.match(init.headers['x-signature'], /^[0-9a-f-]{36}$/);
      assert.match(body.request_no, /^[0-9a-f-]{36}$/);
      assert.deepEqual(body.scene_codes, ['daily_sign_in']);
      assert.equal(body.usage_percentage, '11.10%');
      if (afterStatus === 'success') signed = readback;
      if (afterStatus === 'success' || afterStatus === 'already_signed') {
        return json({ results: [{ scene_code: 'daily_sign_in', sign_in_result: afterStatus, usage_reward_result: rejectFirst ? '1.5万 Token' : '' }] });
      }
      return json({ results: [{ scene_code: 'daily_sign_in', sign_in_result: afterStatus }] });
    }
    throw new Error(`unexpected ${u}`);
  };
  return { fakeFetch, calls, getPostCount: () => postCount };
}

test('checkIn: POST body/signature follow the protocol; only readback=true becomes success', async () => {
  const state = makeState();
  try {
    const fake = signingFetch({ afterStatus: 'success', readback: true, rejectFirst: true });
    const svc = createTabbitConsole({ env: state.env, now: () => NOW, fetchImpl: fake.fakeFetch });
    const result = await svc.checkIn();
    assert.equal(result.ok, true);
    assert.equal(result.succeeded, true);
    assert.equal(result.outcome, 'success');
    assert.equal(result.status.signedToday, true);
    assert.equal(result.reward, '1.5万 Token');
    assert.equal(fake.getPostCount(), 1);
    const post = fake.calls.find((c) => c.init.method === 'POST');
    assert.match(post.u, /activity\/v1\/sign-in$/);
    assert.equal(post.init.headers['Content-Type'], 'application/json');
    const usage = fake.calls.find((c) => c.u.includes('/quota/v1/usage'));
    assert.equal(usage.init.headers.Authorization, `Bearer ${token(10000001)}`);
    assert.match(usage.init.headers['x-nonce'], /^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(result).includes('Bearer'));
  } finally { cleanup(state); }
});

test('checkIn: failed result, pending readback, and upstream errors are explicit', async () => {
  for (const [options, expectCode, expectOutcome, expectOk] of [
    [{ afterStatus: 'failed' }, 'CHECKIN_FAILED', 'failed', false],
    [{ afterStatus: 'success', readback: false }, undefined, 'pending_confirmation', true],
    [{ afterStatus: 'already_signed' }, undefined, 'already_signed', true],
  ]) {
    const state = makeState();
    try {
      const fake = signingFetch(options);
      const svc = createTabbitConsole({ env: state.env, now: () => NOW, fetchImpl: fake.fakeFetch });
      const result = await svc.checkIn();
      assert.equal(result.ok, expectOk);
      assert.equal(result.outcome, expectOutcome);
      if (expectCode) assert.equal(result.code, expectCode);
      if (expectOutcome === 'pending_confirmation') assert.equal(result.succeeded, false);
      if (expectOutcome === 'failed') assert.equal(fake.getPostCount(), 1);
    } finally { cleanup(state); }
  }
  const state = makeState();
  try {
    const fakeFetch = async (url, init = {}) => {
      if (String(url).endsWith('/chat/sign-key')) return new Response('abcdef0123456789', { status: 200 });
      return json({ message: 'invalid token' }, 401);
    };
    const svc = createTabbitConsole({ env: state.env, now: () => NOW, fetchImpl: fakeFetch });
    const result = await svc.checkIn();
    assert.equal(result.ok, false);
    assert.equal(result.code, 'AUTH_EXPIRED');
    assert.equal(result.outcome, 'auth_failed');
    assert.match(result.error, /重新导入/);
  } finally { cleanup(state); }
});

test('checkIn: concurrent clicks for one account are coalesced; one account switch is visible to next gateway read', async () => {
  const state = makeState();
  try {
    const fake = signingFetch({ afterStatus: 'success', readback: true });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const slowFetch = async (...args) => {
      if (String(args[0]).endsWith('/chat/sign-key')) await gate;
      return fake.fakeFetch(...args);
    };
    const svc = createTabbitConsole({ env: state.env, now: () => NOW, fetchImpl: slowFetch });
    const pending = [svc.checkIn(), svc.checkIn()];
    assert.equal(fake.getPostCount(), 0); // 两个调用都卡在 sign-key 上
    release();
    const settled = await Promise.all(pending);
    assert.ok(settled.every((x) => x.ok && x.succeeded));
    assert.equal(fake.getPostCount(), 1);

    // 切换到 B 后，cookie 文件立即是 B；网关当前读取该文件即可感知。
    svc.addAccount({ name: 'B', cookies: cookieArray(20000002) });
    assert.equal(parseCookieInput(JSON.parse(readFileSync(state.cookieFile, 'utf8')), { now: NOW }).userId, '20000002');
    const view = svc.listAccounts();
    assert.equal(view.account.name, 'B');
    const first = view.accounts.find((x) => !x.active);
    svc.activateAccount({ id: first.id });
    assert.equal(parseCookieInput(JSON.parse(readFileSync(state.cookieFile, 'utf8')), { now: NOW }).userId, '10000001');
    assert.ok(existsSync(state.registryFile));
    assert.ok(!readFileSync(state.registryFile, 'utf8').includes('Bearer '));
  } finally { cleanup(state); }
});

test('console recovers from empty registry when a valid external cookie file appears', () => {
  const state = makeState();
  try {
    mkdirSync(state.dir, { recursive: true });
    writeFileSync(state.registryFile, JSON.stringify({ version: 1, activeId: null, accounts: [] }));
    const svc = createTabbitConsole({ env: state.env, now: () => NOW });
    // 初次 cookie 早于空 registry，场景模拟空库；改写后 mtime 更新必须被采入。
    writeFileSync(state.cookieFile, JSON.stringify(cookieArray(20000002)));
    const view = svc.listAccounts();
    assert.equal(view.accounts.length, 1);
    assert.equal(view.accounts[0].name, '页问账号 1');
    assert.equal(view.account.active, true);
  } finally { cleanup(state); }
});
