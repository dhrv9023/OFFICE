import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

/*
 * Phase 2.9 database tests (`npm run test:db`). They need the LOCAL Supabase stack
 * (`npm run supabase:start`), so they are not part of `npm test`. Each test works
 * inside a transaction that is rolled back; deferred constraints are forced with
 * `SET CONSTRAINTS ALL IMMEDIATE` so commit-time checks run without committing.
 */
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['tests/db/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
  },
});
