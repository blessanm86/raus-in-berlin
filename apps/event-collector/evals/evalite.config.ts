import { defineConfig } from 'evalite/config';
import { createInMemoryStorage } from 'evalite/in-memory-storage';
export default defineConfig({
  storage: createInMemoryStorage,
  cache: false,
  hideTable: true,
  maxConcurrency: 1,
  testTimeout: 10000,
  setupFiles: ['./guard-setup.ts'],
  viteConfig: { test: { maxWorkers: 1, fileParallelism: false } },
});
