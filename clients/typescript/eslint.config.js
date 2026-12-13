// ESLint 10 flat config. TypeScript is checked by `tsc` (typecheck); ESLint adds the code rules.
import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // src/gen is generated (`just generate`), never edited or linted by hand. Maven writes into
  // target/, Javadoc's scripts among it.
  { ignores: ["**/node_modules/", "**/dist/", "**/target/", "**/coverage/", "**/src/gen/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...tseslint.configs.stylistic,
  {
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node, ...globals.es2025 },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      eqeqeq: ["error", "always"],
    },
  },
);
