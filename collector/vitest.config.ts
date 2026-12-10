import { defineConfig } from 'vitest/config';

// Phase 1 will switch to @cloudflare/vitest-pool-workers for D1-backed tests.
// Scaffold keeps plain Vitest for pure unit tests (path/query parsing).
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
