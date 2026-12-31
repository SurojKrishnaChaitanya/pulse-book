import { useMemo } from 'react';
import { getBrowserTimezone } from '../lib/time';

export function useViewerTimezone(): string {
  return useMemo(() => getBrowserTimezone(), []);
}
