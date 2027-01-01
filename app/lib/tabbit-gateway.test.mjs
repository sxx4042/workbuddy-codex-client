/**
 * 页问 Tabbit 在控制台侧的行为测试：网关探测、Codex 专属可见性、目录重算与保存校验。
 * 全部离线；不连真实网关，也不动真实用户的 Codex 配置。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// config.mjs / client-connect.mjs 在导入时读环境变量。测试进程使用独立的家目录和
// 数据目录（node --test 每个测试文件是独立进程），因此不会读写真机上的令牌或配置。
const sandbox = mkdtempSync(join(tmpdir(), 'workbuddy-tabbit-test-'));
const codexDir = join(sandbox, 'codex');
mkdirSync(codexDir, { recursive: true });
process.env.USERPROFILE = sandbox;
process.env.HOME = sandbox;
process.env.LOCALAPPDATA = sandbox;
process.env.WORKBUDDY_DATA_DIR = join(sandbox, 'data');
process.env.CODEX_HOME = codexDir;
process.env.WORKBUDDY_HOST = '127.0.0.1';
process.env.WORKBUDDY_PORT = '1';
process.env.TABBIT_GATEWAY_PORT = '1';
process.env.TABBIT_GATEWAY_URL = '';

const gateway = await import('./tabbit-gateway.mjs');
const connect = await import('./client-connect.mjs');

const { TABBIT_MODEL_ID, TABBIT_INSTRUCTIONS, tabbitModelInfo, tabbitGatewayUrl, probeTabbitGateway } = gateway;
const { assertModelKnown, assertModelsKnown, resolveModelSelection, contextForClient } = connect;

test.after(() => { rmSync(sandbox, { recursive: true, force: true }); });

test('页问地址只接受本机回环地址，并规范成不带 /v1 的根地址', () => {
  assert.equal(tabbitGatewayUrl({ TABBIT_GATEWAY_PORT: '8795' }), 'http://127.0.0.1:8795');
  assert.equal(tabbitGatewayUrl({ TABBIT_GATEWAY_URL: 'http://localhost:9999/v1/', TABBIT_GATEWAY_PORT: '1' }), 'http://localhost:9999');
  assert.equal(tabbitGatewayUrl({ TABBIT_GATEWAY_URL: 'http://[::1]:8795/v1' }), 'http://[::1]:8795');
  for (const bad of ['https://127.0.0.1:8795', 'http://192.168.1.2:8795', 'http://example.com', 'not a url', 'http://user:pw@127.0.0.1:8795']) {
    assert.throws(() => tabbitGatewayUrl({ TABBIT_GATEWAY_URL: bad }), /TABBIT_GATEWAY_URL/);
  }
});

test('网关探测只认 tabbit-gateway 的健康应答；失败带可读原因而不抛', async () => {
  const good = await probeTabbitGateway({
    env: { TABBIT_GATEWAY_URL: 'http://127.0.0.1:8795/v1' },
    fetchImpl: async (url) => {
      assert.equal(url, 'http://127.0.0.1:8795/health');
      return { ok: true, status: 200, json: async () => ({ ok: true, service: 'tabbit-gateway', version: '0.2.0', model: TABBIT_MODEL_ID, maxPromptChars: 19000 }) };
    },
  });
  assert.equal(good.available, true);
  assert.equal(good.baseUrl, 'http://127.0.0.1:8795/v1');
  assert.equal(good.maxPromptChars, 19000);

  const wrong = await probeTabbitGateway({
    env: {}, timeoutMs: 500,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, service: 'something-else' }) }),
  });
  assert.equal(wrong.available, false);
  assert.match(wrong.error, /不是页问网关/);

  const wrongModel = await probeTabbitGateway({
    env: {}, timeoutMs: 500,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, service: 'tabbit-gateway', model: 'other' }) }),
  });
  assert.equal(wrongModel.available, false);
  assert.match(wrongModel.error, /模型不匹配/);

  const down = await probeTabbitGateway({
    env: {}, timeoutMs: 500,
    fetchImpl: async () => { throw new TypeError('fetch failed'); },
  });
  assert.equal(down.available, false);
  assert.match(down.error, /页问网关未运行/);
  assert.equal(down.baseUrl, 'http://127.0.0.1:8795/v1');
});

test('页问元数据显式关掉思考档位，并带上网关提示标记', () => {
  const info = tabbitModelInfo();
  assert.equal(info.id, 'tabbit/default');
  assert.equal(info.name, '页问 Tabbit');
  assert.deepEqual(info.efforts, []);
  assert.equal(info.tabbitGateway, true);
  assert.match(TABBIT_INSTRUCTIONS, /<tool_call>/);
  assert.match(TABBIT_INSTRUCTIONS, /no native function calling/);
  assert.match(TABBIT_INSTRUCTIONS, /must be in the final answer/);
  assert.match(TABBIT_INSTRUCTIONS, /freeform tool/i);
});

test('页问仅对 Codex 通道开放，且网关不可用时给出明确错误', () => {
  const base = {
    baseUrlOpenAI: 'http://127.0.0.1:8790/v1',
    baseUrlAnthropic: 'http://127.0.0.1:8790',
    models: [{ id: 'wb/model', name: 'WB', context: 128000, maxOutput: 32000 }],
    catalogById: new Map([['wb/model', { id: 'wb/model', name: 'WB', context: 128000, maxOutput: 32000, efforts: ['high'] }]]),
    catalogIds: new Set(['wb/model']),
    tabbit: { available: false, url: 'http://127.0.0.1:8795', baseUrl: 'http://127.0.0.1:8795/v1', error: '页问网关未运行（http://127.0.0.1:8795）：fetch failed' },
  };
  for (const id of ['codex', 'codex-profile']) {
    assert.match(assertModelKnown(TABBIT_MODEL_ID, base, id), /页问网关不可用/);
    assert.match(assertModelsKnown(['wb/model', TABBIT_MODEL_ID], base, id), /页问网关不可用/);
    assert.equal(assertModelKnown('wb/model', base, id), null);
  }
  for (const id of ['claude', 'opencode', undefined]) {
    assert.match(assertModelKnown(TABBIT_MODEL_ID, base, id), /页问仅可用于 Codex/);
    assert.match(assertModelsKnown([TABBIT_MODEL_ID], base, id), /页问仅可用于 Codex/);
  }
  assert.equal(assertModelKnown(null, base, 'codex'), null);
  assert.equal(assertModelsKnown([], base, 'codex'), null);

  const available = {
    ...base,
    tabbit: { available: true, url: 'http://127.0.0.1:8795', baseUrl: 'http://127.0.0.1:8795/v1', model: tabbitModelInfo() },
  };
  assert.equal(assertModelKnown(TABBIT_MODEL_ID, available, 'codex'), null);
  assert.equal(assertModelKnown(TABBIT_MODEL_ID, available, 'codex-profile'), null);
  assert.equal(assertModelsKnown(['wb/model', TABBIT_MODEL_ID], available, 'codex'), null);
  assert.match(assertModelsKnown(['wb/model', 'no/such-model'], available, 'codex'), /未知的模型：no\/such-model/);
});

test('选择页问（含与 WorkBuddy 混选）时 Codex 的 OpenAI base_url 改指网关，其它客户端不变', () => {
  const base = {
    token: 'local-test', baseUrlOpenAI: 'http://127.0.0.1:8790/v1', baseUrlAnthropic: 'http://127.0.0.1:8790',
    models: [{ id: 'wb/model', name: 'WB', context: 128000, maxOutput: 32000, efforts: ['high'] }],
    catalogById: new Map([['wb/model', { id: 'wb/model', name: 'WB', context: 128000, maxOutput: 32000, efforts: ['high'] }]]),
    catalogIds: new Set(['wb/model']),
    anthropicFastModel: 'wb/fast', running: true,
    tabbit: { available: true, url: 'http://127.0.0.1:8795', baseUrl: 'http://127.0.0.1:8795/v1', model: tabbitModelInfo() },
  };
  const tabbitMeta = resolveModelSelection(base, [TABBIT_MODEL_ID])[0];
  assert.equal(tabbitMeta.id, TABBIT_MODEL_ID);
  assert.equal(tabbitMeta.context, 64000);
  assert.deepEqual(tabbitMeta.efforts, []);
  assert.equal(tabbitMeta.tabbitGateway, true);

  const only = contextForClient(base, 'codex', TABBIT_MODEL_ID, [TABBIT_MODEL_ID]);
  assert.equal(only.baseUrlOpenAI, 'http://127.0.0.1:8795/v1');
  assert.equal(only.model, TABBIT_MODEL_ID);
  assert.deepEqual(only.models.map((m) => m.id), [TABBIT_MODEL_ID]);
  assert.equal(only.reasoningEffort, null);

  const mixed = contextForClient(base, 'codex', 'wb/model', [TABBIT_MODEL_ID, 'wb/model']);
  assert.equal(mixed.baseUrlOpenAI, 'http://127.0.0.1:8795/v1', '混选时也必须走能代理所有模型的网关');
  assert.equal(mixed.model, 'wb/model');
  assert.deepEqual(mixed.models.map((m) => m.id), [TABBIT_MODEL_ID, 'wb/model']);

  const laterAdded = contextForClient(base, 'codex-profile', TABBIT_MODEL_ID, ['wb/model']);
  assert.equal(laterAdded.baseUrlOpenAI, 'http://127.0.0.1:8795/v1');
  assert.deepEqual(laterAdded.models.map((m) => m.id), ['wb/model', TABBIT_MODEL_ID]);

  const claude = contextForClient(base, 'claude', 'wb/model', ['wb/model']);
  assert.equal(claude.baseUrlOpenAI, 'http://127.0.0.1:8790/v1');
  assert.equal(claude.baseUrlAnthropic, 'http://127.0.0.1:8790');
  assert.ok(!claude.models.some((m) => m.id === TABBIT_MODEL_ID));
});

const TEMPLATE = {
  slug: 'bridge-template', display_name: 'Bridge Template', description: 'template from another provider',
  base_instructions: 'OLD PLAIN BRIDGE INSTRUCTIONS',
  model_messages: { instructions_template: 'OLD TEMPLATE INSTRUCTIONS', other_field: 'preserved' },
  context_window: 128000, max_context_window: 128000, max_output_tokens: 16000,
  truncation_policy: { mode: 'truncate', limit: 16000 },
  supported_reasoning_levels: [{ effort: 'medium', description: 'medium' }, { effort: 'high', description: 'high' }],
  default_reasoning_level: 'medium',
  supports_search_tool: true, supports_parallel_tool_calls: true, input_modalities: ['text', 'image'],
  experimental_supported_tools: ['old-tool'], use_responses_lite: true, tool_mode: 'code',
  multi_agent_version: 'v1', web_search_tool_type: 'old', default_verbosity: 'medium',
};

test('Codex 模型目录中的页问条目：正文工具协议、纯文本输入、无思考档位且保留模板其余字段', () => {
  const cfg = 'model_provider = "workbuddy"\nmodel = "tabbit/default"\nmodel_catalog_json = "workbuddy-model-catalog.json"\n';
  writeFileSync(join(codexDir, 'config.toml'), cfg);
  const catalogPath = join(codexDir, 'workbuddy-model-catalog.json');
  writeFileSync(catalogPath, JSON.stringify({ models: [TEMPLATE] }, null, 2));
  const client = connect.findClient('codex');
  const first = connect.planModelCatalog(client, { models: [tabbitModelInfo()] });
  assert.ok(first.text, '应生成新的目录计划');
  assert.deepEqual(first.added, [TABBIT_MODEL_ID]);
  const entry = JSON.parse(first.text).models[0];
  assert.equal(entry.slug, TABBIT_MODEL_ID);
  assert.equal(entry.display_name, '页问 Tabbit');
  assert.ok(entry.description.includes('via WorkBuddy local bridge'));
  assert.equal(entry.base_instructions, TABBIT_INSTRUCTIONS);
  assert.equal(entry.base_instructions.includes('OLD PLAIN BRIDGE'), false);
  assert.equal(entry.model_messages.instructions_template, TABBIT_INSTRUCTIONS);
  assert.equal(entry.model_messages.other_field, 'preserved');
  assert.deepEqual(entry.supported_reasoning_levels, []);
  assert.equal('default_reasoning_level' in entry, false);
  assert.equal(entry.supports_parallel_tool_calls, false);
  assert.deepEqual(entry.input_modalities, ['text']);
  assert.deepEqual(entry.experimental_supported_tools, []);
  assert.equal(entry.context_window, 64000);
  assert.equal(entry.max_context_window, 64000);
  assert.equal(entry.max_output_tokens, 8192);
  assert.equal(entry.truncation_policy.limit, 8192);
  assert.equal(entry.supports_search_tool, false);
  assert.equal(entry.use_responses_lite, false);
  assert.equal(entry.default_verbosity, 'medium');
  assert.equal('tool_mode' in entry, false);

  writeFileSync(catalogPath, first.text);
  const again = connect.planModelCatalog(client, { models: [tabbitModelInfo()] });
  assert.match(again.skipped || '', /不需要改/);
  assert.equal(again.text, undefined);
});

test('Codex 管理器始终列出页问，保留离线选择并附上原因', () => {
  // 上一测试已把目录写成 tabbit 条目，config.toml 的 model 也是 tabbit/default。
  const base = {
    baseUrlOpenAI: 'http://127.0.0.1:8790/v1', baseUrlAnthropic: 'http://127.0.0.1:8790',
    models: [{ id: 'wb/model', name: 'WB', context: 128000, maxOutput: 32000 }],
    catalogById: new Map([['wb/model', { id: 'wb/model', name: 'WB', context: 128000, maxOutput: 32000, efforts: ['high'] }]]),
    catalogIds: new Set(['wb/model']), running: true, token: 'x', anthropicFastModel: 'wb/fast',
    responsesModel: 'wb/model', anthropicModel: 'wb/claude', defaultModel: 'wb/model',
    tabbit: { available: false, url: 'http://127.0.0.1:8795', baseUrl: 'http://127.0.0.1:8795/v1', error: '页问网关未运行（测试）' },
  };
  const view = connect.codexManagerView(base);
  const row = view.models.find((m) => m.id === TABBIT_MODEL_ID);
  assert.ok(row, '离线时也必须展示页问条目');
  assert.equal(row.selected, true, '配置文件里选着的页问不能被当成未知模型丢掉');
  assert.equal(row.available, false);
  assert.match(row.note, /页问网关未运行/);
  assert.equal(row.reasoning, false);
  assert.deepEqual(row.efforts, []);
  assert.equal(row.context, 64000);
  assert.equal(row.maxOutput, 8192);
  assert.equal(row.provider, 'tabbit');
  assert.deepEqual(view.models.map((m) => m.id), ['wb/model', TABBIT_MODEL_ID]);
  assert.equal(view.currentModel, TABBIT_MODEL_ID);
});
