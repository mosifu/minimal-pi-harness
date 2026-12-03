import type { StopReason, Usage } from "../contracts/messages.js";
import type { ModelRequest, StreamFn } from "../contracts/stream.js";
import type { TaggedError } from "../contracts/errors.js";

/**
 * 确定性的离线模型。
 *
 * 剧本本身就是测试输入：每次调用模型恰好消耗一个 turn。E2E 套件正是靠它，
 * 在零网络的前提下驱动真实循环、真实工具与真实权限闸门。
 */
export interface ScriptedTurn {
  /** 本轮要吐出的文本；缺省为空。 */
  text?: string;
  /** 本轮要发起的工具调用；参数会被序列化后分两片发送。 */
  toolCalls?: Array<{ id?: string; name: string; arguments: Record<string, unknown> }>;
  /** 覆盖默认停止原因；缺省按有无工具调用推断。 */
  stopReason?: StopReason;
  /** 直接以 `done` 事件返回该错误，用于测试失败路径。 */
  error?: TaggedError;
  /** 覆盖默认用量；缺省为 120 输入 / 40 输出。 */
  usage?: Partial<Usage>;
  /** 流式输出时的文本分片大小；0 表示一次性吐出整段回答。 */
  chunkSize?: number;
  /** 分片之间的模拟延迟，仅用于演示。 */
  delayMs?: number;
}

export interface ScriptedModel {
  /** 可直接传给 `runAgent` 的流式适配器。 */
  streamFn: StreamFn;
  /** 循环发出的每一次请求，按顺序保存——用于断言提示词层面的行为。 */
  requests: ModelRequest[];
  /** 剧本还剩几轮未消耗。 */
  remaining(): number;
  /** 替换剧本并清空请求日志，便于在多个用例间复用。 */
  reset(turns: ScriptedTurn[]): void;
}

const FALLBACK =
  "[mock] The scripted model has no further turns. Provide another ScriptedTurn or switch to a real provider.";

/**
 * 创建由剧本驱动的确定性模型。
 *
 * 返回的 `streamFn` 每次调用消耗恰好一个 turn：文本分片到达，工具调用以
 * `start` + 两段参数片段到达，最后是用量与 `done`。剧本耗尽时返回一句兜底文本，
 * 让失控的循环也能显式终止，而不是挂住。
 *
 * @param turns 按调用顺序排列的剧本；内部会复制一份。
 * @returns StreamFn，外加请求日志（用于提示词断言）、剩余轮次数与测试复用用的 reset。
 */
export function scriptedModel(turns: ScriptedTurn[]): ScriptedModel {
  let queue = [...turns];
  const requests: ModelRequest[] = [];

  const streamFn: StreamFn = async function* (request, signal) {
    requests.push({ ...request, messages: [...request.messages] });
    const turn = queue.shift() ?? { text: FALLBACK, stopReason: "stop" as StopReason };

    if (turn.delayMs) await sleep(turn.delayMs, signal);

    if (turn.error) {
      yield { type: "done" as const, stopReason: turn.stopReason ?? "error", error: turn.error };
      return;
    }

    const text = turn.text ?? "";
    const chunkSize = turn.chunkSize ?? 24;
    if (text.length > 0) {
      const size = chunkSize > 0 ? chunkSize : text.length;
      for (let offset = 0; offset < text.length; offset += size) {
        if (signal.aborted) return;
        if (turn.delayMs) await sleep(turn.delayMs, signal);
        yield { type: "text_delta" as const, text: text.slice(offset, offset + size) };
      }
    }

    if (turn.toolCalls) {
      for (let index = 0; index < turn.toolCalls.length; index += 1) {
        const call = turn.toolCalls[index]!;
        const id = call.id ?? `call_${requests.length}_${index}`;
        yield { type: "tool_call_start" as const, index, id, name: call.name };
        const json = JSON.stringify(call.arguments);
        // 故意拆成两段，逼真地模拟真实 provider 的分片参数流，
        // 顺带验证循环的片段拼接逻辑。
        const split = Math.ceil(json.length / 2);
        yield { type: "tool_call_delta" as const, index, argumentsDelta: json.slice(0, split) };
        yield { type: "tool_call_delta" as const, index, argumentsDelta: json.slice(split) };
      }
    }

    const hasCalls = (turn.toolCalls?.length ?? 0) > 0;
    yield {
      type: "usage" as const,
      usage: { inputTokens: turn.usage?.inputTokens ?? 120, outputTokens: turn.usage?.outputTokens ?? 40 },
    };
    yield {
      type: "done" as const,
      stopReason: turn.stopReason ?? (hasCalls ? "tool_use" : "stop"),
    };
  };

  return {
    streamFn,
    requests,
    remaining: () => queue.length,
    reset(next: ScriptedTurn[]) {
      queue = [...next];
      requests.length = 0;
    },
  };
}

/** 演示节奏用的可中断延迟；收到中断时提前 resolve。 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
