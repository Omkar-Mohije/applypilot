import js from "@eslint/js";
import globals from "globals";

const IAF_GLOBALS = {
  IAFProfile: "readonly",
  IAFPermissions: "readonly",
  IAFDb: "readonly",
  IAFAdapters: "readonly",
  IAFMatcher: "readonly",
  IAFDom: "readonly",
  IAFHud: "readonly"
};

export default [
  {
    ignores: ["node_modules/**", "dist/**", "bridge/**"]
  },
  js.configs.recommended,
  {
    rules: {
      // Allow intentionally ignored catch bindings prefixed with "_" (e.g. catch (_err))
      "no-unused-vars": ["error", { caughtErrorsIgnorePattern: "^_" }],
      // Allow intentionally empty catch blocks for best-effort DOM/storage fallbacks
      "no-empty": ["error", { allowEmptyCatch: true }]
    }
  },
  {
    files: ["extension/lib/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        ...globals.browser,
        ...globals.node,
        ...IAF_GLOBALS
      }
    }
  },
  {
    files: ["extension/background.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        ...globals.serviceworker,
        chrome: "readonly",
        importScripts: "readonly",
        ...IAF_GLOBALS
      }
    }
  },
  {
    files: ["extension/content.js", "extension/popup.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        ...globals.browser,
        chrome: "readonly",
        ...IAF_GLOBALS
      }
    }
  },
  {
    files: ["tests/**/*.mjs", "scripts/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        ...globals.node,
        ...globals.browser,
        chrome: "readonly",
        ...IAF_GLOBALS
      }
    }
  }
];
