import { defineConfig } from 'vitest/config';

// Worker code runs in Node here; tests/d1.ts stands in for D1 and R2.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
