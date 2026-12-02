import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/*
 * The browser reaches the local provider service (server/main.ts) through this
 * proxy, so the app and the service share an origin and no CORS is ever needed.
 * The service holds the model API key; the browser never does (Phase 2.1).
 */
const providerService = {
  '/api/provider-service': {
    target: process.env.PROJECT_HQ_PROVIDER_URL ?? 'http://127.0.0.1:8787',
    changeOrigin: false,
  },
};

export default defineConfig({
  server: { proxy: providerService },
  preview: { proxy: providerService },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    // Phaser is loaded as its own lazy chunk (~1.2 MB minified); the app shell stays small.
    chunkSizeWarningLimit: 1600,
  },
  test: {
    // Most tests are pure logic. Component tests opt in with `// @vitest-environment jsdom`.
    environment: 'node',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'server/**/*.test.ts'],
    css: false,
  },
});
