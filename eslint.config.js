import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules/**", "dist/**", "coverage/**"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  {
    files: ["web/**/*.js"],
    languageOptions: {
      globals: {
        clearInterval: "readonly",
        document: "readonly",
        setInterval: "readonly",
        window: "readonly",
      },
    },
  },
);
