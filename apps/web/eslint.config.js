import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import rootConfig from "../../eslint.config.js";

export default [
  ...rootConfig,
  {
    files: ["**/*.tsx", "**/*.ts"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
    },
  },
  {
    // public/sw.js runs in a Service Worker global context (self,
    // caches, fetch, clients, URL etc.) — a genuinely different
    // environment from both the Node config files (**/*.cjs, handled in
    // the root config) and the browser/DOM context the rest of this
    // app's client components run in.
    files: ["public/sw.js"],
    languageOptions: {
      globals: { ...globals.serviceworker, ...globals.browser },
    },
  },
];
