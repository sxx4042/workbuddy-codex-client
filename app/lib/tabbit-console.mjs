/**
 * 页问（Tabbit）控制台的本地后端。
 *
 * 这里只做三件事：管理本机导出的登录 Cookie、查询额度/签到状态、按页问网页端
 * 的签名协议提交每日签到。网关（tabbit-gateway）每次都重新读取
 * `~/.dsh/tabbit-cookies.json`，所以切换账号只需原子替换这份文件，不用重启网关。
 *
 * 凭据只落在本机 `.dsh`；本模块的公开结果会脱敏，绝不把 Cookie/token 返回给页面。
 */
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { probeTabbitGateway } from './tabbit-gateway.mjs';

export const TABBIT_WEB_ORIGIN = 'https://web.tabbit.com';
export const TABBIT_SIGN_KEY_PATH = '/chat/sign-key';
export const TABBIT_STATUS_PATH = '/api/commerce/activity/v1/sign-in/status?scene_codes=daily_sign_in&scene_codes=desktop_pet';
export const TABBIT_SIGN_IN_PATH = '/api/commerce/activity/v1/sign-in';
export const TABBIT_USAGE_PATH = '/api/commerce/quota/v1/usage';

const TABBIT_HOST = 'web.tabbit.com';
const TIME_ZONE = 'Asia/Shanghai';
// 与目前页问网页端/参考实现一致的客户端指纹。它只影响匿名统计与风控匹配，
// 不包含任何用户身份；真正的身份仍是账号自己的 Cookie/token 与签名。
const CLIENT_VERSION = '1.17.16(10117016)';
const CLIENT_ID = '2dd8eb4c1ed9c344d173';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';
const BROWSER_CH_UA = '"Tabbit Browser";v="149", "Chromium";v="149", "Not)A;Brand";v="24"';
const MAX_ACCOUNTS = 20;
const MAX_IMPORT_CHARS = 256 * 1024;

/** 控制台/页问错误：带稳定的 code，服务层据此选 HTTP 状态并给页面可读提示。 */
export class TabbitConsoleError extends Error {
  constructor(message, { code = 'TABBIT_CONSOLE_ERROR', status = 500 } = {}) {
    super(message);
    this.name = 'TabbitConsoleError';
    this.code = code;
    this.status = status;
  }
}

function consoleError(message, code, status = 400) {
  return new TabbitConsoleError(message, { code, status });
}

function isObj(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function stripBom(text) {
  return String(text || '').replace(/^\uFEFF/, '');
}

/** 账号与 Cookie 的存放位置；环境变量覆盖是为了让测试不碰真实 `.dsh`。 */
export function tabbitPaths(env = process.env) {
  const dshHome = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim()
    ? env.DSH_HOME.trim()
    : join(homedir(), '.dsh');
  const cookieFile = typeof env.TABBIT_COOKIE_FILE === 'string' && env.TABBIT_COOKIE_FILE.trim()
    ? env.TABBIT_COOKIE_FILE.trim()
    : join(dshHome, 'tabbit-cookies.json');
  const registryFile = typeof env.TABBIT_ACCOUNTS_FILE === 'string' && env.TABBIT_ACCOUNTS_FILE.trim()
    ? env.TABBIT_ACCOUNTS_FILE.trim()
    : join(dirname(cookieFile), 'tabbit-accounts.json');
  return { cookieFile, registryFile };
}

function hostMatches(domain) {
  const d = String(domain || '').trim().toLowerCase();
  // 与 tabbit.mjs 的 loadCookieHeader 一致：只要 web.tabbit.com 或它自己的父域。
  return d === TABBIT_HOST || (d.startsWith('.') && TABBIT_HOST.endsWith(d));
}

function normalizedExpiry(cookie) {
  const raw = Number(cookie?.expires);
  if (!Number.isFinite(raw) || raw < 0) return null;
  return raw > 1e12 ? raw : raw * 1000;
}

function mapCookie(c) {
  const expires = normalizedExpiry(c);
  return {
    name: String(c.name),
    value: String(c.value),
    domain: String(c.domain || TABBIT_HOST).trim().toLowerCase(),
    path: typeof c.path === 'string' && c.path ? c.path : '/',
    ...(typeof c.secure === 'boolean' ? { secure: c.secure } : {}),
    ...(typeof c.httpOnly === 'boolean' ? { httpOnly: c.httpOnly } : {}),
    ...(typeof c.sameSite === 'string' && c.sameSite ? { sameSite: c.sameSite } : {}),
    expires: expires === null ? -1 : expires / 1000,
  };
}

function normalizeCookieArray(rawList, nowMs) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Map();
  let sawExpiredToken = false;
  for (const item of rawList) {
    if (!isObj(item) || typeof item.name !== 'string' || item.value == null) continue;
    const name = item.name.trim();
    const value = String(item.value);
    if (!name || !value) continue;
    const domain = String(item.domain || '').trim().toLowerCase();
    if (!hostMatches(domain)) continue;
    const expiry = normalizedExpiry(item);
    if (expiry !== null && expiry <= nowMs) {
      if (name === 'token') sawExpiredToken = true;
      continue;
    }
    const normalized = mapCookie({ ...item, name, value, domain });
    // 同一 name+domain+path 只保留一个（后面覆盖前面），避免拼出重复 Cookie。
    seen.set(`${normalized.name}\u0000${normalized.domain}\u0000${normalized.path}`, normalized);
  }
  const cookies = [...seen.values()];
  return { cookies, sawExpiredToken };
}

function decodeJwtClaims(token) {
  try {
    const pieces = String(token || '').split('.');
    if (pieces.length < 2) return {};
    const text = Buffer.from(pieces[1], 'base64url').toString('utf8');
    const payload = JSON.parse(text);
    return isObj(payload) ? payload : {};
  } catch {
    return {};
  }
}

function userIdFromJwt(token) {
  const claims = decodeJwtClaims(token);
  for (const key of ['user_id', 'uid', 'sub', 'userId']) {
    const v = claims[key];
    if ((typeof v === 'string' || typeof v === 'number') && String(v).trim()) return String(v).trim();
  }
  if (isObj(claims.data)) {
    for (const key of ['user_id', 'uid', 'sub', 'userId']) {
      const v = claims.data[key];
      if ((typeof v === 'string' || typeof v === 'number') && String(v).trim()) return String(v).trim();
    }
  }
  return '';
}

function jwtExpiryMs(token) {
  const exp = Number(decodeJwtClaims(token).exp);
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
}

/**
 * 把一组浏览器 Cookie 收敛成可用的登录态。只保留 web.tabbit.com 的未过期项；
 * 输出里的 header 可直接用于请求，但仍属于机密，调用方绝不能原样回给页面。
 */
function summarizeCookies(rawList, nowMs) {
  const { cookies, sawExpiredToken } = normalizeCookieArray(rawList, nowMs);
  const tokenCookie = cookies.find((c) => c.name === 'token');
  if (!tokenCookie) {
    throw sawExpiredToken
      ? consoleError('页问登录已过期，请重新在页问浏览器登录并导入新的 Cookie。', 'COOKIE_EXPIRED')
      : consoleError('Cookie 中没有有效的 web.tabbit.com token，请导入页问登录后的 Cookie JSON 或 Cookie 头。', 'NO_COOKIE');
  }
  if (tokenCookie.value.length > 32768) throw consoleError('页问 token 过长，Cookie 格式无效。', 'INVALID_COOKIE');
  let userId = cookies.find((c) => c.name === 'user_id')?.value || '';
  if (!userId) userId = userIdFromJwt(tokenCookie.value);
  if (!userId) throw consoleError('Cookie 缺少 user_id，且 token 中也读不到用户标识。', 'INVALID_COOKIE');
  if (!cookies.some((c) => c.name === 'user_id')) {
    cookies.push({
      name: 'user_id', value: userId, domain: TABBIT_HOST, path: '/', expires: -1,
    });
  }
  // 网页端发出的 Cookie 还带这几个非敏感默认项，签名接口沿用同样的形状。
  for (const [name, value] of [['SAPISID', userId], ['managed', 'tab_browser'], ['NEXT_LOCALE', 'zh']]) {
    if (!cookies.some((c) => c.name === name)) {
      cookies.push({ name, value, domain: TABBIT_HOST, path: '/', expires: -1 });
    }
  }
  const cookieExpiry = normalizedExpiry(tokenCookie);
  const jwtExpiry = jwtExpiryMs(tokenCookie.value);
  let expiresAt = null;
  if (cookieExpiry !== null && jwtExpiry !== null) expiresAt = Math.min(cookieExpiry, jwtExpiry);
  else expiresAt = cookieExpiry ?? jwtExpiry;
  if (expiresAt !== null && expiresAt <= nowMs) {
    throw consoleError('页问登录已过期，请重新在页问浏览器登录并导入新的 Cookie。', 'COOKIE_EXPIRED');
  }
  return {
    cookies: cookies.map(mapCookie),
    header: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
    userId,
    expiresAt,
  };
}

function cookiesFromHeader(text) {
  let header = String(text || '').trim();
  if (/^cookie\s*:/i.test(header)) header = header.replace(/^cookie\s*:/i, '').trim();
  if (!header || !header.includes('=')) {
    throw consoleError('Cookie 头格式无效：应类似 token=...; user_id=...。', 'INVALID_COOKIE');
  }
  const out = [];
  for (const line of header.split(/\r?\n/)) {
    for (const part of line.split(';')) {
      const piece = part.trim();
      if (!piece || piece.startsWith('$')) continue;
      const eq = piece.indexOf('=');
      if (eq <= 0) continue;
      const name = piece.slice(0, eq).trim();
      const value = piece.slice(eq + 1).trim();
      if (!name || !value) continue;
      out.push({ name, value, domain: TABBIT_HOST, path: '/', expires: -1 });
    }
  }
  return out;
}

/**
 * 接受：页问导出的 Cookie JSON 数组 / `{cookies:[...]}` / 裸 Cookie 头字符串 /
 * 已解析的对象。返回包含 cookies、userId、expiresAt 的登录态，不打印任何值。
 */
export function parseCookieInput(input, { now = Date.now() } = {}) {
  if (typeof input === 'string') {
    if (input.length > MAX_IMPORT_CHARS) throw consoleError('Cookie 内容过大。', 'COOKIE_TOO_LARGE');
    let text = stripBom(input).trim();
    if (!text) throw consoleError('Cookie 内容为空。', 'NO_COOKIE');
    if (text.startsWith('[') || text.startsWith('{')) {
      let parsed;
      try { parsed = JSON.parse(text); } catch {
        throw consoleError('Cookie JSON 无法解析，请确认选的是页问导出的 Cookie 文件。', 'INVALID_COOKIE');
      }
      return parseCookieInput(parsed, { now });
    }
    return summarizeCookies(cookiesFromHeader(text), now);
  }
  if (Array.isArray(input)) return summarizeCookies(input, now);
  if (isObj(input)) {
    if (Array.isArray(input.cookies)) return summarizeCookies(input.cookies, now);
    if (typeof input.cookie === 'string') return parseCookieInput(input.cookie, { now });
    if (Array.isArray(input.data?.cookies)) return summarizeCookies(input.data.cookies, now);
    if (typeof input.name === 'string' && 'value' in input) return summarizeCookies([input], now);
  }
  throw consoleError('未识别 Cookie 格式：请导入页问导出的 JSON 文件，或粘贴 Cookie 头。', 'INVALID_COOKIE');
}

export function maskUserId(userId) {
  const s = String(userId || '');
  if (!s) return '未识别';
  if (s.length <= 4) return `${s[0] || '*'}***`;
  if (/^\d{7,}$/.test(s)) return `${s.slice(0, 3)}***${s.slice(-2)}`;
  return `${s.slice(0, 4)}***${s.slice(-2)}`;
}

function cleanName(raw, fallback) {
  const s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return s || fallback;
}

function atomicWrite(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, file);
  } catch (error) {
    try { writeFileSync(file, text, 'utf8'); } catch { /* 原错误更有用 */ }
    try { if (existsSync(tmp)) { /* 临时文件不暴露到静态目录（点开头文件也会被 serveStatic 拒绝）。 */ } } catch { /* 忽略 */ }
    throw error;
  }
}

function saveStore(paths, store) {
  store.version = 1;
  atomicWrite(paths.registryFile, `${JSON.stringify(store, null, 2)}\n`);
}

function readCookieFile(file, now) {
  const text = readFileSync(file, 'utf8');
  let parsed;
  try { parsed = JSON.parse(stripBom(text)); } catch {
    throw consoleError('现有页问 Cookie 文件不是合法 JSON。', 'INVALID_COOKIE');
  }
  return parseCookieInput(parsed, { now });
}

/**
 * 读取（必要时初始化）账户库。第一次运行会把当前 tabbit-cookies.json 播种成
 * 「当前登录」账号；此后切换账号只写活动 Cookie 文件，不改网关代码。
 */
function openStore(paths, nowMs) {
  let store = null;
  let warning = '';
  if (existsSync(paths.registryFile)) {
    try {
      const parsed = JSON.parse(stripBom(readFileSync(paths.registryFile, 'utf8')));
      if (!isObj(parsed) || !Array.isArray(parsed.accounts)) throw new Error('账户库格式无效');
      store = {
        version: 1,
        activeId: typeof parsed.activeId === 'string' ? parsed.activeId : null,
        accounts: parsed.accounts.filter((a) => isObj(a) && typeof a.id === 'string' && typeof a.userId === 'string' && Array.isArray(a.cookies)),
      };
      if (store.activeId && !store.accounts.some((a) => a.id === store.activeId)) store.activeId = null;
      if (!store.activeId && store.accounts.length) store.activeId = store.accounts[0].id;
    } catch (error) {
      throw consoleError(`页问账户库读取失败（${paths.registryFile}）：${error.message}`, 'ACCOUNT_STORE_ERROR', 500);
    }
  } else {
    store = { version: 1, activeId: null, accounts: [] };
    if (existsSync(paths.cookieFile)) {
      try {
        const info = readCookieFile(paths.cookieFile, nowMs);
        const id = randomUUID();
        store.accounts.push({ id, name: '当前登录', userId: info.userId, cookies: info.cookies, createdAt: new Date(nowMs).toISOString(), expiresAtMs: info.expiresAt || null });
        store.activeId = id;
      } catch (error) {
        warning = error.message || String(error);
      }
    } else {
      warning = '还没有页问登录 Cookie：请先导入一个账号。';
    }
    saveStore(paths, store);
    return { store, warning };
  }

  // 用户在浏览器重新导出、覆盖了活动 cookie 文件时，自动把新登录同步进账户库。
  // 直接比对 cookie 文件与活动账号，不依赖文件 mtime（Windows 时间戳粒度可能相同）。
  try {
    if (existsSync(paths.cookieFile)) {
      const info = readCookieFile(paths.cookieFile, nowMs);
      const active = activeAccount(store);
      let activeHeader = '';
      if (active) {
        try { activeHeader = summarizeCookies(active.cookies, nowMs).header; } catch { /* 旧登录失效时仍允许被外部刷新覆盖 */ }
      }
      const sameAsActive = !!active && active.userId === info.userId && activeHeader === info.header;
      if (!sameAsActive) {
        let account = store.accounts.find((a) => a.userId === info.userId);
        if (!account) {
          account = {
            id: randomUUID(), name: cleanName('', `页问账号 ${store.accounts.length + 1}`),
            userId: info.userId, cookies: info.cookies,
            createdAt: new Date(nowMs).toISOString(), expiresAtMs: info.expiresAt || null,
          };
          store.accounts.push(account);
        } else {
          account.cookies = info.cookies;
          account.expiresAtMs = info.expiresAt || null;
        }
        store.activeId = account.id;
        saveStore(paths, store);
      }
    }
  } catch {
    // 外部文件可能暂时是半截/失效的；保留账户库里的旧登录，不让一次坏文件抹掉账号。
  }
  return { store, warning };
}

function activeAccount(store) {
  return store.accounts.find((a) => a.id === store.activeId) || null;
}

function accountInfo(account, activeId, nowMs) {
  let loginOk = true;
  let expiresAt = account.expiresAtMs || null;
  let loginError = '';
  try {
    const info = summarizeCookies(account.cookies, nowMs);
    expiresAt = info.expiresAt;
  } catch (error) {
    loginOk = false;
    loginError = error.message || String(error);
  }
  return {
    id: account.id,
    name: account.name,
    userId: maskUserId(account.userId),
    active: account.id === activeId,
    loginOk,
    ...(loginError ? { loginError } : {}),
    expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
  };
}

function publicStore(store, nowMs) {
  const accounts = store.accounts.map((a) => accountInfo(a, store.activeId, nowMs));
  const account = accounts.find((a) => a.active) || null;
  return { accounts, account };
}

/** 原子写活动 Cookie 文件；网关每次对话都会重新读取它，无需重启。 */
function writeActiveCookieFile(paths, info) {
  atomicWrite(paths.cookieFile, `${JSON.stringify(info.cookies, null, 2)}\n`);
}

// ── 页问网页端客户端（签名/状态/签到） ─────────────────────────────────────

function requestError(message, code, status = 0) {
  return new TabbitConsoleError(message, { code, status });
}

function upstreamText(payload) {
  if (!isObj(payload)) return '';
  for (const key of ['message', 'msg', 'detail', 'error_message', 'displayTips', 'error']) {
    const v = payload[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (isObj(v) && typeof v.message === 'string' && v.message.trim()) return v.message.trim();
  }
  return '';
}

function sanitized(text, secrets) {
  let out = String(text || '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 8) out = out.split(secret).join('<redacted>');
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, 240);
}

function sha256hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** 与页问网页端一致的请求签名：HMAC-SHA256(sign_key, `${ts}.${uuid}.${sha256(body)}`)。 */
export function signatureHeaders(signKey, body, { now = Date.now(), requestUuid = randomUUID() } = {}) {
  const timestamp = String(now);
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : '', 'utf8');
  const message = `${timestamp}.${requestUuid}.${sha256hex(payload)}`;
  return {
    'x-timestamp': timestamp,
    'x-signature': requestUuid,
    'x-nonce': createHmac('sha256', String(signKey)).update(message).digest('hex'),
  };
}

function deviceId(uid) {
  const digest = createHash('sha256').update(`tabbit-device:${uid}`).digest().subarray(0, 16);
  digest[6] = (digest[6] & 0x0f) | 0x40;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const text = digest.toString('hex');
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20, 32)}`;
}

function uniqueUuid(defaultBrowser, nowMs) {
  const raw = randomBytes(32);
  const seconds = Math.max(0, Math.floor(nowMs / 1000));
  const timestamp = seconds.toString(16).padStart(8, '0').slice(-8);
  const positions = [2, 7, 11, 14, 18, 21, 25, 28];
  const digits = '0123456789abcdef';
  const nonOne = '023456789abcdef';
  let text = '';
  for (let i = 0; i < 32; i += 1) {
    if (positions.includes(i)) text += timestamp[positions.indexOf(i)];
    else if (i === 5) text += defaultBrowser ? '1' : nonOne[raw[i] % nonOne.length];
    else text += digits[raw[i] % digits.length];
  }
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20, 32)}`;
}

/**
 * 页问网页端最小客户端。公开给测试便于验证签名 headers；控制台其余代码只用
 * summary/checkIn。密码学由 Node 内置 crypto 完成，无第三方依赖。
 */
export class TabbitWebClient {
  constructor(credentials, { fetchImpl = globalThis.fetch, now = () => Date.now(), timeoutMs = 15000 } = {}) {
    this.credentials = credentials;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.signKeyPromise = null;
  }

  secrets() {
    return [this.credentials.header, this.credentials.cookies?.find((c) => c.name === 'token')?.value || ''];
  }

  baseHeaders(refererPath = '/member/usage') {
    const uid = this.credentials.userId;
    return {
      'User-Agent': BROWSER_UA,
      'sec-ch-ua': BROWSER_CH_UA,
      'sec-ch-ua-platform': '"Windows"',
      'sec-ch-ua-mobile': '?0',
      'x-chrome-id-consistency-request': `version=1,client_id=${CLIENT_ID},device_id=${deviceId(uid)},sync_account_id=${uid},signin_mode=all_accounts,signout_mode=show_confirmation`,
      referer: `${TABBIT_WEB_ORIGIN}${refererPath}`,
      Origin: TABBIT_WEB_ORIGIN,
      'x-req-ctx': Buffer.from(CLIENT_VERSION, 'utf8').toString('base64'),
      'unique-uuid': uniqueUuid(true, this.now()),
    };
  }

  async rawFetch(path, headers, { method = 'GET', body } = {}) {
    if (typeof this.fetchImpl !== 'function') throw requestError('当前 Node 没有 fetch（需要 Node 18+）。', 'NO_FETCH');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res;
    try {
      res = await this.fetchImpl(`${TABBIT_WEB_ORIGIN}${path}`, {
        method, headers, body, signal: controller.signal, redirect: 'manual',
      });
    } catch (error) {
      const aborted = error?.name === 'AbortError' || controller.signal.aborted;
      throw requestError(aborted ? '连接页问超时，请稍后重试。' : `连不上页问：${error?.cause?.code || error?.message || error}`, aborted ? 'TIMEOUT' : 'NETWORK');
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text().catch(() => '');
    return { res, text };
  }

  parseOrThrow(res, text, what) {
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    if (res.status === 401 || res.status === 403) {
      throw requestError(`页问登录已失效（HTTP ${res.status}），请重新导入该账号的 Cookie。`, 'AUTH_EXPIRED', res.status);
    }
    if (res.status === 409) throw requestError('页问会话冲突，请稍后重试。', 'CONFLICT', res.status);
    if (res.status === 429) throw requestError('页问请求过于频繁，请稍后重试。', 'RATE_LIMITED', res.status);
    if (res.status === 492) throw requestError('页问账号额度或会员权限不足（HTTP 492）。', 'QUOTA_EXHAUSTED', res.status);
    if (!res.ok) {
      const detail = sanitized(upstreamText(payload) || text, this.secrets());
      throw requestError(`页问${what || '接口'}返回 HTTP ${res.status}${detail ? `：${detail}` : ''}`, 'UPSTREAM', res.status);
    }
    if (!isObj(payload)) throw requestError(`页问${what || '接口'}返回了无法识别的内容。`, 'CONTRACT', res.status);
    return payload;
  }

  async signKey(refresh = false) {
    if (this.signKeyPromise && !refresh) return this.signKeyPromise;
    const promise = (async () => {
      const headers = {
        ...this.baseHeaders('/'),
        Accept: 'text/plain',
        Cookie: this.credentials.header,
      };
      const { res, text } = await this.rawFetch(TABBIT_SIGN_KEY_PATH, headers);
      if (res.status === 401 || res.status === 403) throw requestError(`页问登录已失效（HTTP ${res.status}），请重新导入该账号的 Cookie。`, 'AUTH_EXPIRED', res.status);
      if (!res.ok) throw requestError(`获取页问签名 key 失败（HTTP ${res.status}）。`, 'UPSTREAM', res.status);
      const key = text.trim();
      if (!key || key.length > 512 || /[\r\n<>{}"\s]/.test(key)) throw requestError('页问返回的签名 key 格式无效。', 'CONTRACT');
      return key;
    })();
    this.signKeyPromise = promise;
    try { return await promise; } catch (error) { this.signKeyPromise = null; throw error; }
  }

  async signedRequest(path, { method = 'GET', body, refererPath = '/member/usage' } = {}) {
    const signKey = await this.signKey();
    const bodyBytes = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body), 'utf8');
    const headers = {
      ...this.baseHeaders(refererPath),
      ...signatureHeaders(signKey, bodyBytes, { now: this.now() }),
      'trace-id': randomUUID(),
      Cookie: this.credentials.header,
      Authorization: `Bearer ${this.credentials.cookies.find((c) => c.name === 'token').value}`,
      Accept: 'application/json',
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    };
    const { res, text } = await this.rawFetch(path, headers, { method, body: body === undefined ? undefined : bodyBytes });
    return this.parseOrThrow(res, text, '签到服务');
  }

  async plainJson(path, refererPath = '/member/usage') {
    const headers = {
      ...this.baseHeaders(refererPath),
      Cookie: this.credentials.header,
      Accept: 'application/json',
    };
    const { res, text } = await this.rawFetch(path, headers);
    return this.parseOrThrow(res, text, '额度服务');
  }

  fetchStatus() {
    return this.plainJson(TABBIT_STATUS_PATH, '/member/usage');
  }

  fetchQuota() {
    const query = new URLSearchParams({ user_id: this.credentials.userId, timezone: TIME_ZONE }).toString();
    return this.plainJson(`${TABBIT_USAGE_PATH}?${query}`, '/');
  }

  fetchStatusSigned() {
    return this.signedRequest(TABBIT_STATUS_PATH, { refererPath: '/member/usage' });
  }

  fetchQuotaSigned() {
    const query = new URLSearchParams({ user_id: this.credentials.userId, timezone: TIME_ZONE }).toString();
    return this.signedRequest(`${TABBIT_USAGE_PATH}?${query}`, { refererPath: '/' });
  }

  submitDailySignIn(payload) {
    return this.signedRequest(TABBIT_SIGN_IN_PATH, { method: 'POST', body: payload, refererPath: '/member/usage' });
  }
}

function resultList(payload) {
  if (Array.isArray(payload?.results)) return payload.results;
  if (Array.isArray(payload?.data?.results)) return payload.data.results;
  return null;
}

function findScene(payload, code) {
  const list = resultList(payload) || [];
  return list.find((entry) => isObj(entry) && entry.scene_code === code) || null;
}

function sceneSummary(entry) {
  if (!isObj(entry)) return null;
  const truthy = (v) => v === true || v === 1 || v === '1' || v === 'true';
  return {
    sceneCode: String(entry.scene_code || ''),
    activityOpen: entry.activity_open === undefined ? true : truthy(entry.activity_open),
    signedToday: truthy(entry.signed_today),
    signedDays: Number(entry.signed_days) || 0,
    totalSignedDays: Number(entry.total_signed_days) || 0,
    canAdopt: entry.can_adopt === true,
  };
}

/** 把页问 status 的 v1 契约转成页面能直接消费的小对象；缺关键字段会明确报错。 */
export function summarizeStatus(payload) {
  if (!isObj(payload) || !Array.isArray(resultList(payload))) {
    throw requestError('页问签到状态响应格式异常。', 'CONTRACT');
  }
  const daily = sceneSummary(findScene(payload, 'daily_sign_in'));
  if (!daily) throw requestError('页问签到状态里没有每日签到项，接口可能已变化。', 'CONTRACT');
  const pet = sceneSummary(findScene(payload, 'desktop_pet'));
  return {
    ok: true,
    date: typeof payload.sign_in_date === 'string' ? payload.sign_in_date : null,
    activityOpen: daily.activityOpen,
    signedToday: daily.signedToday,
    signedDays: daily.signedDays,
    totalSignedDays: daily.totalSignedDays,
    daily,
    desktopPet: pet,
  };
}

function usagePercent(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const n = Number(raw.replace(/%$/, ''));
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

/** 把额度接口的 usage_percentage 等字段整理出来；百分比与重置时间是显示用的摘要。 */
export function summarizeQuota(payload, { now = Date.now() } = {}) {
  if (!isObj(payload)) throw requestError('页问额度响应格式异常。', 'CONTRACT');
  const data = isObj(payload.data) ? { ...payload, ...payload.data } : payload;
  const rawUsage = data.usage_percentage ?? data.usage;
  const n = usagePercent(rawUsage);
  if (n === null) throw requestError('页问额度响应缺少 usage_percentage。', 'CONTRACT');
  const rawHours = data.remaining_reset_hours ?? data.remaining_reset_minutes / 60;
  const hours = Number(rawHours);
  const resetAt = Number.isFinite(hours) ? new Date(now + hours * 3600000).toISOString() : null;
  const plan = Array.isArray(data.membership_plan_details) ? data.membership_plan_details.find(isObj) : null;
  return {
    ok: true,
    usagePercentage: `${n.toFixed(2)}%`,
    usageNumber: n,
    remainingResetHours: Number.isFinite(hours) ? Math.round(hours * 100) / 100 : null,
    resetAt,
    cycleStart: typeof data.current_cycle_start === 'string' ? data.current_cycle_start : null,
    cycleEnd: typeof data.current_cycle_end === 'string' ? data.current_cycle_end : null,
    memberLevel: typeof data.member_level === 'string' ? data.member_level : null,
    planName: plan && typeof plan.plan_display_name === 'string' ? plan.plan_display_name : null,
    isSubscription: data.is_subscription === true,
  };
}

function failureOf(error) {
  const code = typeof error?.code === 'string' ? error.code : 'UPSTREAM';
  return { ok: false, code, error: sanitized(error?.message || String(error), []) };
}

const checkinInFlight = new Map();

/**
 * 创建一个控制台服务实例（无全局状态；同一账户的签到在进程内去重）。
 * options 可注入 env/fetch/now 供测试隔离真实账号与网络。
 */
export function createTabbitConsole(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = options.now || (() => Date.now());
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000;
  const paths = tabbitPaths(env);

  function storeNow() {
    return openStore(paths, now());
  }

  function findAccount(store, accountId) {
    if (accountId) {
      const found = store.accounts.find((a) => a.id === accountId);
      if (!found) throw consoleError('找不到该页问账号，可能已被删除。', 'ACCOUNT_NOT_FOUND', 404);
      return found;
    }
    return activeAccount(store);
  }

  return {
    paths,

    listAccounts() {
      const { store, warning } = storeNow();
      return { ok: true, ...publicStore(store, now()), ...(warning ? { warning } : {}) };
    },

    async overview() {
      const { store, warning } = storeNow();
      const nowMs = now();
      const gateway = await probeTabbitGateway({ env, fetchImpl, timeoutMs: 1200 });
      const publicView = publicStore(store, nowMs);
      const result = {
        ok: true,
        updatedAt: new Date(nowMs).toISOString(),
        gateway: {
          available: gateway.available === true,
          url: gateway.url || null,
          ...(gateway.version ? { version: gateway.version } : {}),
          ...(gateway.error ? { error: gateway.error } : {}),
        },
        ...publicView,
        ...(warning ? { warning } : {}),
      };
      const active = activeAccount(store);
      if (!active) {
        const error = warning || '还没有页问账号，请先导入登录 Cookie。';
        return { ...result, quota: { ok: false, code: 'NO_ACCOUNT', error }, checkin: { ok: false, code: 'NO_ACCOUNT', error } };
      }
      let creds;
      try {
        creds = summarizeCookies(active.cookies, nowMs);
      } catch (error) {
        const fail = failureOf(error);
        return { ...result, quota: fail, checkin: fail };
      }
      const client = new TabbitWebClient(creds, { fetchImpl, now, timeoutMs });
      const [quota, status] = await Promise.allSettled([client.fetchQuotaSigned(), client.fetchStatusSigned()]);
      if (quota.status === 'fulfilled') {
        try { result.quota = summarizeQuota(quota.value, { now: nowMs }); } catch (error) { result.quota = failureOf(error); }
      } else result.quota = failureOf(quota.reason);
      if (status.status === 'fulfilled') {
        try { result.checkin = summarizeStatus(status.value); } catch (error) { result.checkin = failureOf(error); }
      } else result.checkin = failureOf(status.reason);
      return result;
    },

    addAccount({ name, cookies, activate = true } = {}) {
      const nowMs = now();
      const { store } = storeNow();
      const info = parseCookieInput(cookies, { now: nowMs });
      let account = store.accounts.find((a) => a.userId === info.userId);
      let updated = false;
      if (account) {
        updated = true;
        account.cookies = info.cookies;
        account.expiresAtMs = info.expiresAt || null;
        if (name) account.name = cleanName(name, account.name);
      } else {
        if (store.accounts.length >= MAX_ACCOUNTS) throw consoleError(`最多保存 ${MAX_ACCOUNTS} 个页问账号。`, 'TOO_MANY_ACCOUNTS');
        account = {
          id: randomUUID(),
          name: cleanName(name, `页问账号 ${store.accounts.length + 1}`),
          userId: info.userId,
          cookies: info.cookies,
          createdAt: new Date(nowMs).toISOString(),
          expiresAtMs: info.expiresAt || null,
        };
        store.accounts.push(account);
      }
      if (activate !== false) {
        store.activeId = account.id;
        writeActiveCookieFile(paths, info);
      }
      saveStore(paths, store);
      return { ok: true, updated, activated: activate !== false, ...publicStore(store, nowMs) };
    },

    activateAccount({ id } = {}) {
      const nowMs = now();
      const { store } = storeNow();
      const account = findAccount(store, id);
      if (!account) throw consoleError('还没有可切换的页问账号。', 'NO_ACCOUNT', 400);
      let info;
      try { info = summarizeCookies(account.cookies, nowMs); } catch (error) {
        throw consoleError(error.message, error.code || 'COOKIE_EXPIRED', 400);
      }
      store.activeId = account.id;
      account.lastUsedAt = new Date(nowMs).toISOString();
      writeActiveCookieFile(paths, info);
      saveStore(paths, store);
      return { ok: true, ...publicStore(store, nowMs) };
    },

    renameAccount({ id, name } = {}) {
      const { store } = storeNow();
      const account = findAccount(store, id);
      if (!account) throw consoleError('还没有可重命名的页问账号。', 'NO_ACCOUNT', 400);
      account.name = cleanName(name, account.name);
      saveStore(paths, store);
      return { ok: true, ...publicStore(store, now()) };
    },

    removeAccount({ id } = {}) {
      const { store } = storeNow();
      const account = findAccount(store, id);
      if (!account) throw consoleError('还没有可删除的页问账号。', 'NO_ACCOUNT', 400);
      if (store.accounts.length <= 1) throw consoleError('至少保留一个页问账号。', 'LAST_ACCOUNT', 400);
      if (store.activeId === account.id) throw consoleError('正在使用的账号不能删除，请先切换到其它账号。', 'ACTIVE_ACCOUNT', 400);
      store.accounts = store.accounts.filter((a) => a.id !== account.id);
      saveStore(paths, store);
      return { ok: true, ...publicStore(store, now()) };
    },

    async checkIn({ accountId } = {}) {
      const { store } = storeNow();
      const account = findAccount(store, accountId);
      if (!account) throw consoleError('还没有页问账号，请先导入登录 Cookie。', 'NO_ACCOUNT', 400);
      const key = `${paths.registryFile}\u0000${account.id}`;
      if (checkinInFlight.has(key)) return checkinInFlight.get(key);
      const task = (async () => {
        const nowMs = now();
        let creds;
        try { creds = summarizeCookies(account.cookies, nowMs); } catch (error) {
          return { ok: false, code: error.code || 'COOKIE_EXPIRED', error: error.message || String(error), outcome: 'auth_failed' };
        }
        const client = new TabbitWebClient(creds, { fetchImpl, now, timeoutMs });
        try {
          const before = summarizeStatus(await client.fetchStatusSigned());
          if (!before.activityOpen) {
            return { ok: true, neutral: true, succeeded: false, outcome: 'activity_closed', message: '今日签到活动未开启。', status: before };
          }
          if (before.signedToday) {
            return { ok: true, neutral: true, succeeded: false, outcome: 'already_signed', message: '今日已签到。', status: before };
          }
          let usage = '0.00%';
          try {
            usage = summarizeQuota(await client.fetchQuotaSigned(), { now: nowMs }).usagePercentage;
          } catch (error) {
            if (error.code === 'AUTH_EXPIRED') throw error;
            // 参考实现：额度读取失败不阻断签到，按 0.00% 提交，最终以状态回读为准。
          }
          const payload = { request_no: randomUUID(), scene_codes: ['daily_sign_in'], usage_percentage: usage };
          const signed = await client.submitDailySignIn(payload);
          const entry = findScene(signed, 'daily_sign_in');
          const resultText = String(entry?.sign_in_result || '').trim();
          if (resultText === 'already_signed') {
            return { ok: true, neutral: true, succeeded: false, outcome: 'already_signed', message: '今日已签到。', status: before };
          }
          if (resultText !== 'success') {
            return {
              ok: false, neutral: false, succeeded: false, outcome: 'failed',
              code: 'CHECKIN_FAILED',
              error: `页问未确认签到成功${resultText ? `（${resultText.slice(0, 80)}）` : '（响应缺少 sign_in_result）'}，请稍后刷新状态确认。`,
              status: before,
            };
          }
          const reward = sanitized(entry?.usage_reward_result || '', client.secrets());
          let after = null;
          try { after = summarizeStatus(await client.fetchStatusSigned()); } catch { /* 回读失败按待确认处理 */ }
          if (!after) {
            return {
              ok: true, neutral: true, succeeded: false, outcome: 'pending_confirmation',
              message: '签到请求已受理，但状态回读失败，请稍后刷新确认。', reward, status: before,
            };
          }
          if (!after.signedToday) {
            return {
              ok: true, neutral: true, succeeded: false, outcome: 'pending_confirmation',
              message: '签到请求已受理，但状态回读尚未显示今日已签，请稍后刷新确认。', reward, status: after,
            };
          }
          return { ok: true, neutral: false, succeeded: true, outcome: 'success', message: '签到成功，状态回读已确认。', reward, status: after };
        } catch (error) {
          return {
            ok: false, neutral: false, succeeded: false, code: typeof error?.code === 'string' ? error.code : 'UPSTREAM',
            outcome: error?.code === 'AUTH_EXPIRED' ? 'auth_failed' : 'failed',
            error: sanitized(error?.message || String(error), client.secrets()),
          };
        }
      })();
      checkinInFlight.set(key, task);
      try { return await task; } finally { checkinInFlight.delete(key); }
    },
  };
}
