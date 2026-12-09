import fs from "node:fs";
import path from "node:path";

/** 首次引导状态。 */
export interface OnboardingState {
  /** 版本标记；文本变更时递增可让老用户也看到新引导。 */
  version: number;
  /** 用户是否已看过该版本引导。 */
  seen: boolean;
  /** 首次展示时间（epoch 毫秒）。 */
  seenAt?: number;
}

/** 当前引导版本；文本发生实质变化时递增。 */
export const ONBOARDING_VERSION = 1;

/** 状态文件名，与会话/费用台账同放一个 home 目录。 */
const STATE_FILE = "onboarding.json";

/**
 * 解析 home 目录：允许 MINIPI_HOME 重定向以便测试隔离。
 *
 * @returns home 目录绝对路径。
 */
export function homeDir(): string {
  return process.env.MINIPI_HOME
    ? path.resolve(process.env.MINIPI_HOME)
    : path.join(process.env.HOME ?? process.env.USERPROFILE ?? ".", ".minipi");
}

/**
 * 读取引导状态。
 *
 * 文件缺失、坏 JSON、字段不全都视为"未看过"——引导是体验增强，
 * 状态损坏时宁可多显示一次，也不能阻止启动。
 *
 * @param dir home 目录；省略时用 homeDir()。
 * @returns 引导状态。
 */
export function loadOnboarding(dir: string = homeDir()): OnboardingState {
  try {
    const raw = fs.readFileSync(path.join(dir, STATE_FILE), "utf8");
    const parsed = JSON.parse(raw) as Partial<OnboardingState>;
    return {
      version: typeof parsed.version === "number" ? parsed.version : 0,
      seen: parsed.seen === true,
      ...(typeof parsed.seenAt === "number" ? { seenAt: parsed.seenAt } : {}),
    };
  } catch {
    return { version: 0, seen: false };
  }
}

/**
 * 标记当前版本引导已展示。
 *
 * 写入失败被吞掉：引导状态不是关键数据，不能因目录只读而中断启动。
 *
 * @param dir home 目录；省略时用 homeDir()。
 * @param at  展示时刻，便于测试注入确定性时间。
 */
export function markOnboardingSeen(dir: string = homeDir(), at: number = Date.now()): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const state: OnboardingState = { version: ONBOARDING_VERSION, seen: true, seenAt: at };
    fs.writeFileSync(path.join(dir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`, "utf8");
  } catch {
    // 引导状态写入失败不影响功能。
  }
}

/**
 * 判断是否需要展示引导。
 *
 * @param state 当前状态。
 * @returns true 表示当前版本尚未展示过。
 */
export function needsOnboarding(state: OnboardingState): boolean {
  return !state.seen || state.version < ONBOARDING_VERSION;
}

/**
 * 生成首次引导文本。
 *
 * 三条内容对应新手最常见的三个问题：能做什么、怎么开始、怎么求助。
 * 刻意不写配置细节——那属于使用指南，首次启动信息密度必须低。
 *
 * @param modelLabel 当前模型标识，让新手知道连的是哪一个。
 * @returns 引导文本（多行）。
 */
export function onboardingText(modelLabel: string): string {
  return [
    "",
    "────────────────────────────────────────────────────────────",
    " 欢迎使用 minipi —— 你已在真实工作目录中",
    "",
    ` 当前模型：${modelLabel}`,
    "",
    " 1. 直接说任务，例如：帮我找出所有 TODO 并列出文件",
    " 2. 输入 /help 查看全部命令；/cost 查看本次花费",
    " 3. 写操作会先征求你的同意；Ctrl+D 或 /exit 退出",
    "",
    " 提示：第一次使用建议输入 /help 后试一个只读任务。",
    "────────────────────────────────────────────────────────────",
    "",
  ].join("\n");
}
