import {
  fauxAssistantMessage,
  fauxProvider,
  createProvider,
  type FauxProviderHandle,
  type Model,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { StreamFn } from "@earendil-works/pi-agent-core";

/**
 * 模型注册表：把 provider 目录与 mock 开关收敛到一个对象。
 *
 * Flow: builtinModels → 可选注册 faux provider → resolve(ref) → streamFn。
 * `streamFn` 是交给 Pi Agent 的适配器；它只做输出上限裁剪，不搬运响应对象。
 */
export class ModelRegistry {
  readonly models: MutableModels = builtinModels();
  private mock?: FauxProviderHandle;
  private outputCap?: number;
  private timeoutMs?: number;
  private maxRetries?: number;

  /** 限制单次 maxTokens，避免预付费账户被 402 预检拦下。 */
  setMaxOutputTokens(cap: number | undefined): void {
    this.outputCap = cap;
  }

  /**
   * 设置 HTTP 超时与客户端重试次数。
   *
   * 两者都透传给 Pi 的 StreamOptions；不设则用 SDK 默认。
   * 重试发生在请求阶段（尚无文本输出），不会造成 UI 重复文本。
   */
  setRequestOptions(timeoutMs: number | undefined, maxRetries: number | undefined): void {
    this.timeoutMs = timeoutMs;
    this.maxRetries = maxRetries;
  }

  /**
   * 注册阿里百炼的 OpenAI-compatible 端点。
   *
   * 密钥只从 DASHSCOPE_API_KEY 读取；baseUrl 与模型 id 由调用方给出，
   * 不落任何会被提交的文件。
   *
   * @param baseUrl OpenAI-compatible 端点（含 /v1）。
   * @param modelId 百炼模型 id。
   * @returns 注册后的 Model，可直接交给 Pi Agent。
   */
  enableDashScope(baseUrl: string, modelId: string): Model<"openai-completions"> {
    const model: Model<"openai-completions"> = {
      id: modelId,
      name: modelId,
      api: "openai-completions",
      provider: "dashscope",
      baseUrl,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 32_768,
    };
    const provider = createProvider({
      id: "dashscope",
      name: "Alibaba DashScope",
      baseUrl,
      auth: {
        apiKey: {
          name: "DashScope API key",
          resolve: async ({ ctx }) => {
            const key = await ctx.env("DASHSCOPE_API_KEY");
            return key ? { auth: { apiKey: key }, source: "DASHSCOPE_API_KEY" } : undefined;
          },
        },
      },
      models: [model],
      api: { "openai-completions": openAICompletionsApi() },
    });
    this.models.setProvider(provider);
    return model;
  }

  /** 注册脚本化离线 provider；脚本即测试输入。 */
  enableMock(): Model<string> {
    if (!this.mock) {
      this.mock = fauxProvider({
        provider: "mock",
        models: [{ id: "minipi-mock", name: "Minimal Pi Mock" }],
      });
      this.models.setProvider(this.mock.provider);
    }
    this.mock.setResponses([
      fauxAssistantMessage(
        "[mock] 没有配置真实 provider。设置 ANTHROPIC_API_KEY / OPENAI_API_KEY，" +
          "或使用 MINIPI_MODEL=mock 配合脚本化回答。",
      ),
    ]);
    return this.mock.getModel();
  }

  get mockHandle(): FauxProviderHandle | undefined {
    return this.mock;
  }

  /** 按显式引用解析模型；未配置密钥时给出可操作的指引。 */
  async resolve(ref?: { provider?: string; model?: string }): Promise<Model<any>> {
    if (this.mock && (ref?.provider === "mock" || (!ref?.provider && !ref?.model))) {
      return this.mock.getModel();
    }
    if (ref?.provider && ref?.model) {
      const found = this.models.getModel(ref.provider, ref.model);
      if (!found) throw new Error(`Unknown model "${ref.provider}/${ref.model}".`);
      return found;
    }
    const available = ref?.provider
      ? await this.models.getAvailable(ref.provider)
      : await this.models.getAvailable();
    const first = available[0];
    if (first) return first;
    throw new Error(
      "没有可用模型。设置 provider API key，或用 `MINIPI_MODEL=mock` 走离线脚本。",
    );
  }

  /** 交给 Pi Agent 的 StreamFn。 */
  readonly streamFn: StreamFn = (model, context, options) => {
    const requested = options?.maxTokens ?? (model as { maxTokens?: number }).maxTokens;
    const maxTokens =
      this.outputCap !== undefined && requested !== undefined
        ? Math.min(requested, this.outputCap)
        : requested;
    return this.models.streamSimple(model, context, {
      ...options,
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(this.timeoutMs !== undefined ? { timeoutMs: this.timeoutMs } : {}),
      ...(this.maxRetries !== undefined ? { maxRetries: this.maxRetries } : {}),
    });
  };
}
