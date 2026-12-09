import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/contracts/events.js";
import { SessionManager } from "../src/session/manager.js";
import { SessionStorage } from "../src/session/storage.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "minipi-events-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function event(eventId: string, type: AgentEvent["type"] = "notice"): AgentEvent {
  return {
    eventId,
    sessionId: "s1",
    runId: "r1",
    sequence: Number(eventId.split(":")[1] ?? 0),
    at: Date.now(),
    type,
  } as AgentEvent;
}

describe("事件日志独立存储", () => {
  it("事件写入独立文件，不污染消息文件", () => {
    const storage = new SessionStorage(dir);
    storage.create({ id: "s1", cwd: dir, createdAt: "now", model: "mock" });
    storage.appendEvent("s1", event("r1:0", "run_start"));
    expect(fs.existsSync(path.join(dir, "s1.events.jsonl"))).toBe(true);
    expect(storage.load("s1")?.messages).toEqual([]);
  });

  it("setTitle 重写消息文件后事件仍然存在", () => {
    const storage = new SessionStorage(dir);
    storage.create({ id: "s1", cwd: dir, createdAt: "now", model: "mock" });
    storage.appendEvent("s1", event("r1:0", "run_start"));
    storage.setTitle("s1", "标题");
    expect(storage.load("s1")?.header.title).toBe("标题");
    expect(storage.loadEvents("s1").map((e) => e.eventId)).toEqual(["r1:0"]);
  });

  it("按 eventId 去重，坏行跳过", () => {
    const storage = new SessionStorage(dir);
    storage.create({ id: "s1", cwd: dir, createdAt: "now", model: "mock" });
    storage.appendEvent("s1", event("r1:0"));
    storage.appendEvent("s1", event("r1:0"));
    storage.appendEvent("s1", event("r1:1"));
    fs.appendFileSync(path.join(dir, "s1.events.jsonl"), "坏行\n", "utf8");
    expect(storage.loadEvents("s1").map((e) => e.eventId)).toEqual(["r1:0", "r1:1"]);
  });

  it("硬杀留下半行后，重启追加的新事件仍完整可读", () => {
    const storage = new SessionStorage(dir);
    storage.create({ id: "s1", cwd: dir, createdAt: "now", model: "mock" });
    storage.appendEvent("s1", event("r1:0"));

    // 模拟进程在 write 中途被杀：留下无换行的半截 JSON。
    fs.appendFileSync(path.join(dir, "s1.events.jsonl"), '{"eventId":"r1:1","sequence":', "utf8");

    // 新进程继续追加：appendFileSync 会接在半行后面，形成一条坏行 + 一条好行。
    storage.appendEvent("s1", event("r1:2"));
    const ids = storage.loadEvents("s1").map((e) => e.eventId);

    expect(ids).toContain("r1:0");
    expect(ids).toContain("r1:2");
    expect(ids).not.toContain("r1:1");
  });

  it("读取不存在的会话返回空数组", () => {
    expect(new SessionStorage(dir).loadEvents("missing")).toEqual([]);
  });
});

describe("SessionManager 事件记录", () => {
  it("未开始会话时记录被忽略", () => {
    const manager = new SessionManager(dir);
    expect(() => manager.recordEvent(event("r1:0"))).not.toThrow();
    expect(manager.readEvents()).toEqual([]);
  });

  it("记录后可读；重复 eventId 只写一次", () => {
    const manager = new SessionManager(dir);
    manager.start(dir, "mock");
    manager.recordEvent(event("r1:0"));
    manager.recordEvent(event("r1:0"));
    manager.recordEvent(event("r1:1"));
    expect(manager.readEvents().map((e) => e.eventId)).toEqual(["r1:0", "r1:1"]);
  });

  it("新会话清空去重集合", () => {
    const manager = new SessionManager(dir);
    manager.start(dir, "mock");
    manager.recordEvent(event("r1:0"));
    manager.start(dir, "mock");
    manager.recordEvent(event("r2:0"));
    expect(manager.readEvents().map((e) => e.eventId)).toEqual(["r2:0"]);
  });

  it("恢复会话时从已有事件重建去重集合", () => {
    const first = new SessionManager(dir);
    const id = first.start(dir, "mock");
    first.recordEvent(event("r1:0"));

    const second = new SessionManager(dir);
    second.attach(id);
    second.recordEvent(event("r1:0")); // 重复，应被跳过
    second.recordEvent(event("r2:0"));
    expect(second.readEvents().map((e) => e.eventId)).toEqual(["r1:0", "r2:0"]);
  });
});
