import { defineConfig } from "vitest/config";

// Integration tests share one database, including the day's spend total, so files run one at a time.
export default defineConfig({ test: { fileParallelism: false } });
