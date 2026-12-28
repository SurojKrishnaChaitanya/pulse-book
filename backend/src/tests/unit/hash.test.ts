import { describe, expect, it } from 'vitest';
import { generateOpaqueToken, hashPassword, sha256, verifyPassword } from '../../utils/hash.js';

describe('utils/hash', () => {
  it('computes deterministic SHA-256 hex digest', () => {
    expect(sha256('pulsebook')).toBe(sha256('pulsebook'));
    expect(sha256('pulsebook')).toHaveLength(64);
    expect(sha256('a')).not.toBe(sha256('b'));
  });

  it('generates distinct high-entropy opaque tokens', () => {
    const t1 = generateOpaqueToken();
    const t2 = generateOpaqueToken();
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(40);
  });

  it('hashes and verifies passwords with argon2id', async () => {
    const hash = await hashPassword('MySecurePassword123!');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'MySecurePassword123!')).toBe(true);
    expect(await verifyPassword(hash, 'WrongPassword!')).toBe(false);
  });
});
