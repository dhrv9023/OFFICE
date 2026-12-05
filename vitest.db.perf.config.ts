import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

/*
 * Phase 2.9 G3 performance measurements (`npm run test:db:perf`). LOCAL stack only;
 * heavier than `npm run test:db` (10,000 jobs), so run separately. Local numbers are
 * not production evidence.
 */
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['tests/db/perf/**/*.perf.ts'],
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});
