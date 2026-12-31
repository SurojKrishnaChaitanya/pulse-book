import { useEffect, useRef, useState } from 'react';
import { getAccessToken } from '../api/http';
import { createPulseBookSocket } from '../lib/socket';
import type { SlotSocketEvent } from '../types/api';

export interface UseSlotRoomOptions {
  doctorId: string | undefined;
  dates: readonly string[];
  onSlotTaken: (event: SlotSocketEvent) => void;
  onSlotReleased: (event: SlotSocketEvent) => void;
  onReconnect: () => void;
}

export function useSlotRoom(options: UseSlotRoomOptions): { connected: boolean } {
  const { doctorId, dates, onSlotTaken, onSlotReleased, onReconnect } = options;
  const [connected, setConnected] = useState(false);

  const callbacksRef = useRef({ onSlotTaken, onSlotReleased, onReconnect });
  callbacksRef.current = { onSlotTaken, onSlotReleased, onReconnect };

  const datesKey = [...new Set(dates)].sort().slice(0, 10).join(',');

  useEffect(() => {
    const token = getAccessToken();
    if (!doctorId || !token || datesKey.length === 0) {
      setConnected(false);
      return;
    }

    const joinedDates = datesKey.split(',').filter((d) => d.length > 0);
    const socket = createPulseBookSocket(token);
    let wasConnected = false;

    const joinAll = () => {
      for (const date of joinedDates) {
        socket.emit('slots:join', { doctorId, date });
      }
    };

    socket.on('connect', () => {
      setConnected(true);
      joinAll();
      if (wasConnected) {
        callbacksRef.current.onReconnect();
      }
      wasConnected = true;
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('slot:held', (event: SlotSocketEvent) => {
      callbacksRef.current.onSlotTaken(event);
    });

    socket.on('slot:confirmed', (event: SlotSocketEvent) => {
      callbacksRef.current.onSlotTaken(event);
    });

    socket.on('slot:released', (event: SlotSocketEvent) => {
      callbacksRef.current.onSlotReleased(event);
    });

    return () => {
      for (const date of joinedDates) {
        socket.emit('slots:leave', { doctorId, date });
      }
      socket.disconnect();
    };
  }, [doctorId, datesKey]);

  return { connected };
}
