import { describe, expect, it } from 'vitest';
import { fingerprintRequest, stableStringify } from '../../utils/idempotency.js';

describe('utils/idempotency', () => {
  it('canonicalizes object key order recursively and drops undefined', () => {
    const a = stableStringify({ b: 2, a: { z: 1, y: undefined, x: 3 }, c: [1, { b: 2, a: 1 }] });
    const b = stableStringify({ c: [1, { a: 1, b: 2 }], a: { x: 3, z: 1 }, b: 2 });
    expect(a).toBe(b);
  });

  it('produces identical SHA-256 fingerprints regardless of key order', () => {
    const fp1 = fingerprintRequest({ id: '123' }, { startTime: '2026-06-01T10:00:00.000Z', doctorId: 'abc' });
    const fp2 = fingerprintRequest({ id: '123' }, { doctorId: 'abc', startTime: '2026-06-01T10:00:00.000Z' });
    expect(fp1).toBe(fp2);
    expect(fp1).toHaveLength(64);
  });

  it('produces different fingerprints for different payloads or params', () => {
    const fp1 = fingerprintRequest({ id: '1' }, { visitReason: 'Checkup' });
    const fp2 = fingerprintRequest({ id: '2' }, { visitReason: 'Checkup' });
    const fp3 = fingerprintRequest({ id: '1' }, { visitReason: 'Follow-up' });
    expect(fp1).not.toBe(fp2);
    expect(fp1).not.toBe(fp3);
  });
});
