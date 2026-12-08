import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@kontourai\/station-sdk\/client$/, replacement: here('./tests/stubs/station-sdk-client.ts') },
      { find: /^@kontourai\/station-sdk$/, replacement: here('./tests/stubs/station-sdk.ts') },
    ],
    dedupe: ['react', 'react-dom'],
  },
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    environment: 'node',
    testTimeout: 30_000,
  },
});
