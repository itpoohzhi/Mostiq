import { useCallback, useEffect, useRef, useState } from 'react';
import { patchChannelNotifications, patchThreadNotifications } from '../../api/channelFeed';

export interface UseRowNotifyOptions {
  scope: 'channel' | 'thread';
  id: string;
  initialNotify: boolean;
  initialSound: boolean;
  onNotice?: (message: string) => void;
  onReload?: () => void;
}

export function useRowNotify({
  scope,
  id,
  initialNotify,
  initialSound,
  onNotice,
  onReload,
}: UseRowNotifyOptions) {
  const [notifyEnabled, setNotifyEnabled] = useState(initialNotify);
  const [soundEnabled, setSoundEnabled] = useState(initialSound);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const prevInitialRef = useRef({ id, notify: initialNotify, sound: initialSound });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const revRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const prev = prevInitialRef.current;
    if (prev.id !== id) {
      prevInitialRef.current = { id, notify: initialNotify, sound: initialSound };
      setNotifyEnabled(initialNotify);
      setSoundEnabled(initialSound);
      return;
    }
    if (!pendingRef.current) {
      if (prev.notify !== initialNotify) { prev.notify = initialNotify; setNotifyEnabled(initialNotify); }
      if (prev.sound !== initialSound) { prev.sound = initialSound; setSoundEnabled(initialSound); }
    }
  }, [id, initialNotify, initialSound]);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const persist = useCallback((nextNotify: boolean, nextSound: boolean, prevNotify: boolean, prevSound: boolean) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    pendingRef.current = true;
    setPending(true);
    timerRef.current = setTimeout(() => {
      const call = scope === 'channel'
        ? patchChannelNotifications(id, { notify_enabled: nextNotify ? 1 : 0, sound_enabled: nextSound ? 1 : 0 })
        : patchThreadNotifications(id, { notify_enabled: nextNotify ? 1 : 0, sound_enabled: nextSound ? 1 : 0, expected_revision: revRef.current });
      void call.then((res) => {
        const dto = (res && typeof res === 'object' && 'channel' in res
          ? (res as { channel?: Record<string, unknown> }).channel
          : res) as { notify_enabled?: number; sound_enabled?: number; revision?: number } | undefined;
        if (typeof dto?.revision === 'number') revRef.current = dto.revision;
        const confirmedN = typeof dto?.notify_enabled === 'number' ? dto.notify_enabled !== 0 : nextNotify;
        const confirmedS = typeof dto?.sound_enabled === 'number' ? dto.sound_enabled === 1 : nextSound;
        setNotifyEnabled(confirmedN);
        setSoundEnabled(confirmedS);
        prevInitialRef.current = { id, notify: confirmedN, sound: confirmedS };
        onReload?.();
      }).catch(() => {
        setNotifyEnabled(prevNotify);
        setSoundEnabled(prevSound);
        onNotice?.('Не удалось сохранить уведомления');
      }).finally(() => {
        pendingRef.current = false;
        setPending(false);
      });
    }, 50);
  }, [scope, id, onNotice, onReload]);

  const toggleNotify = useCallback(() => {
    const prevN = notifyEnabled;
    const prevS = soundEnabled;
    const nextN = !prevN;
    setNotifyEnabled(nextN);
    persist(nextN, prevS, prevN, prevS);
  }, [notifyEnabled, soundEnabled, persist]);

  const toggleSound = useCallback(() => {
    const prevN = notifyEnabled;
    const prevS = soundEnabled;
    const nextS = !prevS;
    setSoundEnabled(nextS);
    persist(prevN, nextS, prevN, prevS);
  }, [notifyEnabled, soundEnabled, persist]);

  return { notifyEnabled, soundEnabled, pending, toggleNotify, toggleSound };
}
