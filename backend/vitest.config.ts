import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Suites like api/attachments/candidates spawn real servers (npx tsx
    // server.ts on random ports). Windows + parallel spawns race the 10s hook
    // timeout, so run test files sequentially with generous hook time.
    fileParallelism: false,
    hookTimeout: 40_000,
    testTimeout: 40_000,
  },
});
