import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", "fixtures/**", "coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Demo、验证脚本与 QA 复现脚本都是 Node ESM，需要 console/process 等全局；TS 源码不涉及。
    files: ["demo/**/*.mjs", "scripts/**/*.mjs", "test-artifacts/**/*.mjs"],
    languageOptions: {
      globals: {
        console: "readonly", process: "readonly",
        setTimeout: "readonly", clearTimeout: "readonly", performance: "readonly",
      },
    },
  },
  {
    // Windows shim runner 是 Node CommonJS，需要 require/process 全局。
    files: ["scripts/windows-shims/*.cjs"],
    languageOptions: {
      globals: { require: "readonly", process: "readonly", module: "readonly", __dirname: "readonly" },
    },
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
);
