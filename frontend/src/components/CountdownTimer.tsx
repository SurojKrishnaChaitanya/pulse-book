import { useEffect, useRef } from 'react';
import { useCountdown } from '../hooks/useCountdown';

export function CountdownTimer({
  expiresAt,
  serverTime,
  onExpire,
  label = 'Hold expires in',
}: {
  expiresAt: string;
  serverTime?: string;
  onExpire?: () => void;
  label?: string;
}) {
  const { formatted, isExpired, remainingMs } = useCountdown(expiresAt, serverTime);
  const firedRef = useRef(false);

  useEffect(() => {
    firedRef.current = false;
  }, [expiresAt]);

  useEffect(() => {
    if (isExpired && !firedRef.current) {
      firedRef.current = true;
      onExpire?.();
    }
  }, [isExpired, onExpire]);

  const urgent = remainingMs > 0 && remainingMs <= 60_000;

  return (
    <div
      aria-live="polite"
      data-testid="hold-countdown"
      className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold tabular-nums ${
        isExpired
          ? 'border-rose-300 bg-rose-50 text-rose-800'
          : urgent
            ? 'border-amber-300 bg-amber-50 text-amber-900'
            : 'border-blue-200 bg-blue-50 text-blue-900'
      }`}
    >
      <span>{isExpired ? 'Hold expired' : label}</span>
      {!isExpired ? <span>{formatted}</span> : null}
    </div>
  );
}
