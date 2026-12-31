import { useEffect, useState } from 'react';
import { computeServerOffsetMs, formatCountdown, getRemainingMs } from '../lib/time';

export interface CountdownState {
  remainingMs: number;
  formatted: string;
  isExpired: boolean;
}

export function useCountdown(
  expiresAtIso: string | null | undefined,
  serverTimeIso?: string | null,
): CountdownState {
  const [serverOffsetMs, setServerOffsetMs] = useState<number>(() =>
    serverTimeIso ? computeServerOffsetMs(serverTimeIso) : 0,
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (serverTimeIso) {
      setServerOffsetMs(computeServerOffsetMs(serverTimeIso));
    }
  }, [serverTimeIso]);

  useEffect(() => {
    if (!expiresAtIso) {
      return;
    }
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => {
      window.clearInterval(id);
    };
  }, [expiresAtIso]);

  if (!expiresAtIso) {
    return { remainingMs: 0, formatted: '00:00', isExpired: false };
  }

  const remainingMs = getRemainingMs(expiresAtIso, nowMs, serverOffsetMs);
  return {
    remainingMs,
    formatted: formatCountdown(remainingMs),
    isExpired: remainingMs <= 0,
  };
}
