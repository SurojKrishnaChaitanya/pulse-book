import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CountdownTimer } from '../components/CountdownTimer';

describe('CountdownTimer', () => {
  it('renders formatted remaining time adjusted by serverTime offset', () => {
    // Client thinks it is now, server says it is 60s ahead -> 180s expiry has 120s left.
    const nowMs = Date.now();
    const serverTime = new Date(nowMs + 60_000).toISOString();
    const expiresAt = new Date(nowMs + 180_000).toISOString();

    render(<CountdownTimer expiresAt={expiresAt} serverTime={serverTime} />);
    const el = screen.getByTestId('hold-countdown');
    expect(el).toHaveTextContent('Hold expires in');
    expect(el).toHaveTextContent(/01:59|02:00/);
  });

  it('shows expired state and fires onExpire once when past deadline', () => {
    const onExpire = vi.fn();
    const expiresAt = new Date(Date.now() - 1000).toISOString();

    render(<CountdownTimer expiresAt={expiresAt} onExpire={onExpire} />);
    expect(screen.getByTestId('hold-countdown')).toHaveTextContent('Hold expired');
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});
