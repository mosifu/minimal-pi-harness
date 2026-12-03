import { describe, expect, it } from "vitest";
import { createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

describe("OpenAI-compatible provider 构造", () => {
  it("能用自定义 baseUrl 与环境变量密钥创建 provider", async () => {
    const baseUrl = "https://example.invalid/compatible-mode/v1";
    const model: Model<"openai-completions"> = {
      id: "test-model",
      name: "test-model",
      api: "openai-completions",
      provider: "dashscope-test",
      baseUrl,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 8192,
      maxTokens: 1024,
    };
    const provider = createProvider({
      id: "dashscope-test",
      name: "Test",
      baseUrl,
      auth: {
        apiKey: {
          name: "Test key",
          resolve: async ({ ctx }) => {
            const key = await ctx.env("DASHSCOPE_API_KEY");
            return key ? { auth: { apiKey: key }, source: "DASHSCOPE_API_KEY" } : undefined;
          },
        },
      },
      models: [model],
      api: { "openai-completions": openAICompletionsApi() },
    });
    expect(provider.id).toBe("dashscope-test");
    expect(provider.baseUrl).toBe(baseUrl);
    expect(provider.getModels()).toHaveLength(1);
  });
});
