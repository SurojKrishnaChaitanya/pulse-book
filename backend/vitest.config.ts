import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/tests/unit/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'integration',
          environment: 'node',
          include: ['src/tests/integration/**/*.test.ts'],
          globalSetup: ['./src/tests/setup/globalSetup.ts'],
          fileParallelism: false,
          testTimeout: 20000,
          hookTimeout: 20000,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/services/**/*.ts', 'src/utils/**/*.ts'],
    },
  },
});
