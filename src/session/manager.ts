import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { uuidv7 } from "@earendil-works/pi-ai";
import type { AgentEvent } from "../contracts/events.js";
import { SessionStorage, type SessionSummary } from "./storage.js";

/**
 * 会话管理器：把存储绑定到当前对话。
 *
 * 只记录定稿消息（message_end），不记录流式增量——转录的稳定边界是消息，不是 token。
 */
export class SessionManager {
  readonly storage: SessionStorage;
  private currentId?: string;
  private meta?: { cwd: string; model: string; createdAt: string; titleSet: boolean };
  /** 已写入的 eventId；跨 run 保留，切换会话时重建。 */
  private seenEventIds = new Set<string>();

  constructor(storageDir: string) {
    this.storage = new SessionStorage(storageDir);
  }

  get id(): string | undefined {
    return this.currentId;
  }

  /** 新建会话文件。 */
  start(cwd: string, model: string): string {
    this.currentId = uuidv7();
    const createdAt = new Date().toISOString();
    this.storage.create({ id: this.currentId, cwd, createdAt, model });
    this.meta = { cwd, model, createdAt, titleSet: false };
    this.seenEventIds = new Set();
    return this.currentId;
  }

  /**
   * 附加到已有会话（--continue / --session）。
   *
   * attach 是只读的：不重写封面、不截断文件。
   */
  attach(id: string): { messages: AgentMessage[] } {
    const loaded = this.storage.load(id);
    if (!loaded) throw new Error(`会话不存在：${id}`);
    this.currentId = id;
    this.meta = {
      cwd: loaded.header.cwd,
      model: loaded.header.model,
      createdAt: loaded.header.createdAt,
      titleSet: true,
    };
    this.seenEventIds = new Set(this.storage.loadEvents(id).map((e) => e.eventId));
    return { messages: loaded.messages };
  }

  /**
   * 找到当前目录下最近修改的会话。
   *
   * @returns 会话 id；没有匹配时返回 undefined。
   */
  latestForCwd(cwd: string): string | undefined {
    return this.storage.list().find((session) => session.cwd === cwd)?.id;
  }

  /**
   * 找到当前目录下、当前会话之前那条有内容的会话。
   *
   * 与 latestForCwd 的区别：排除 excludeId（刚建的空会话会排在最前），
   * 并要求至少有一条消息——否则 /new 之后 /continue 会接回刚建的空会话。
   *
   * @param cwd        工作目录。
   * @param excludeId  要排除的当前会话 id。
   * @returns 会话 id；没有符合条件的历史会话时返回 undefined。
   */
  previousForCwd(cwd: string, excludeId?: string): string | undefined {
    return this.storage.list().find((session) =>
      session.cwd === cwd && session.id !== excludeId && session.messageCount > 0,
    )?.id;
  }

  /**
   * 列出当前目录下所有有内容的会话，按修改时间倒序。
   *
   * 供 `continue` 在有歧义时让用户选择；title 通常是首条用户消息，
   * 可作为可辨识标签。空会话（只有 header）不列入。
   *
   * @param cwd        工作目录。
   * @param excludeId  要排除的会话 id。
   * @returns 会话摘要列表。
   */
  listForCwd(cwd: string, excludeId?: string): import("./storage.js").SessionSummary[] {
    return this.storage.list().filter((session) =>
      session.cwd === cwd && session.id !== excludeId && session.messageCount > 0,
    );
  }

  /** 记录一条定稿消息；写入失败不得影响正在运行的 Agent。 */
  record(message: AgentMessage): void {
    if (!this.currentId || !this.meta) return;
    if (!this.meta.titleSet && message.role === "user") {
      const text = extractUserText(message);
      if (text) {
        this.storage.setTitle(this.currentId, text.trim().replace(/\s+/g, " ").slice(0, 80));
        this.meta.titleSet = true;
      }
    }
    try {
      this.storage.appendMessage(this.currentId, message);
    } catch {
      // 落盘失败只影响可恢复性，不改变本次运行。
    }
  }

  /**
   * 记录一条产品级事件；写入失败不得影响正在运行的 Agent。
   *
   * 内存去重避免重复投递；重启后由 storage.loadEvents 按 eventId 再去重。
   */
  recordEvent(event: AgentEvent): void {
    if (!this.currentId) return;
    if (this.seenEventIds.has(event.eventId)) return;
    this.seenEventIds.add(event.eventId);
    try {
      this.storage.appendEvent(this.currentId, event);
    } catch {
      // 与消息落盘一致：不影响本次运行。
    }
  }

  /** 读取当前会话的事件日志；未附件会话时返回空。 */
  readEvents(): AgentEvent[] {
    if (!this.currentId) return [];
    return this.storage.loadEvents(this.currentId);
  }

  list(): SessionSummary[] {
    return this.storage.list();
  }
}

/** 用户消息可能是字符串或文本块数组（Pi 的归一化差异）。 */
function extractUserText(message: AgentMessage): string | undefined {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const joined = content
      .map((part) =>
        part && typeof part === "object" && "text" in part
          ? String((part as { text: string }).text)
          : "",
      )
      .join(" ")
      .trim();
    return joined.length > 0 ? joined : undefined;
  }
  return undefined;
}
