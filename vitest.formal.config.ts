import { defineConfig } from 'vitest/config';

/**
 * Dedicated Vitest configuration for Tier 2 Formal Verification (Z3 SMT Solver).
 *
 * Uses the Node environment (zero jsdom overhead) so Z3's WebAssembly module loads
 * cleanly and proves unbounded universal theorems in ~1-5 seconds.
 */
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/formal/**/*.formal.test.ts'],
    testTimeout: 30_000,
    fileParallelism: false,
  },
});
