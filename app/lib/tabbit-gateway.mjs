/**
 * 页问 Tabbit 的本地网关发现与模型元数据。
 *
 * 这里刻意不反向依赖 client-connect：模型目录与接入逻辑引用本模块，本模块只读
 * 环境变量并探测 127.0.0.1 上的 tabbit-gateway，方便独立测试。页问网关没有鉴权，
 * 但只允许回环地址，避免配置写错后把本机令牌发到远端。
 */
export const TABBIT_MODEL_ID = 'tabbit/default';
export const TABBIT_MODEL_NAME = '页问 Tabbit';
export const TABBIT_DEFAULT_GATEWAY_URL = 'http://127.0.0.1:8795';

/** Codex 的两个接入目标共用同一套模型目录；其它客户端不能选择页问。 */
export function isTabbitClient(clientId) {
  return clientId === 'codex' || clientId === 'codex-profile';
}

export function isTabbitModel(model) {
  return model === TABBIT_MODEL_ID;
}

/**
 * 解析网关根地址。`TABBIT_GATEWAY_URL` 优先（可带 /v1），否则用
 * `TABBIT_GATEWAY_PORT`，默认 8795。只接受本机明文 HTTP。
 */
export function tabbitGatewayUrl(env = process.env) {
  const explicit = typeof env.TABBIT_GATEWAY_URL === 'string' ? env.TABBIT_GATEWAY_URL.trim() : '';
  const port = typeof env.TABBIT_GATEWAY_PORT === 'string' && env.TABBIT_GATEWAY_PORT.trim()
    ? env.TABBIT_GATEWAY_PORT.trim()
    : '8795';
  const raw = explicit || `http://127.0.0.1:${port}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`TABBIT_GATEWAY_URL 不是合法 URL：${raw}`);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(host)) {
    throw new Error('TABBIT_GATEWAY_URL 只支持 http://127.0.0.1:<端口>（本机页问网关）');
  }
  if (url.username || url.password) throw new Error('TABBIT_GATEWAY_URL 不应包含用户名或密码');
  let pathname = url.pathname.replace(/\/+$/, '');
  if (pathname === '/v1') pathname = '';
  return `${url.origin}${pathname}`;
}

/** 网关 OpenAI 兼容入口的 base_url（带 /v1）。 */
export function tabbitGatewayBaseUrl(env = process.env) {
  return `${tabbitGatewayUrl(env)}/v1`;
}

/** 用来写进 Codex 模型目录的页问元数据。每次返回新对象，避免调用方改到全局常量。 */
export function tabbitModelInfo() {
  return {
    id: TABBIT_MODEL_ID,
    name: TABBIT_MODEL_NAME,
    context: 64000,
    contextMax: 64000,
    maxOutput: 8192,
    // 空数组而非 null：明确告诉 makeCatalogEntry 不要继承模板的思考档位。
    efforts: [],
    onlyReasoning: false,
    metadataUnknown: false,
    // makeCatalogEntry 据此覆写系统提示与能力开关，见 client-connect.mjs。
    tabbitGateway: true,
  };
}

/**
 * 探测本机页问网关。成功要同时满足 HTTP 200、ok=true、service=tabbit-gateway，
 * 且同一端口声明的模型是 tabbit/default。任何失败都归为“未运行/不可用”，带可读原因。
 *
 * @param {{env?: NodeJS.ProcessEnv, fetchImpl?: typeof fetch, timeoutMs?: number}} [opts]
 */
export async function probeTabbitGateway(opts = {}) {
  const env = opts.env || process.env;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 1200;
  let url;
  let baseUrl;
  try {
    url = tabbitGatewayUrl(env);
    baseUrl = `${url}/v1`;
  } catch (error) {
    return { available: false, url: null, baseUrl: null, error: String(error?.message || error) };
  }
  if (typeof fetchImpl !== 'function') {
    return { available: false, url, baseUrl, error: '当前 Node 没有 fetch（需要 Node 18+）' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${url}/health`, {
      method: 'GET', headers: { accept: 'application/json' }, signal: controller.signal,
    });
    if (!res.ok) {
      return { available: false, url, baseUrl, error: `页问网关健康检查返回 HTTP ${res.status}` };
    }
    const body = await res.json().catch(() => null);
    if (!body || body.ok !== true || body.service !== 'tabbit-gateway') {
      return { available: false, url, baseUrl, error: `${url} 不是页问网关（health 应答不符合）` };
    }
    if (body.model && body.model !== TABBIT_MODEL_ID) {
      return { available: false, url, baseUrl, error: `页问网关模型不匹配：${String(body.model)}` };
    }
    return {
      available: true,
      url,
      baseUrl,
      version: typeof body.version === 'string' ? body.version : null,
      maxPromptChars: Number(body.maxPromptChars) || 0,
    };
  } catch (error) {
    const reason = error?.name === 'AbortError' ? `健康检查超时（${timeoutMs}ms）` : String(error?.message || error);
    return { available: false, url, baseUrl, error: `页问网关未运行（${url}）：${reason}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 页问链路的系统提示。不能沿用普通桥的 “不要用正文写工具调用”：页问没有原生
 * function calling，网关恰恰依赖正文里的 <tool_call> 块。网关本身还会追加上下文、
 * 工具清单和解析规则，这里只给模型必要且稳定的行为约束，尽量短。
 */
export const TABBIT_INSTRUCTIONS = [
  'You are Codex, a coding agent. You and the user share the same workspace and collaborate to achieve the user\'s goals.',
  '',
  'This route uses 页问 Tabbit, a text-only web chat, through a local gateway. It has no native function calling and no image input.',
  'To call a tool, write the call in your final visible answer using exactly this text protocol:',
  '<tool_call>{"name":"<tool name from the supplied tools list>","arguments":{...}}</tool_call>',
  'For a freeform tool, pass its whole payload as the string field "arguments":{"input":"..."}. The gateway parses one or more blocks into real client tool calls; never emit a native tool_calls JSON array or a function-call markup variant.',
  '',
  'Use only tool names that the request actually defines. Never invent tools or claim results before execution. Tool results arrive later as user messages and are the only evidence that a call succeeded. If the request has no tools, answer normally without any <tool_call> block.',
  'Work as a coding agent: inspect the workspace with the provided tools, make focused edits, run checks, and continue until the task is complete or you are truly blocked. Do not put tool calls only in reasoning; they must be in the final answer. Do not claim actions you did not perform.',
  'The gateway may trim old history to fit the page\'s input limit; keep key state in your visible answers and copied files rather than relying on unwritten intentions.',
].join('\n');
