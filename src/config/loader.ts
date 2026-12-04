import fs from "node:fs";
import path from "node:path";

/**
 * 模型配置：只放非敏感信息。
 *
 * 密钥永远从环境变量读取（如 ANTHROPIC_API_KEY / OPENAI_API_KEY），
 * 绝不写入 config.json —— 这个文件会被提交到仓库。
 */
export interface TinyConfig {
  provider?: string;
  model?: string;
  /** OpenAI-compatible 端点，仅用于自定义 provider（如阿里百炼）。 */
  baseUrl?: string;
  maxOutputTokens?: number;
  /** HTTP 请求超时（毫秒）；不设则用 SDK 默认（OpenAI 客户端为 10 分钟）。 */
  timeoutMs?: number;
  /** 客户端重试次数；不设则用 SDK 默认。 */
  maxRetries?: number;
  permissionMode?: "ask" | "auto" | "plan";
  context?: {
    compactAboveTokens?: number;
    keepRecentMessages?: number;
    maxToolResultChars?: number;
  };
  /** MCP stdio 服务器配置；以服务器名为键。 */
  mcpServers?: Record<string, {
    command: string;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
    timeoutMs?: number;
  }>;
}

export interface LoadedConfig {
  config: TinyConfig;
  warnings: string[];
}

/**
 * 检测误写进配置文件的密钥字段或密钥值。
 *
 * 用精确字段名而不是 `.*token.*`，否则 `maxOutputTokens` 这类正常预算字段会被误报。
 */
const SECRET_FIELD_RE =
  /^(api[_-]?key|apikey|secret|client[_-]?secret|token|access[_-]?token|password|credential|sk-.*)$/i;

function findSecretLikeFields(value: unknown, prefix = ""): string[] {
  const hits: string[] = [];
  if (Array.isArray(value) || value === null || typeof value !== "object") return hits;
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const field = prefix ? `${prefix}.${key}` : key;
    if (SECRET_FIELD_RE.test(key) || (typeof nested === "string" && /^sk-[A-Za-z0-9]/.test(nested))) {
      hits.push(field);
    } else {
      hits.push(...findSecretLikeFields(nested, field));
    }
  }
  return hits;
}

/** 解析 `provider/model` 形式的模型引用。 */
export function parseModelRef(ref: string): { provider?: string; model?: string } {
  const idx = ref.indexOf("/");
  if (idx === -1) return { model: ref };
  return { provider: ref.slice(0, idx), model: ref.slice(idx + 1) };
}

/**
 * 加载配置：文件 → 环境变量覆盖。CLI 参数由调用方再覆盖。
 *
 * @param projectRoot 工作区根，配置文件位于 `<root>/.minipi/config.json`。
 * @returns 配置与告警列表（文件缺失不是告警）。
 */
export function loadConfig(projectRoot: string): LoadedConfig {
  const warnings: string[] = [];
  let config: TinyConfig = {};
  const file = path.join(projectRoot, ".minipi", "config.json");

  try {
    const raw = fs.readFileSync(file, "utf8");
    const json: unknown = JSON.parse(raw);
    const secrets = findSecretLikeFields(json);
    if (secrets.length > 0) {
      warnings.push(
        `${file} 含疑似密钥字段 ${secrets.map((f) => `"${f}"`).join(", ")}。` +
          "密钥只能来自环境变量，请从该文件删除。",
      );
    }
    if (json && typeof json === "object" && !Array.isArray(json)) {
      config = json as TinyConfig;
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") warnings.push(`读取 ${file} 失败：${(error as Error).message}`);
  }

  const envModel = process.env.MINIPI_MODEL;
  if (envModel && envModel.toLowerCase() !== "mock") {
    const ref = parseModelRef(envModel);
    config = { ...config, provider: ref.provider ?? config.provider, model: ref.model ?? config.model };
  }
  // 环境变量覆盖配置文件中的端点（便于 CI / 本地切换）。
  const envBaseUrl = process.env.MINIPI_BASE_URL;
  if (envBaseUrl) config = { ...config, baseUrl: envBaseUrl };
  const envMode = process.env.MINIPI_PERMISSION_MODE;
  if (envMode === "ask" || envMode === "auto" || envMode === "plan") {
    config = { ...config, permissionMode: envMode };
  }
  return { config, warnings };
}
