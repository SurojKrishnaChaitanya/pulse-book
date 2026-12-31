import { describe, expect, it } from 'vitest';
import { getFriendlyErrorMessage } from '../lib/errors';

describe('lib/errors', () => {
  it('maps known backend error codes to friendly messages', () => {
    expect(getFriendlyErrorMessage('SLOT_LOCKED')).toMatch(/currently holding/i);
    expect(getFriendlyErrorMessage('SLOT_UNAVAILABLE')).toMatch(/just taken/i);
    expect(getFriendlyErrorMessage('HOLD_EXPIRED')).toMatch(/hold expired/i);
    expect(getFriendlyErrorMessage('REFRESH_TOKEN_REUSED')).toMatch(/invalidated/i);
  });

  it('falls back to server message or generic message for unknown codes', () => {
    expect(getFriendlyErrorMessage('UNKNOWN_CODE', 'Custom fallback')).toBe('Custom fallback');
    expect(getFriendlyErrorMessage('UNKNOWN_CODE')).toBe('An unexpected error occurred.');
  });
});
