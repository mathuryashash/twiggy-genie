import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": import.meta.dirname } },
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // Tests never call a real model: the key is removed for every test run.
    env: { GEMINI_API_KEY: "", DATABASE_URL: "", SIM_SPEED: "1" },
  },
});
