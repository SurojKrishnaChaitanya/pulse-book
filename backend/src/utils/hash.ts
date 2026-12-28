import { createHash, randomBytes } from 'node:crypto';
import argon2 from 'argon2';

export function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

export function generateOpaqueToken(): string {
  // 256-bit random opaque token, base64url encoded for cookie safety.
  return randomBytes(32).toString('base64url');
}

export async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, {
    type: argon2.argon2id,
  });
}

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  return argon2.verify(hash, plain);
}
