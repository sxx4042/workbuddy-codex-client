/**
 * Codex 模型管理（本机增强）：像 cc-switch 一样管理写进 Codex 的模型清单。
 *
 * 数据文件：`<数据目录>/codex-models.json`（默认 `~/.workbuddy-bridge/codex-models.json`，
 * 与桥的令牌、凭据同一棵树；`WORKBUDDY_DATA_DIR` 可整体重定向）。
 *
 * 形状：
 *   {
 *     version: 1,
 *     updatedAt: "2026-…",
 *     models: {
 *       "<模型 id>": {
 *         efforts?: string[],        // 该模型可用的推理档位（只留用户勾选的；空 = 全用实测表）
 *         defaultEffort?: string     // 该模型在 Codex 里的默认推理档位
 *       }
 *     }
 *   }
 *
 * 「Codex 里显示哪些模型」不在这里存：那份事实就是 `config.toml` 指向的模型目录
 * （`currentModelsFor` 读得到）。这里只存"模型有哪些档位、默认哪档"这类偏好。
 *
 * 只有**有效**条目才落盘（默认值不写）。读失败 / 文件损坏一律当作空偏好：
 * 这只是一层"用户偏好"，坏了不该让接入失败。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import config from '../config.mjs';

const FILE_NAME = 'codex-models.json';

export function codexModelsPath() {
  return join(config.paths.data, FILE_NAME);
}

export function emptyCodexModels() {
  return { version: 1, updatedAt: null, models: {} };
}

/** 只收认识且合法的字段（id 由调用方对照桥目录校验）。 */
export function normalizeCodexModels(raw) {
  const out = emptyCodexModels();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  out.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null;
  const src = raw.models && typeof raw.models === 'object' && !Array.isArray(raw.models) ? raw.models : {};
  for (const [id, p] of Object.entries(src)) {
    if (!id || !p || typeof p !== 'object' || Array.isArray(p)) continue;
    const entry = {};
    if (Array.isArray(p.efforts)) {
      const list = [...new Set(
        p.efforts
          .filter((x) => typeof x === 'string' && x.trim())
          .map((x) => x.trim()),
      )];
      if (list.length) entry.efforts = list;
    }
    if (typeof p.defaultEffort === 'string' && p.defaultEffort.trim()) entry.defaultEffort = p.defaultEffort.trim();
    if (Object.keys(entry).length) out.models[id] = entry;
  }
  return out;
}

/** 读偏好。不存在 / 损坏 → 空偏好（绝不抛错）。 */
export function readCodexModels() {
  try {
    const p = codexModelsPath();
    if (!existsSync(p)) return emptyCodexModels();
    return normalizeCodexModels(JSON.parse(readFileSync(p, 'utf8')));
  } catch {
    return emptyCodexModels();
  }
}

/** 写偏好（原子替换：先写临时文件再 rename，半截文件不会被读到）。 */
export function writeCodexModels(models) {
  const normalized = normalizeCodexModels({ version: 1, models });
  normalized.updatedAt = new Date().toISOString();
  const p = codexModelsPath();
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  renameSync(tmp, p);
  return normalized;
}

/**
 * 算一个模型**实际**要写进目录的档位与默认档位。
 *
 * 输入：
 *   pref            —— 该模型的偏好（`{efforts?, defaultEffort?}`，可空）
 *   efforts         —— 桥实测的档位表（null = 桥没给这个字段，交给模板原值）
 *   templateDefault —— 模板条目的 `default_reasoning_level`（可空）
 *
 * 规则：
 *   - `efforts` 不是数组 → 返回 null（保持模板原样，与旧行为一致）；
 *   - 用户勾选的档位只保留**实测表里真有的**；过滤后为空 → 退回实测全表
 *     （宁可不按偏好，也不能给 Codex 一份"一个档位都没有"的目录）；
 *   - 默认档位优先用户指定 → 模板默认（若仍在可见档位里）→ `medium` → 第一档。
 *
 * @returns {{ efforts: string[], defaultEffort: string|null } | null}
 */
export function effortSelection(pref, efforts, templateDefault = null) {
  if (!Array.isArray(efforts)) return null;
  const measured = efforts.filter((x) => typeof x === 'string' && x);
  let visible = measured;
  const wanted = Array.isArray(pref?.efforts)
    ? pref.efforts.filter((x) => typeof x === 'string' && x)
    : null;
  if (wanted && wanted.length) {
    const filtered = measured.filter((x) => wanted.includes(x));
    if (filtered.length) visible = filtered;
  }
  if (!visible.length) return { efforts: [], defaultEffort: null };
  let def = null;
  if (typeof pref?.defaultEffort === 'string' && visible.includes(pref.defaultEffort)) def = pref.defaultEffort;
  else if (typeof templateDefault === 'string' && visible.includes(templateDefault)) def = templateDefault;
  else def = visible.includes('medium') ? 'medium' : visible[0];
  return { efforts: visible, defaultEffort: def };
}

/**
 * 把界面提交的偏好（`{ [id]: { efforts?, defaultEffort? } }`）对照桥目录校验/收敛。
 *
 * @param {unknown} input
 * @param {Map<string, {id:string, efforts:string[]|null}>|{get:(k:string)=>any}} catalogById
 * @returns {{ ok: true, models: object } | { ok: false, error: string }}
 */
export function sanitizeCodexPrefs(input, catalogById) {
  if (input === undefined || input === null) return { ok: true, models: {} };
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'models 偏好必须是对象' };
  const out = {};
  for (const [id, raw] of Object.entries(input)) {
    const meta = catalogById?.get?.(id);
    if (!meta) return { ok: false, error: `不认识的模型：${id}` };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const measured = Array.isArray(meta.efforts) ? meta.efforts : null;
    if (!measured || !measured.length) continue;       // 非推理模型：档位偏好无意义
    const entry = {};
    if (Array.isArray(raw.efforts)) {
      const wanted = [...new Set(raw.efforts.filter((x) => typeof x === 'string' && measured.includes(x)))];
      if (wanted.length && wanted.length < measured.length) entry.efforts = wanted;
      // 全选（或过滤后为空）→ 不写 efforts，等价于"全部可用"
    }
    if (typeof raw.defaultEffort === 'string' && raw.defaultEffort.trim()) {
      const visible = entry.efforts || measured;
      if (visible.includes(raw.defaultEffort.trim())) entry.defaultEffort = raw.defaultEffort.trim();
    }
    if (Object.keys(entry).length) out[id] = entry;
  }
  return { ok: true, models: out };
}
