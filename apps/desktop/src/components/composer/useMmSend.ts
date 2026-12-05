import { useCallback, useEffect, useRef, useState } from 'react';
import type { MmSendResult } from '../../api/realtimeTypes';

export interface UseMmSendOptions {
  threadId?: string | null;
  channelId?: string | null;
  rootId?: string | null;
  replyToPostId?: string | null;
  text: string;
  disabled?: boolean;
  sendDisabled?: boolean;
  onSent?: (result: MmSendResult) => void;
}

const ERR_NO_BRIDGE = 'Electron IPC mm:confirm-send недоступен (только предпросмотр)';
const CANCEL_STATUS = 'Отправка в Mattermost отменена';

export function useMmSend({
  threadId,
  channelId,
  rootId,
  replyToPostId,
  text,
  disabled = false,
  sendDisabled = false,
  onSent,
}: UseMmSendOptions) {
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendNotice, setSendNotice] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const targetReady = Boolean(threadId || channelId);
  const canSend = !disabled && !sendDisabled && !sending && targetReady && text.trim().length > 0;

  const sendNow = useCallback(async (): Promise<MmSendResult | null> => {
    const body = text.trim();
    if (!body || !targetReady || disabled || inFlightRef.current) return null;
    const confirmFn = typeof window !== 'undefined' ? window.mostiq?.mmConfirmSend : undefined;
    if (typeof confirmFn !== 'function') {
      setSendError(ERR_NO_BRIDGE);
      setSendNotice(null);
      return null;
    }
    if (sendDisabled) {
      setSendError('Подключите сессию Mattermost для отправки');
      setSendNotice(null);
      return null;
    }

    inFlightRef.current = true;
    setSending(true);
    setSendError(null);
    setSendNotice(null);
    try {
      const payload = {
        ...(threadId ? { thread_id: threadId } : {}),
        ...(channelId ? { channel_id: channelId } : {}),
        ...(rootId ? { root_id: rootId } : {}),
        ...(replyToPostId ? { reply_to_post_id: replyToPostId } : {}),
        text: body,
      };
      const res = await confirmFn(payload);
      if (!mountedRef.current) return res;
      if (res?.cancelled) {
        setSendNotice(CANCEL_STATUS);
        return res;
      }
      if (!res?.ok) {
        setSendError(res?.error || res?.message || res?.error_code || 'Ошибка отправки в Mattermost');
        return res;
      }
      setSendNotice('Отправлено в Mattermost');
      onSent?.(res);
      return res;
    } catch (err) {
      if (mountedRef.current) setSendError(err instanceof Error ? err.message : String(err));
      return null;
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setSending(false);
    }
  }, [threadId, channelId, rootId, replyToPostId, text, disabled, sendDisabled, targetReady, onSent]);

  return { sending, canSend, sendError, sendNotice, sendNow, clearSendFeedback: () => { setSendError(null); setSendNotice(null); } };
}
