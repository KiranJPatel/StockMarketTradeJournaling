// Flat config (ESLint 9+/10). Shared baseline for every workspace — apps
// can layer stricter rules on top but shouldn't need a from-scratch config.
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/.next/**",
      "**/generated/**",
      "**/node_modules/**",
      "**/coverage/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Plain CommonJS config files (jest.config.cjs, etc.) — not part of
    // the TypeScript program, so they need Node's CJS globals explicitly.
    files: ["**/*.cjs"],
    languageOptions: {
      globals: globals.node,
      sourceType: "commonjs",
    },
  },
  {
    rules: {
      // Underscore-prefixed args/vars are an intentional "unused on
      // purpose" signal (e.g. destructuring to drop a field) — don't
      // fight that convention.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
);
