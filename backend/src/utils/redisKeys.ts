export function createRedisKeys(prefix: string) {
  return {
    rateLimit: (bucket: string) => `${prefix}rl:${bucket}:`,
    slotLock: (doctorId: string, startTimeIso: string) =>
      `${prefix}lock:slot:${doctorId}:${startTimeIso}`,
    idempotency: (userId: string, method: string, routePattern: string, key: string) =>
      `${prefix}idem:${userId}:${method}:${routePattern}:${key}`,
    bullPrefix: () => `${prefix}bull`,
  };
}
