import { defineConfig } from "vitest/config";

// Several tests start the launcher as a real process, more than once; on a slow Windows runner that alone passes the 5 s default.
export default defineConfig({ test: { setupFiles: ["tests/setup.ts"], testTimeout: 30_000, hookTimeout: 30_000 } });
