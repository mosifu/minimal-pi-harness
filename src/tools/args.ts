import { ToolError } from "../contracts/errors.js";

/**
 * 从模型给出的 JSON 中读取字符串参数。
 *
 * @param args    原始参数对象；其中的值一律视为不可信输入。
 * @param key     要读取的属性名。
 * @param options `required: false` 表示缺省时返回 ""；`fallback` 表示返回默认值；
 *                两者都不给，则缺省时抛错。
 * @returns 字符串值（显式允许时可以为空串）。
 * @throws ToolError 缺参或类型不对时抛出，让模型收到一句可纠正的说明，
 *         而不是把 `undefined` 一路传进 `fs`。
 */
export function stringArg(
  args: Record<string, unknown>,
  key: string,
  options: { required?: boolean; fallback?: string } = {},
): string {
  const value = args[key];
  if (typeof value === "string") return value;
  if (value === undefined || value === null) {
    if (options.fallback !== undefined) return options.fallback;
    if (options.required === false) return "";
    throw new ToolError(`Missing required string argument \`${key}\`.`, "invalid_args");
  }
  throw new ToolError(`Argument \`${key}\` must be a string.`, "invalid_args");
}

/**
 * 读取数值参数，并把数字字符串强制转换。
 *
 * @param args    原始参数对象。
 * @param key     属性名。
 * @param options 缺省时用 `fallback`；`min`/`max` 采用**截断**而非报错——
 *                略超上限的 limit 不该让一次本来合法的读取失败。
 * @returns 取整后的数值、默认值；缺省且无默认值时返回 undefined。
 * @throws ToolError 值存在但不是有限数时抛出。
 */
export function numberArg(
  args: Record<string, unknown>,
  key: string,
  options: { fallback?: number; min?: number; max?: number } = {},
): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return options.fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) {
    throw new ToolError(`Argument \`${key}\` must be a number.`, "invalid_args");
  }
  if (options.min !== undefined && parsed < options.min) return options.min;
  if (options.max !== undefined && parsed > options.max) return options.max;
  return Math.trunc(parsed);
}

/**
 * 读取布尔参数。
 *
 * @param args     原始参数对象。
 * @param key      属性名。
 * @param fallback 键缺省时使用。
 * @returns 布尔值。同时接受 "true"/"false" 字符串，因为部分模型会把布尔值加引号。
 * @throws ToolError 其他类型或其他字符串值时抛出。
 */
export function booleanArg(
  args: Record<string, unknown>,
  key: string,
  fallback = false,
): boolean {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new ToolError(`Argument \`${key}\` must be a boolean.`, "invalid_args");
}
