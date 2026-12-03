/**
 * grep 与 find 共用的小型 glob 匹配器。
 *
 * `**` 跨目录，`*` 与 `?` 不跨。整个契约就这么多；花括号展开、字符类等
 * 刻意不支持，以保证模型面对的行为可预测。
 *
 * @param pattern glob 表达式。
 * @returns 作用于“正斜杠相对路径”的判定函数。
 */
export function globMatcher(pattern: string): (value: string) => boolean {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        index += 1;
        if (pattern[index + 1] === "/") {
          index += 1;
          source += "(?:.*/)?";
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  const regex = new RegExp(`^${source}$`);
  return (value: string) => regex.test(value);
}
