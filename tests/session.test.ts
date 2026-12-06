import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { SessionStorage } from "../src/session/storage.js";
import { SessionManager } from "../src/session/manager.js";

const userMessage = (text: string): AgentMessage =>
  ({ role: "user", content: text, timestamp: 1 }) as AgentMessage;
const assistantMessage = (text: string): AgentMessage =>
  ({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop", timestamp: 2 }) as AgentMessage;

describe("JSONL 会话存储", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "minipi-session-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("封面在第一行，消息逐行追加", () => {
    const storage = new SessionStorage(dir);
    storage.create({ id: "s1", cwd: "/workspace", createdAt: "2026-01-01T00:00:00Z", model: "mock" });
    storage.appendMessage("s1", userMessage("hello"));
    storage.appendMessage("s1", assistantMessage("hi"));

    const raw = fs.readFileSync(path.join(dir, "s1.jsonl"), "utf8");
    const lines = raw.trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!).type).toBe("session");
    expect(JSON.parse(lines[1]!).message.content).toBe("hello");

    const loaded = storage.load("s1");
    expect(loaded?.header.cwd).toBe("/workspace");
    expect(loaded?.messages).toHaveLength(2);
  });

  it("容忍最后一行撕裂（崩溃在写入中途）", () => {
    const storage = new SessionStorage(dir);
    storage.create({ id: "s2", cwd: "/workspace", createdAt: "2026-01-01T00:00:00Z", model: "mock" });
    storage.appendMessage("s2", userMessage("first"));
    fs.appendFileSync(path.join(dir, "s2.jsonl"), '{"type":"message","mess');

    const loaded = storage.load("s2");
    expect(loaded?.messages).toHaveLength(1);
    expect((loaded?.messages[0] as { content?: unknown })?.content).toBe("first");
  });

  it("无封面文件视为无效会话", () => {
    fs.writeFileSync(path.join(dir, "bad.jsonl"), '{"type":"message","message":{}}\n');
    expect(new SessionStorage(dir).load("bad")).toBeUndefined();
  });

  it("列表按修改时间倒序", () => {
    const storage = new SessionStorage(dir);
    storage.create({ id: "old", cwd: "/w", createdAt: "2026-01-01T00:00:00Z", model: "m" });
    fs.utimesSync(path.join(dir, "old.jsonl"), new Date("2026-01-01"), new Date("2026-01-01"));
    storage.create({ id: "new", cwd: "/w", createdAt: "2026-01-02T00:00:00Z", model: "m" });
    fs.utimesSync(path.join(dir, "new.jsonl"), new Date("2026-01-02"), new Date("2026-01-02"));

    expect(storage.list().map((s) => s.id)).toEqual(["new", "old"]);
  });
});

describe("会话管理器", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "minipi-mgr-"));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("记录首条用户消息作为标题", () => {
    const manager = new SessionManager(dir);
    const id = manager.start("/workspace", "mock");
    manager.record(userMessage("  解释  这个项目  "));
    manager.record(assistantMessage("ok"));

    const loaded = manager.storage.load(id);
    expect(loaded?.header.title).toBe("解释 这个项目");
    expect(loaded?.messages).toHaveLength(2);
  });

  it("attach 只读恢复历史消息", () => {
    const manager = new SessionManager(dir);
    const id = manager.start("/workspace", "mock");
    manager.record(userMessage("q"));
    manager.record(assistantMessage("a"));

    const restored = new SessionManager(dir).attach(id);
    expect(restored.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("latestForCwd 只匹配当前目录", () => {
    const manager = new SessionManager(dir);
    manager.storage.create({ id: "here", cwd: "/workspace", createdAt: "2026-01-02T00:00:00Z", model: "m" });
    manager.storage.create({ id: "there", cwd: "/other", createdAt: "2026-01-03T00:00:00Z", model: "m" });
    expect(manager.latestForCwd("/workspace")).toBe("here");
    expect(manager.latestForCwd("/missing")).toBeUndefined();
  });

  it("previousForCwd 排除当前会话与空会话", () => {
    const manager = new SessionManager(dir);
    // 旧会话有消息，新会话为空且修改时间更晚。
    manager.start("/workspace", "m");
    manager.record(userMessage("q"));
    const oldId = manager.list()[0]!.id;
    manager.start("/workspace", "m"); // 新空会话，修改时间更晚
    const emptyId = manager.list()[0]!.id;
    expect(oldId).not.toBe(emptyId);
    expect(manager.previousForCwd("/workspace", emptyId)).toBe(oldId);
    expect(manager.previousForCwd("/workspace", oldId)).toBeUndefined();
    expect(manager.previousForCwd("/missing", emptyId)).toBeUndefined();
  });

  it("不存在的 id 抛出可行动错误", () => {
    expect(() => new SessionManager(dir).attach("missing")).toThrow(/会话不存在/);
  });
});
