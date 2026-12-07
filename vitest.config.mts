import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Each package runs with its own cwd; archived benchmarks/evals are never discovered.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: [fileURLToPath(new URL('./tests/offline-setup.ts', import.meta.url))],
    passWithNoTests: false,
    watch: false,
  },
});
