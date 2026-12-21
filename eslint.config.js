import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "dist-server/**", "coverage/**", "node_modules/**", "playwright-report/**", "test-results/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,ts,tsx}"],
    rules: { "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }] },
    languageOptions: { globals: {
      Buffer: "readonly", Blob: "readonly", FormData: "readonly", URL: "readonly", console: "readonly",
      document: "readonly", fetch: "readonly", localStorage: "readonly", navigator: "readonly", process: "readonly",
      setTimeout: "readonly", clearTimeout: "readonly", window: "readonly",
    } },
  },
);
