import { DEFAULT_BUDGET, type RunBudget } from "../contracts/budget.js";
import type { AgentContext } from "../contracts/context.js";
import { taggedError, type TaggedError } from "../contracts/errors.js";
import type { AgentEvent, AgentEventBody, RunStatus } from "../contracts/events.js";
import type {
  AssistantMessage,
  Message,
  StopReason,
  TextPart,
  ToolCallPart,
  ToolMessage,
  Usage,
} from "../contracts/messages.js";
import type { StreamFn } from "../contracts/stream.js";
import type { AgentTool, ToolResult } from "../contracts/tool.js";

/**
 * Agent 主循环。
 *
 * 本文件只有一条主线：把「初始对话 + 工具集 + 模型适配器」推进到终态。
 * 三层控制结构，从外到内：
 *
 *   1. while (status === "completed")      轮次循环，一个 turn 一次模型往返
 *        ├─ projectContext()               上下文投影（压缩发生在这里）
 *        ├─ readStream()                   消费流式响应
 *        │    └─ for await (event)         累积文本 / 调用片段 / 用量 / done
 *        └─ Promise.all(calls)             轮内工具并行
 *             └─ executeCall()             单次调用的策略链
 *
 * 一次工具调用的数据流：
 *
 *   StreamEvent(tool_call_start / delta)
 *     → PendingCall { id, name, raw }            片段累积，尚未解析
 *     → materializeCalls() → ToolCallPart        解析成 arguments
 *     → safeDecision() → tool.execute()          过闸门、执行
 *     → afterToolCall() → ToolResult             结果加工（如截断）
 *     → toolMessage()   → ToolMessage            单结果消息
 *     → messages[]                                下一轮请求的输入
 *     → emit(tool_start / tool_end / message_end) 外部可观察的事实
 *
 * 三条不变量：
 *   - `messages` 只追加，永不原地修改或删除；
 *   - 每个 `message_end` 都对应一条已经定稿、可以落盘的消息；
 *   - `run_end` 是本次 run 的最后一条事件，之后不再发出任何事件。
 *
 * 阅读顺序：先看 `runAgent` 的主循环骨架，再按需跳到四个辅助函数；
 * 不必从头到尾逐行读。
 */

/**
 * 钩子是策略槽位，不是控制流。
 *
 * `transformContext` 只能缩小模型看到的上下文。
 * `beforeToolCall` 只能放行或拦截单次调用。
 * `afterToolCall` 只能重写单个结果。
 * 三者都不能新增终止规则、重排轮次或解析工具调用——这些语义在下面的循环里。
 */
export interface ToolCallDecision {
  /** 是否拦截这次调用；true 时工具不会执行。 */
  block: boolean;
  /** 拦截原因，会写进回传给模型的错误结果。 */
  reason?: string;
}

export interface LoopHooks {
  /**
   * 每轮请求前的上下文投影；压缩在这里发生。
   * 只能缩小上下文，不能新增消息或改变语义。
   */
  transformContext?: (context: AgentContext) => Promise<AgentContext> | AgentContext;
  /**
   * 工具执行前的权限闸门。
   * @returns `undefined` 表示放行；`{block:true}` 表示拦截。
   */
  beforeToolCall?: (
    call: ToolCallPart,
  ) => Promise<ToolCallDecision | undefined> | ToolCallDecision | undefined;
  /**
   * 工具执行后的结果加工（如截断超大输出）。
   * 只能改写单个结果，不能改变调用是否发生。
   */
  afterToolCall?: (call: ToolCallPart, result: ToolResult) => Promise<ToolResult> | ToolResult;
  /** 产品级事件的订阅入口；落盘与 UI 都挂在这里。 */
  subscribe?: (event: AgentEvent) => void;
}

export interface RunOptions {
  /** 本次运行的唯一 id；事件、日志与 trace 都以它归档。 */
  runId: string;
  /** 初始上下文：系统提示词、历史消息、工具 schema。 */
  context: AgentContext;
  /** 本次可用的工具实现；重名属于编程错误。 */
  tools: AgentTool[];
  /** 模型流式适配器；预期内失败必须编码进流，而不是抛异常。 */
  streamFn: StreamFn;
  /** 策略钩子；全部可选。 */
  hooks?: LoopHooks;
  /** 调用方取消信号；与 `budget.timeoutMs` 合流到同一个内部 signal。 */
  signal?: AbortSignal;
  /** 运行期预算覆盖项；缺省使用 `DEFAULT_BUDGET`。 */
  budget?: Partial<RunBudget>;
  /** 工具路径守卫使用的工作区根；缺省为 `process.cwd()`。 */
  projectRoot?: string;
  /** 模型标识，用于请求与成本上报。 */
  model?: string;
  /** 单次模型响应的输出 token 上限。 */
  maxOutputTokens?: number;
  /** 时钟注入点；测试可传入固定时间以获得稳定事件。 */
  now?: () => number;
}

export interface RunResult {
  /** 与输入一致的运行 id。 */
  runId: string;
  /** 终态：完成、失败或取消。 */
  status: RunStatus;
  /** 完整对话记录，包含调用方传入的历史与本次新增的消息。 */
  messages: Message[];
  /** 本次运行累计 token 用量（含重试尝试）。 */
  usage: Usage;
  /** 实际执行的工具调用数，不含被预算拒绝的调用。 */
  toolCalls: number;
  /** 失败原因；`status` 为 failed 时存在。 */
  error?: TaggedError;
}

interface PendingCall {
  /** provider 给出的调用 id；缺失时循环会补一个。 */
  id: string;
  /** 工具名。 */
  name: string;
  /** 尚未解析的参数 JSON 片段，可能为空或非法。 */
  raw: string;
}

const NORMAL: StopReason = "stop";
const RETRY_BASE_DELAY_MS = 250;

/**
 * 把一次 Agent 任务跑到终态。
 *
 * Input（`RunOptions`，按用途分组）:
 *   身份与内容   runId、context（systemPrompt + messages + tools）
 *   执行依赖     tools（工具实现）、streamFn（模型适配器）
 *   策略         hooks（压缩 / 权限 / 结果加工 / 事件订阅）
 *   控制         signal（调用方取消）、budget（预算覆盖项）
 *   环境         projectRoot（工具工作区）、model、maxOutputTokens、now（时钟注入）
 *
 * Output（`RunResult`）:
 *   status       completed | failed | aborted
 *   messages     输入消息 + 本次新增的 assistant / tool 消息（只追加）
 *   usage        累计 token 用量，含每次重试尝试
 *   toolCalls    实际执行的工具调用数，不含被预算拒绝的调用
 *   error        失败时的带标签错误；aborted 时通常为空
 *
 * 本地状态（全部随函数结束销毁，不跨 run 共享）:
 *   messages     可变数组，只 push；调用方传入的数组不会被改动
 *   usage        跨轮累加器
 *   status       唯一终止开关，同时是 while 的条件
 *   turn         轮次，从 1 开始；用于预算与事件标记
 *   toolCalls    已执行调用计数，供 maxToolCalls 判断
 *   sequence     事件序号，每 emit 一次自增
 *   lastText     最后一条 assistant 文本，写入 run_end.resultText
 *
 * Flow（循环内五个阶段）:
 *   ① 检查取消与轮次预算
 *   ② 投影上下文（压缩）
 *   ③ 模型往返（含“零输出才重试”的有界重试）
 *   ④ 落 assistant 消息；若没有工具调用则正常结束
 *   ⑤ 并行执行工具，按调用顺序落 tool 消息，再判断工具预算
 *
 * 终止条件:
 *   completed  模型不再返回工具调用
 *   failed     预算耗尽 / 超时 / 适配器错误 / 空转 / 适配器违约
 *   aborted    调用方 signal 触发
 *
 * 副作用:
 *   只发事件、调用钩子、执行工具；不写文件、不改全局状态。
 *   工具是唯一可能产生外部副作用的地方。
 *
 * @param options 见上方 Input 分组。
 * @returns 见上方 Output。
 */
export async function runAgent(options: RunOptions): Promise<RunResult> {
  // now 可注入：测试传固定时钟，避免事件时间戳抖动。
  const now = options.now ?? (() => Date.now());
  const hooks = options.hooks ?? {};
  // 覆盖式合并：调用方只需写要改的预算字段。
  const budget: RunBudget = { ...DEFAULT_BUDGET, ...options.budget };
  const model = options.model ?? "mock";
  // 名字 → 工具实现；重名由 ToolRegistry 在注册阶段拦截。
  const toolMap = new Map(options.tools.map((tool) => [tool.name, tool]));

  // 复制历史：本 run 只追加，不修改调用方传入的数组。
  const messages: Message[] = [...options.context.messages];
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  // 起始时刻用于最终 usage_reported.durationMs。
  const startedAt = now();

  let sequence = 0;
  let lastText = "";
  let turn = 0;
  let toolCalls = 0;
  let status: RunStatus = "completed";
  let error: TaggedError | undefined;

  /**
   * 发一条产品级事件。
   * Input: 事件载荷（不含 runId / sequence / at）。
   * Output: 无。副作用：sequence++，调用 hooks.subscribe（订阅方抛错被吞掉）。
   */
  const emit = (body: AgentEventBody): void => {
    const event = {
      ...body,
      runId: options.runId,
      sequence: sequence++,
      at: now(),
    } as AgentEvent;
    if (!hooks.subscribe) return;
    try {
      hooks.subscribe(event);
    } catch {
      // 订阅方自身出错，绝不能连带杀死整个 run。
    }
  };

  // 所有工作共用同一个信号：调用方取消与运行超时在这里合流，
  // 避免某个工具只监听其中一个。
  const controller = new AbortController();
  /** 把调用方的 abort 转发到内部 signal。 */
  const forwardAbort = (): void => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener("abort", forwardAbort, { once: true });
  }

  let budgetTimedOut = false;
  // setTimeout：到点置标志并 abort；标志用于把终态解释成 budget_timeout 而非 aborted。
  const timer = setTimeout(() => {
    budgetTimedOut = true;
    controller.abort();
  }, Math.max(1, budget.timeoutMs));
  // unref：不让计时器单独阻止进程退出；有实际工作时它仍会触发。
  timer.unref();

  /**
   * 清理计时器与监听。
   * Input: 无（读取闭包变量）。
   * Output: 无；副作用是 clearTimeout 与 removeEventListener。
   */
  const cleanup = (): void => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", forwardAbort);
  };

  /**
   * 检查点：判断是否需要提前终止。
   * Input: 无（读取 controller.signal 与 budgetTimedOut）。
   * Output: true 表示已把 status 改写为 aborted 或 failed(budget_timeout)。
   * 副作用：可能写入 status 与 error，由 taggedError 生成带标签错误。
   */
  const stopIfAborted = (): boolean => {
    if (!controller.signal.aborted) return false;
    if (budgetTimedOut) {
      status = "failed";
      error = taggedError("budget_timeout", `Run exceeded the ${budget.timeoutMs}ms budget.`);
    } else {
      status = "aborted";
    }
    return true;
  };

  // 第一条事件：序号从 0 开始，由 emit 统一分配。
  emit({ type: "run_start" });

  try {
    while (status === "completed") {
      // 每个检查点先看取消与超时，避免继续发起新工作。
      if (stopIfAborted()) break;

      turn += 1;
      if (turn > budget.maxIterations) {
        status = "failed";
        // taggedError：把预算耗尽变成可判定的错误码，而不是一段字符串。
        error = taggedError(
          "budget_iterations",
          `Run exceeded the ${budget.maxIterations}-iteration budget without a final answer.`,
        );
        break;
      }

      // turn_start：轮次从 1 开始；事件与预算共用同一个 turn。
      emit({ type: "turn_start", turn });

      // ---- 1. 上下文投影（压缩发生在这里） -------------------------------
      // projectContext：产出本轮请求体；warning 用 notice 事件暴露。
      const projection = await projectContext(options, messages, hooks);
      if (stopIfAborted()) break;
      if (projection.warning) {
        emit({ type: "notice", level: "warn", message: projection.warning });
      }

      // ---- 2. 模型往返，带上有界重试 ------------------------------------
      // readStream：只做流式累积与失败归一化，不解析参数、不执行工具。
      let read = await readStream({
        context: projection.context,
        options,
        model,
        signal: controller.signal,
        emit,
        turn,
      });
      // 用量跨轮累加：即使本轮最终失败，token 也已消耗。
      usage.inputTokens += read.usage.inputTokens;
      usage.outputTokens += read.usage.outputTokens;

      let attempt = 0;
      for (;;) {
        // 只有“还没流出任何内容”时才允许重试：否则消费者会看到重复的增量。
        const canRetry =
          read.error?.retryable === true &&
          read.text.length === 0 &&
          read.calls.length === 0 &&
          attempt < budget.maxRetries &&
          !controller.signal.aborted;
        if (!canRetry) break;
        attempt += 1;
        // notice：重试是运行期事实，必须进 trace，不能只写日志。
        emit({
          type: "notice",
          level: "warn",
          message: `Model call failed (${read.error!.code}: ${read.error!.message}); retry ${attempt}/${budget.maxRetries}.`,
        });
        // delay：指数退避；signal 触发时提前 resolve 而不是抛错。
        await delay(RETRY_BASE_DELAY_MS * 2 ** (attempt - 1), controller.signal);
        if (controller.signal.aborted) break;
        // 重试复用同一份投影上下文，不重新压缩。
        read = await readStream({
          context: projection.context,
          options,
          model,
          signal: controller.signal,
          emit,
          turn,
        });
        // 失败尝试的用量同样计入成本：token 已经花掉了。
        usage.inputTokens += read.usage.inputTokens;
        usage.outputTokens += read.usage.outputTokens;
      }

      if (stopIfAborted()) break;

      if (read.error) {
        // 失败也要落一条 assistant 消息：trace 才能解释“这一轮为什么没有回答”。
        const failed: AssistantMessage = {
          role: "assistant",
          content: read.text ? [{ type: "text", text: read.text }] : [],
          stopReason: "error",
          error: read.error,
          at: now(),
        };
        // 失败消息同样落盘：trace 必须能解释“这一轮为什么没有回答”。
        messages.push(failed);
        emit({ type: "message_end", turn, message: failed });
        status = "failed";
        error = read.error;
        break;
      }

      // materializeCalls：把 raw 片段解析成 arguments；parseErrors 留给执行阶段短路。
      const { calls, parseErrors } = materializeCalls(read.calls);

      // 空转：模型既没说话也没调工具，继续只会无限循环。
      if (read.text.trim().length === 0 && calls.length === 0) {
        status = "failed";
        // taggedError：空转归类为 no_progress，便于与模型/适配器错误区分。
        error = taggedError(
          "no_progress",
          "The model produced neither text nor a tool call; refusing to spin.",
        );
        break;
      }

      // 只有走到这里才构造 assistant 消息：取消、失败、空转都不会留下半条消息。
      const assistant: AssistantMessage = {
        role: "assistant",
        content: [
          ...(read.text ? ([{ type: "text", text: read.text }] as TextPart[]) : []),
          ...calls,
        ],
        stopReason: read.stopReason,
        usage: read.usage,
        at: now(),
      };
      // 只在这里落 assistant：取消、失败、空转都不会留下半条消息。
      messages.push(assistant);
      lastText = read.text;
      emit({ type: "message_end", turn, message: assistant });

      // 没有工具调用就意味着模型已经作答；我们不在这个信号之上再加“完整性裁判”。
      if (calls.length === 0) {
        emit({ type: "turn_end", turn });
        break;
      }

      // `length` 停止说明参数可能被截断：执行它等于运行半条命令。
      // 改为标记失败，让模型重新发起一个更小的调用。
      const truncated = read.stopReason === "length";

      // map 是同步执行的：预算按调用顺序扣减；真正并行发生在 Promise.all。
      let toolBudgetExhausted = false;
      const outcomes = await Promise.all(
        calls.map((call, index) => {
          if (toolCalls >= budget.maxToolCalls) {
            toolBudgetExhausted = true;
            // refuseCall：超预算仍发 start/end，结果标记“未执行”，trace 可区分原因。
            return refuseCall({
              call,
              turn,
              reason: `tool-call budget of ${budget.maxToolCalls} is exhausted`,
              emit,
              now,
            });
          }
          // executeCall：过权限闸门 → 执行工具 → 结果加工；失败转成 isError，不抛出。
          toolCalls += 1;
          return executeCall({
            call,
            index,
            turn,
            truncated,
            parseError: parseErrors.get(index), // 参数解析失败的调用在内部短路
            toolMap,
            hooks,
            projectRoot: options.projectRoot ?? process.cwd(), // 缺省工作区根=进程 cwd
            signal: controller.signal,
            now,
            emit,
          });
        }),
      );

      // 事件按完成顺序发出（UI 要实时性），消息按调用顺序落盘（回放要确定性）。
      for (const outcome of outcomes) {
        messages.push(outcome.message);
        // message_end 按调用顺序发，与 tool_end 的完成顺序刻意不同。
        emit({ type: "message_end", turn, message: outcome.message });
      }

      // turn_end：本轮所有工具消息都已落盘。
      emit({ type: "turn_end", turn });

      if (toolBudgetExhausted) {
        status = "failed";
        error = taggedError(
          "budget_tools",
          `Run exceeded the ${budget.maxToolCalls}-tool-call budget in a single run.`,
        );
        break;
      }

      if (stopIfAborted()) break;
    }
  } finally {
    // cleanup：成功、失败、取消三条路径都释放计时器与监听，避免泄漏。
    cleanup();
  }

  // 超时和用户取消复用的是同一个信号，但终态必须说清“为什么停”。
  // 已经有更具体原因（budget_tools、no_progress）的失败保留原原因。
  if (budgetTimedOut && status !== "failed") {
    status = "failed";
    // taggedError：把超时归类为可判定的 budget_timeout。
    error = taggedError("budget_timeout", `Run exceeded the ${budget.timeoutMs}ms budget.`);
  }

  // usage_reported：成本上报与终态分离，消费者只收一次。
  emit({
    type: "usage_reported",
    usage,
    toolCalls,
    durationMs: Math.max(0, now() - startedAt), // 下限 0，防止时钟回拨产生负数
    model,
  });
  // 最后一条事件：此时所有消息已落盘，消费者可以安全收尾。
  emit({ type: "run_end", status, resultText: lastText, error });

  return { runId: options.runId, status, messages, usage, toolCalls, error };
}

// ---------------------------------------------------------------------------

/**
 * 构造本轮发给模型的对话视图。
 *
 * Input:
 *   - options.context.systemPrompt  系统提示词，原样透传
 *   - options.tools                 工具实现 → 投影成 schema（丢掉 execute 闭包）
 *   - messages                      实时对话记录；这里复制一份，防止 transform 改动历史
 *   - hooks.transformContext        可选；压缩在这里发生
 *
 * Output:
 *   - context                       本轮请求体（systemPrompt + messages + tools）
 *   - warning                       transform 抛错时的可读告警，由调用方发 notice 事件
 *
 * Flow:
 *   systemPrompt + messages 拷贝 + tools 投影 → transformContext? → context
 *
 * Failure:
 *   transform 抛错 → 返回未压缩视图 + warning；不中断本轮，也不静默吞掉。
 */
async function projectContext(
  options: RunOptions,
  messages: Message[],
  hooks: LoopHooks,
): Promise<{ context: AgentContext; warning?: string }> {
  // base = 未压缩视图：messages 复制一份，tools 投影为 schema（丢掉 execute 闭包）。
  const base: AgentContext = {
    systemPrompt: options.context.systemPrompt,
    messages: [...messages],
    tools: options.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    })),
  };
  if (!hooks.transformContext) return { context: base };
  try {
    // transformContext 返回什么就用什么；它只能缩小上下文，不能新增消息。
    return { context: await hooks.transformContext(base) };
  } catch (cause) {
    // 压缩只是优化，但失败必须出现在 trace 里，而不是悄悄让之后每一轮都降级。
    return {
      context: base,
      // describe：把未知异常归一化成可读句子，随 warning 交给 notice 事件。
      warning: `Context transform failed and was skipped: ${describe(cause)}`,
    };
  }
}

interface StreamRead {
  /** 本次响应累计的文本。 */
  text: string;
  /** 按 provider index 排列的原始调用槽位。 */
  calls: PendingCall[];
  /** 停止原因；决定是否继续下一轮。 */
  stopReason: StopReason;
  /** 本次尝试的用量。 */
  usage: Usage;
  /** 归一化后的失败；存在时不再继续本轮。 */
  error?: TaggedError;
  /** 是否在流式过程中被信号中断。 */
  aborted: boolean;
}

interface ReadStreamInput {
  /** 投影后的上下文，直接作为请求体。 */
  context: AgentContext;
  /** 运行配置；这里读取 `streamFn` 与输出上限。 */
  options: RunOptions;
  /** 模型标识，写入请求。 */
  model: string;
  /** 统一取消信号，同时覆盖调用方取消与预算超时。 */
  signal: AbortSignal;
  /** 产品级事件出口。 */
  emit: (body: AgentEventBody) => void;
  /** 当前轮次，用于标记事件。 */
  turn: number;
}

/**
 * 消费一次模型响应并归一化。
 *
 * Input（ReadStreamInput）:
 *   context  投影后的上下文，直接作为请求体
 *   options  运行配置；这里读取 streamFn 与 maxOutputTokens
 *   model    模型标识
 *   signal   统一取消信号（调用方取消 + 预算超时合流）
 *   emit     产品级事件出口
 *   turn     当前轮次，用于事件标记
 *
 * Output（StreamRead）:
 *   text        本次响应累计文本
 *   calls       按 provider index 排列的原始槽位（raw 尚未解析）
 *   stopReason  stop | tool_use | length | error | aborted
 *   usage       本次尝试的用量
 *   error       归一化后的失败；存在时调用方不再继续本轮
 *   aborted     信号是否在流式过程中触发
 *
 * Flow:
 *   streamFn(request, signal)
 *     → for await event：
 *         text_delta      → text += / emit message_delta
 *         tool_call_start → calls[index] = { id, name, raw: "" }
 *         tool_call_delta → calls[index].raw += fragment
 *         usage           → usage 累加
 *         done            → 记录 stopReason/error，标记 sawDone
 *     → 归一化三类“异常”：
 *         ① 适配器抛异常          → runtime_error
 *         ② 迭代器结束但没发 done → runtime_error
 *         ③ error 停止却没带详情  → runtime_error
 *
 * Failure: 永不 reject；所有失败都进入返回值。
 * 不做的事：不解析参数 JSON（交给 materializeCalls），不执行工具。
 */
async function readStream(input: ReadStreamInput): Promise<StreamRead> {
  // 解包输入；这里是本文件唯一读取 options.streamFn 的地方。
  const { context, options, model, signal, emit, turn } = input;
  // text 只做累积；本函数不构造 assistant 消息，也不解析 JSON。
  let text = "";
  // calls 是稀疏数组，下标直接采用 provider 给出的 index。
  const calls: PendingCall[] = [];
  // usage 是本次尝试的用量；重试时由调用方逐次累加。
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  // stopReason 默认 stop；若没收到 done，后面会被改写成 error。
  let stopReason: StopReason = NORMAL;
  // error 保存归一化后的失败，和 provider 原始异常完全隔离。
  let error: TaggedError | undefined;
  // aborted 表示信号是否在流式中途触发。
  let aborted = false;
  // sawDone 用来检测“迭代器结束却没发 done”这类契约违约。
  let sawDone = false;

  try {
    // streamFn：唯一可能失败的外部调用；异常在 catch 降级，绝不外抛。
    const iterator = options.streamFn(
      {
        model,
        systemPrompt: context.systemPrompt,
        messages: context.messages,
        tools: context.tools,
        maxOutputTokens: options.maxOutputTokens ?? 8192,
      },
      signal,
    );

    // for await：逐事件消费；每轮先检查 signal，确保取消后不再处理后续事件。
    for await (const event of iterator) {
      if (signal.aborted) {
        aborted = true;
        break;
      }
      switch (event.type) {
        case "text_delta":
          // 文本立刻 emit 给 UI，但稍后才由 runAgent 落定稿消息。
          text += event.text;
          emit({ type: "message_delta", turn, delta: event.text });
          break;
        case "tool_call_start":
          // 按 index 建槽位，避免 provider 乱序发出片段时归错位置。
          calls[event.index] = { id: event.id, name: event.name, raw: "" };
          break;
        case "tool_call_delta": {
          // 只拼接字符串，不做 JSON.parse；解析是 materializeCalls 的事。
          const slot = calls[event.index];
          if (slot) slot.raw += event.argumentsDelta;
          break;
        }
        case "usage":
          // 部分用量允许缺字段，缺省按 0。
          usage.inputTokens += event.usage.inputTokens ?? 0;
          usage.outputTokens += event.usage.outputTokens ?? 0;
          break;
        case "done":
          // 结束事件是唯一权威的 stopReason / error 来源。
          sawDone = true;
          stopReason = event.stopReason;
          error = event.error;
          break;
      }
    }
  } catch (cause) {
    // 纵向防御·违约①：适配器抛异常 → taggedError 转成 runtime_error。
    // 契约规定它不该抛，但写错的实现不能让进程崩掉。
    error = taggedError(
      "runtime_error",
      `Stream adapter threw instead of reporting a done event: ${describe(cause)}`,
    );
    stopReason = "error";
  }

  // 中断优先级最高：取消后不落定稿消息，由 runAgent 决定如何补齐工具结果。
  if (aborted || signal.aborted) {
    return { text, calls, stopReason: "aborted", usage, error, aborted: true };
  }

  // 两种契约违约，若不处理会被误认为正常回答。
  if (!sawDone) {
    // 违约②：迭代器结束却没发 done。
    error = taggedError("runtime_error", "The stream ended without a `done` event.");
    stopReason = "error";
  } else if (stopReason === "error" && !error) {
    // 违约③：error 停止却没有错误详情。
    error = taggedError("runtime_error", "The model reported an error stop reason without details.");
  }

  // filter(Boolean)：去掉只有 delta 没有 start 的空洞槽位，保持调用列表连续。
  return { text, calls: calls.filter(Boolean), stopReason, usage, error, aborted: false };
}

/**
 * 把原始槽位解析成可执行意图。
 *
 * Input:
 *   pending  PendingCall[]，下标即 provider 的 index；raw 可能为空、合法 JSON
 *            或非法 JSON（流被截断时）。
 *
 * Output:
 *   calls        ToolCallPart[]，与输入同序；非法 JSON 也保留（arguments 为空对象）
 *   parseErrors  Map<index, message>，由 executeCall 转成“未执行”的错误结果
 *
 * Flow:
 *   raw.trim → JSON.parse → 必须是非数组对象 → arguments
 *   id 缺失时补 `call_<index>`，保证每条调用都能与结果配对。
 *
 * 为什么保留坏调用：悄悄丢掉会让模型以为参数已被接受，下一轮会重复犯错。
 */
function materializeCalls(pending: PendingCall[]): {
  calls: ToolCallPart[];
  parseErrors: Map<number, string>;
} {
  // calls 与 parseErrors 共用 index，executeCall 按同一 index 取回解析错误。
  const calls: ToolCallPart[] = [];
  const parseErrors = new Map<number, string>();

  pending.forEach((slot, index) => {
    let args: Record<string, unknown> = {};
    const raw = slot.raw.trim();
    // raw 为空视为“无参数”，不算错误。
    if (raw.length > 0) {
      try {
        // JSON.parse：只接受对象；数组和标量都记为参数错误。
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        } else {
          parseErrors.set(index, `Tool arguments must be a JSON object, got: ${raw.slice(0, 200)}`);
        }
      } catch (cause) {
        // 解析异常也只记错误，不删调用——模型需要收到反馈才能自我纠正。
        parseErrors.set(index, `Invalid JSON in tool arguments: ${describe(cause)}`);
      }
    }
    calls.push({
      type: "toolCall",
      // id 缺失时补 call_<index>，保证后续能与工具结果配对。
      id: slot.id || `call_${index}`,
      name: slot.name,
      arguments: args,
    });
  });

  return { calls, parseErrors };
}

interface CallExecution {
  /** 已解析的调用意图。 */
  call: ToolCallPart;
  /** 在本轮调用列表中的下标，用于取回对应的解析错误。 */
  index: number;
  /** 当前轮次，用于标记事件。 */
  turn: number;
  /** 响应是否因输出上限被截断；截断时一律不执行。 */
  truncated: boolean;
  /** 参数 JSON 的解析错误；存在时跳过执行。 */
  parseError?: string;
  /** 本轮工具表，按名字查找实现。 */
  toolMap: Map<string, AgentTool>;
  /** 策略钩子。 */
  hooks: LoopHooks;
  /** 工作区根，传给工具上下文。 */
  projectRoot: string;
  /** 统一取消信号。 */
  signal: AbortSignal;
  /** 时钟注入点。 */
  now: () => number;
  /** 产品级事件出口。 */
  emit: (body: AgentEventBody) => void;
}

/**
 * 单次工具调用的完整策略链。
 *
 * Input（CallExecution）:
 *   call / turn / truncated / parseError  这次调用本身及其短路条件
 *   toolMap                               本轮工具表
 *   hooks                                 权限闸门与结果加工
 *   projectRoot / signal / now / emit     工具上下文与运行时设施
 *
 * Output:
 *   message  待追加的 ToolMessage；toolCallId 与 call.id 严格一致
 *   result   原始 ToolResult，供事件消费者使用
 *
 * Flow:
 *   emit tool_start
 *     → 短路检查：truncated → parseError → signal.aborted（三者都不执行）
 *     → safeDecision（beforeToolCall；钩子崩溃视为拒绝）
 *     → runTool（未知工具 / 执行抛错都转 isError）
 *     → afterToolCall（可选重写；钩子崩溃保留原结果）
 *   emit tool_end（携带 durationMs）
 *
 * Failure: 永不 reject；任何失败都变成 isError 结果，模型下一轮可自行纠正。
 * 副作用：两条事件 + 一次工具执行。
 */
async function executeCall(input: CallExecution): Promise<{ message: ToolMessage; result: ToolResult }> {
  const { call, turn, emit, now } = input;
  // emit tool_start：先发事件，UI 可以立刻显示“正在执行”，哪怕随后被拒绝。
  emit({
    type: "tool_start",
    turn,
    toolCallId: call.id,
    name: call.name,
    args: call.arguments,
  });

  // started 用于 tool_end.durationMs，衡量真正的工具耗时。
  const started = now();
  let result: ToolResult;

  if (input.truncated) {
    // 短路①：length 停止时参数可能不完整，执行等于运行半条命令。
    result = {
      content:
        "Not executed: the response hit the output token limit before this tool call's arguments were complete. Re-issue a smaller call.",
      isError: true,
    };
  } else if (input.parseError) {
    // 短路②：参数 JSON 非法，把解析错误原样回传模型。
    result = { content: `Not executed: ${input.parseError}`, isError: true };
  } else if (input.signal.aborted) {
    // 短路③：run 已中断，不再启动新的外部工作。
    result = { content: "Not executed: the run was interrupted.", isError: true };
  } else {
    // safeDecision：权限闸门；钩子崩溃会被它转成拒绝（fail-closed）。
    const decision = await safeDecision(input.hooks, call);
    if (decision?.block) {
      // 拒绝也产生一条可配对的工具结果，模型才知道为什么没执行。
      result = {
        content: `Permission denied: ${decision.reason ?? "blocked by policy"}`,
        isError: true,
      };
    } else {
      // runTool：本文件唯一真正调用 tool.execute 的地方。
      result = await runTool(input);
    }
  }

  if (input.hooks.afterToolCall) {
    try {
      // afterToolCall：结果加工（如超大输出截断）；钩子崩溃保留原结果。
      result = await input.hooks.afterToolCall(call, result);
    } catch {
      // 钩子失败时保留未变换的结果，不因策略层故障丢掉工具输出。
    }
  }

  // emit tool_end：成功、失败、被拒都发，保证 start/end 严格成对。
  emit({
    type: "tool_end",
    turn,
    toolCallId: call.id,
    name: call.name,
    result,
    durationMs: Math.max(0, now() - started),
  });

  // toolMessage：把结果映射成可落盘的单结果消息，toolCallId 与请求一致。
  return { message: toolMessage(call, result, now()), result };
}

/**
 * 预算拒绝路径。
 *
 * Input:
 *   call / turn  被拒绝的调用与轮次
 *   reason       拒绝原因，写进回传文本
 *   emit / now   事件出口与时钟
 *
 * Output: 与 executeCall 同形状的 message / result，调用方按序落盘。
 *
 * Flow: 构造 isError 结果 → emit tool_start → emit tool_end(0ms) → ToolMessage
 *
 * 为什么仍发事件：trace 必须能区分“预算叫停”和“模型没提出调用”。
 */
async function refuseCall(input: {
  call: ToolCallPart;
  turn: number;
  reason: string;
  emit: (body: AgentEventBody) => void;
  now: () => number;
}): Promise<{ message: ToolMessage; result: ToolResult }> {
  // 先构造 isError 结果；事件与消息都基于同一份 result。
  const result: ToolResult = { content: `Not executed: ${input.reason}.`, isError: true };
  // emit tool_start：与正常调用同样成对，trace 才能区分“被预算拒绝”。
  input.emit({
    type: "tool_start",
    turn: input.turn,
    toolCallId: input.call.id,
    name: input.call.name,
    args: input.call.arguments,
  });
  // emit tool_end：durationMs=0 表示工具根本没启动。
  input.emit({
    type: "tool_end",
    turn: input.turn,
    toolCallId: input.call.id,
    name: input.call.name,
    result,
    durationMs: 0,
  });
  // toolMessage：与 executeCall 保持完全相同的输出形状。
  return { message: toolMessage(input.call, result, input.now()), result };
}

/**
 * 纯映射：ToolCallPart + ToolResult → ToolMessage。
 *
 * 保证 `content.toolCallId` 与 `call.id` 一致；这是 assistant / tool 配对的唯一依据。
 */
function toolMessage(call: ToolCallPart, result: ToolResult, at: number): ToolMessage {
  // 纯映射：不裁剪 content、不改 isError，保证事件与消息描述同一份结果。
  return {
    role: "tool",
    content: {
      type: "toolResult",
      toolCallId: call.id,
      name: call.name,
      content: result.content,
      isError: result.isError,
    },
    at,
  };
}

/**
 * 权限钩子的安全包装。
 *
 * Input:
 *   hooks  可能未安装 beforeToolCall
 *   call   待判定的工具调用
 *
 * Output:
 *   undefined           放行（未安装钩子）
 *   ToolCallDecision    钩子的原始判定
 *   { block: true }     钩子崩溃时的兜底拒绝
 *
 * Flow: 无钩子 → 放行；有钩子 → await；抛错 → 拒绝（fail-closed）
 */
async function safeDecision(
  hooks: LoopHooks,
  call: ToolCallPart,
): Promise<ToolCallDecision | undefined> {
  // 没装钩子 = 放行；这是“无策略”而非“策略允许”。
  if (!hooks.beforeToolCall) return undefined;
  try {
    // 原样返回钩子判定，不在这里附加任何规则。
    return await hooks.beforeToolCall(call);
  } catch (cause) {
    // 钩子自身崩溃 → 失败即关闭，绝不静默放权。
    return { block: true, reason: `permission check failed: ${describe(cause)}` };
  }
}

/**
 * 按名字查找并执行工具。
 *
 * Input:  CallExecution（call / toolMap / projectRoot / signal）
 * Output: ToolResult；未知工具或执行抛错 → isError = true
 * Flow:   toolMap.get(name) → 未命中返回可用工具列表 → 命中则 tool.execute(args, ctx)
 *
 * 注意：事件不在这里发，由 executeCall 统一发，保证成功与失败都有 start/end。
 */
async function runTool(input: CallExecution): Promise<ToolResult> {
  // toolMap.get：未注册的工具不执行，并把可用清单回给模型帮助纠正。
  const tool = input.toolMap.get(input.call.name);
  if (!tool) {
    const available = [...input.toolMap.keys()].join(", ");
    return {
      content: `Unknown tool "${input.call.name}". Available tools: ${available}`,
      isError: true,
    };
  }

  try {
    // tool.execute：传入模型参数与工具上下文（工作区根 + 取消信号）。
    return await tool.execute(input.call.arguments, {
      projectRoot: input.projectRoot,
      signal: input.signal,
    });
  } catch (cause) {
    // 堆栈对模型是噪声；describe 把异常压成一句可行动的说明。
    return { content: `${input.call.name} failed: ${describe(cause)}`, isError: true };
  }
}

/** 把未知的抛出值归一化成一句可读消息：Error 取 message，其余用 String 兜底。 */
function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return String(cause);
}

/**
 * 重试间隔使用的可中断休眠。
 *
 * @param ms     退避时长（毫秒）。
 * @param signal run 被取消时提前 resolve，而不是抛错。
 */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    // 已取消则立即 resolve，不创建定时器。
    if (signal.aborted) return resolve();
    // 故意不 unref：被 await 的退避必须让进程保持存活，
    // 否则 Node 可能在两次重试之间就退出。
    const timer = setTimeout(resolve, ms);
    // abort 监听：取消时清定时器并 resolve，避免 Promise 永远悬挂。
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
