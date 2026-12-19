import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";

export default tseslint.config(
  {
    ignores: [
      "dist",
      "node_modules",
      ".venv*",
      "vite.config.js",
      "vite.config.d.ts",
    ],
  },

  js.configs.recommended,

  ...tseslint.configs.recommended,

  {
    files: ["scripts/*.mjs"],
    languageOptions: {
      globals: { console: "readonly", process: "readonly", URL: "readonly", setTimeout: "readonly" },
    },
  },
  {
    files: ["scripts/test-reports-redesign.mjs"],
    // Node globals plus browser callbacks serialized into Playwright's page context.
    languageOptions: {
      globals: { Buffer: "readonly", PopStateEvent: "readonly", URLSearchParams: "readonly", document: "readonly", innerWidth: "readonly", window: "readonly" },
    },
  },
  {
    files: ["scripts/test-*workspace*.mjs"],
    // Browser callbacks are serialized into Playwright's page context.
    languageOptions: {
      globals: { document: "readonly", innerWidth: "readonly", getComputedStyle: "readonly" },
    },
  },

  {
    files: ["**/*.{ts,tsx}"],

    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
    },

    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },

    rules: {
      ...reactHooks.configs.recommended.rules,

      "react-refresh/only-export-components": [
        "warn",
        {
          allowConstantExport: true,
        },
      ],

      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
    },
  },
);
