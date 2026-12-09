import fs from "node:fs";

/**
 * 在追加前确保 JSONL 文件以换行结尾。
 *
 * FIX-019：进程硬杀可能在文件末尾留下无换行的半截 JSON。
 * 若不先补换行，后续 append 会拼在坏行尾部，使后续所有好行永久损坏。
 * 补换行只作用于已经损坏的行尾，不改变正常文件。
 *
 * @param file 目标 JSONL 文件。
 */
export function ensureTrailingNewline(file: string): void {
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) return;
  const fd = fs.openSync(file, "r+");
  try {
    const size = fs.fstatSync(fd).size;
    const last = Buffer.alloc(1);
    fs.readSync(fd, last, 0, 1, size - 1);
    if (last[0] !== 0x0a) fs.writeSync(fd, Buffer.from("\n"), 0, 1, size);
  } finally {
    fs.closeSync(fd);
  }
}

/** 追加一行 JSON，并先修复可能存在的半行结尾。 */
export function appendJsonLine(file: string, record: unknown): void {
  ensureTrailingNewline(file);
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
}
