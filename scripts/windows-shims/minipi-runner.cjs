// 纯 ASCII 的 .cmd shim 通过这个文件间接启动，
// 中文路径以 UTF-8 写在 JS 源码里，由 Node 正确读取，不受 cmd 代码页影响。
const { spawnSync } = require("node:child_process");

const NODE = "C:\\Users\\86151\\.workbuddy\\binaries\\node\\versions\\22.23.4-6\\node.exe";
const ENTRY = "D:\\work_soft\\work_space\\AGENT_LEARN\\复刻tinycode\\minimal-pi-harness\\dist\\cli\\index.js";

const result = spawnSync(NODE, [ENTRY, ...process.argv.slice(2)], { stdio: "inherit" });
if (result.error) {
  process.stderr.write(String(result.error) + "\n");
  process.exit(1);
}
process.exit(result.status ?? 1);
