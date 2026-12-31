import type { InternalAxiosRequestConfig } from 'axios';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  getAccessToken,
  rawRefreshClient,
  refreshAccessToken,
  resetRefreshStateForTests,
} from '../api/http';

describe('api/http single-flight refresh', () => {
  beforeEach(() => {
    resetRefreshStateForTests();
    localStorage.clear();
  });

  it('deduplicates concurrent refresh calls into one network request and keeps token in memory only', async () => {
    let callCount = 0;
    const prevAdapter = rawRefreshClient.defaults.adapter;

    rawRefreshClient.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
      callCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return {
        data: {
          success: true,
          data: {
            accessToken: 'fresh-memory-token',
            user: {
              id: 'u1',
              email: 'a@example.com',
              fullName: 'Alice',
              role: 'PATIENT',
              timezone: 'UTC',
            },
          },
          meta: { requestId: 'req-1' },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    };

    try {
      const [r1, r2, r3] = await Promise.all([
        refreshAccessToken(),
        refreshAccessToken(),
        refreshAccessToken(),
      ]);

      expect(callCount).toBe(1);
      expect(r1?.accessToken).toBe('fresh-memory-token');
      expect(r2?.accessToken).toBe('fresh-memory-token');
      expect(r3?.accessToken).toBe('fresh-memory-token');
      expect(getAccessToken()).toBe('fresh-memory-token');
      expect(localStorage.length).toBe(0);
    } finally {
      if (prevAdapter === undefined) {
        delete rawRefreshClient.defaults.adapter;
      } else {
        rawRefreshClient.defaults.adapter = prevAdapter;
      }
    }
  });
});
