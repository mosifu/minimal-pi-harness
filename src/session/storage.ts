import fs from "node:fs";
import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AgentEvent } from "../contracts/events.js";
import { appendJsonLine } from "../jsonl.js";

/**
 * 会话封面（文件第一行）。
 *
 * `cwd` 用于 --continue 只匹配当前目录的会话；`model` 用于 UI 展示。
 */
export interface SessionHeader {
  type: "session";
  id: string;
  cwd: string;
  createdAt: string;
  model: string;
  title?: string;
}

/** 消息行。 */
export interface SessionRecord {
  type: "message";
  message: AgentMessage;
}

/** 会话列表项。 */
export interface SessionSummary {
  id: string;
  createdAt: string;
  modifiedAt: string;
  cwd: string;
  model: string;
  title?: string;
  messageCount: number;
}

/**
 * append-only JSONL 存储。
 *
 * Flow: create(封面) → appendMessage × N → load(逐行 JSON.parse，跳过坏行)。
 *
 * 每行一次同步 append 并落盘：进程被硬杀时最坏只丢最后一条，
 * 不会像"截断后重写"那样毁掉整个会话。
 */
export class SessionStorage {
  constructor(private readonly dir: string) {}

  private fileOf(id: string): string {
    // id 由 uuidv7 生成；这里再过滤一次，避免路径穿越。
    return path.join(this.dir, `${id.replace(/[^a-zA-Z0-9_-]/g, "_")}.jsonl`);
  }

  /**
   * 事件日志的独立文件。
   *
   * 必须与消息文件分开：setTitle() 会原子重写消息文件，
   * 事件写在同一个文件里会被静默抹掉。
   */
  private eventFileOf(id: string): string {
    return path.join(this.dir, `${id.replace(/[^a-zA-Z0-9_-]/g, "_")}.events.jsonl`);
  }

  init(): void {
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /** 写封面；标题为空时可被后续 setTitle 覆盖。 */
  create(header: Omit<SessionHeader, "type">): void {
    this.init();
    const full: SessionHeader = { type: "session", ...header };
    fs.writeFileSync(this.fileOf(header.id), `${JSON.stringify(full)}\n`, "utf8");
  }

  /**
   * 写入标题：因为 append-only，这里用原子替换整个文件。
   * 只在首条用户消息时发生一次；崩溃最坏留下原封面，不会丢消息。
   */
  setTitle(id: string, title: string): void {
    const loaded = this.load(id);
    if (!loaded) return;
    const header: SessionHeader = { ...loaded.header, title };
    const lines = [
      JSON.stringify(header),
      ...loaded.messages.map((message) => JSON.stringify({ type: "message", message })),
    ];
    const temp = `${this.fileOf(id)}.tmp`;
    fs.writeFileSync(temp, `${lines.join("\n")}\n`, "utf8");
    fs.renameSync(temp, this.fileOf(id));
  }

  appendMessage(id: string, message: AgentMessage): void {
    this.init();
    const record: SessionRecord = { type: "message", message };
    appendJsonLine(this.fileOf(id), record);
  }

  /** 追加一条产品级事件；坏行不影响后续读取，硬杀半行由 appendJsonLine 修复。 */
  appendEvent(id: string, event: AgentEvent): void {
    this.init();
    appendJsonLine(this.eventFileOf(id), event);
  }

  /**
   * 读取事件日志；跳过坏行与重复 eventId。
   *
   * 幂等按 eventId 去重：进程在 append 中途崩溃时，
   * 恢复后重放不会把同一事件算两次。
   */
  loadEvents(id: string): AgentEvent[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.eventFileOf(id), "utf8");
    } catch {
      return [];
    }
    const events: AgentEvent[] = [];
    const seen = new Set<string>();
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line) as AgentEvent;
        if (!event.eventId || seen.has(event.eventId)) continue;
        seen.add(event.eventId);
        events.push(event);
      } catch {
        continue;
      }
    }
    return events;
  }

  exists(id: string): boolean {
    return fs.existsSync(this.fileOf(id));
  }

  /**
   * 读取会话；容忍最后一行被写了一半（进程崩溃）。
   *
   * @returns 封面与消息列表；无封面时返回 undefined。
   */
  load(id: string): { header: SessionHeader; messages: AgentMessage[] } | undefined {
    let raw: string;
    try {
      raw = fs.readFileSync(this.fileOf(id), "utf8");
    } catch {
      return undefined;
    }
    const lines = raw.split("\n").filter((line) => line.trim().length > 0);
    if (lines.length === 0) return undefined;

    let header: SessionHeader | undefined;
    const messages: AgentMessage[] = [];
    for (const line of lines) {
      let parsed: SessionRecord | SessionHeader;
      try {
        parsed = JSON.parse(line) as SessionRecord | SessionHeader;
      } catch {
        continue; // 坏行只跳过，不让整个会话失效
      }
      if (parsed.type === "session") header = parsed as SessionHeader;
      else if (parsed.type === "message") messages.push((parsed as SessionRecord).message);
    }
    return header ? { header, messages } : undefined;
  }

  /** 最新修改优先的会话列表。 */
  list(): SessionSummary[] {
    this.init();
    const summaries: SessionSummary[] = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const id = name.slice(0, -".jsonl".length);
      const loaded = this.load(id);
      if (!loaded) continue;
      let modifiedAt = loaded.header.createdAt;
      try {
        modifiedAt = fs.statSync(this.fileOf(id)).mtime.toISOString();
      } catch {
        // 保留 createdAt
      }
      summaries.push({
        id,
        createdAt: loaded.header.createdAt,
        modifiedAt,
        cwd: loaded.header.cwd,
        model: loaded.header.model,
        title: loaded.header.title,
        messageCount: loaded.messages.length,
      });
    }
    summaries.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return summaries;
  }
}
