import fs from "node:fs";
import path from "node:path";
import { resolveWorkspacePath } from "../tools/paths.js";

/**
 * Checkpoint：编辑前做文件快照，按调用 id 回滚。
 *
 * Flow: edit 执行前 → capture(paths) → 快照写入 .tinycode/checkpoints/<id>.json
 *       → 失败或被拒 → restore(id) 逐字节写回。
 *
 * 边界：只快照显式声明的路径；不追踪 bash 造成的间接改动（如实声明，不冒充完整 undo）。
 */
export interface Snapshot {
  id: string;
  at: number;
  files: Record<string, string | null>;
}

export class CheckpointStore {
  constructor(private readonly projectRoot: string) {}

  private get dir(): string {
    return path.join(resolveWorkspacePath(this.projectRoot, "."), ".tinycode", "checkpoints");
  }

  /**
   * @param id    调用 id，用于配对回滚。
   * @param paths 相对项目根的路径列表。
   * @returns 快照；不存在的文件记为 null，回滚时会删除。
   */
  capture(id: string, paths: readonly string[]): Snapshot {
    const files: Record<string, string | null> = {};
    for (const relative of paths) {
      const absolute = resolveWorkspacePath(this.projectRoot, relative);
      try {
        files[relative] = fs.readFileSync(absolute, "utf8");
      } catch {
        files[relative] = null;
      }
    }
    const snapshot: Snapshot = { id, at: Date.now(), files };
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file(id), JSON.stringify(snapshot, null, 2), "utf8");
    return snapshot;
  }

  /** 回滚到指定快照；返回实际写回的路径。 */
  restore(id: string): string[] {
    const snapshot = this.load(id);
    if (!snapshot) return [];
    const restored: string[] = [];
    for (const [relative, content] of Object.entries(snapshot.files)) {
      const absolute = resolveWorkspacePath(this.projectRoot, relative);
      if (content === null) {
        try {
          fs.unlinkSync(absolute);
        } catch {
          // 原本就不存在，无需处理。
        }
      } else {
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, content, "utf8");
      }
      restored.push(relative);
    }
    fs.rmSync(this.file(id), { force: true });
    return restored;
  }

  load(id: string): Snapshot | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.file(id), "utf8")) as Snapshot;
    } catch {
      return undefined;
    }
  }

  private file(id: string): string {
    return path.join(this.dir, `${id.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`);
  }
}
