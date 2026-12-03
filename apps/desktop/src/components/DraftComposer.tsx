import { useEffect, useState } from 'react';
import type { MmSendResult } from '../api/realtimeTypes';
import { ComposerShell, type ComposerReplyTarget } from './ComposerShell';

export interface DraftComposerProps {
  threadId: string | null;
  mmUrl?: string;
  disabled?: boolean;
  sendDisabled?: boolean;
  replyTarget?: ComposerReplyTarget | null;
  onClearReplyTarget?: () => void;
  onSent?: (result: MmSendResult) => void;
}

const DRAFT_KEY_PREFIX = 'mostiq_draft_';
const STATUS_COPIED_OPEN = 'Черновик скопирован. Вставьте его в поле ответа Mattermost.';
const STATUS_COPIED_NO_MM = 'Черновик скопирован. Подключите сервер MM для быстрого перехода.';

function readDraft(threadId: string | null): string {
  if (!threadId || typeof window === 'undefined') return '';
  try {
    return window.localStorage?.getItem(`${DRAFT_KEY_PREFIX}${threadId}`) ?? '';
  } catch {
    return '';
  }
}

function writeDraft(threadId: string | null, value: string): void {
  if (!threadId || typeof window === 'undefined') return;
  try {
    const key = `${DRAFT_KEY_PREFIX}${threadId}`;
    if (value) window.localStorage?.setItem(key, value);
    else window.localStorage?.removeItem(key);
  } catch {
    // Ignore storage quota or privacy mode errors.
  }
}

function parseMmOrigin(mmUrl?: string): string {
  try {
    if (!mmUrl) return '';
    const parsed = new URL(mmUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.origin : '';
  } catch {
    return '';
  }
}

async function copyTextSafe(text: string): Promise<void> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Fallback below when Clipboard API is unavailable or denied.
  }
  if (typeof document === 'undefined' || !document.body) return;
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    document.execCommand?.('copy');
    document.body.removeChild(el);
  } catch {
    // Ignore clipboard fallback errors in restricted environments.
  }
}

function openThreadInMm(mmOrigin: string, threadId: string): void {
  if (!mmOrigin || typeof window === 'undefined') return;
  const targetUrl = `${mmOrigin}/_redirect/pl/${encodeURIComponent(threadId)}`;
  const openSafe = window.mostiq?.openExternalSafe;
  if (openSafe) void Promise.resolve(openSafe(targetUrl)).catch(() => {});
}

/** Локальный черновик ответа с копированием в MM и подтверждённой отправкой через Electron Main IPC. */
export function DraftComposer({
  threadId, mmUrl = '', disabled = false, sendDisabled = false, replyTarget = null, onClearReplyTarget, onSent,
}: DraftComposerProps) {
  const [draft, setDraft] = useState<string>(() => readDraft(threadId));
  const [status, setStatus] = useState<string>('');
  const isDisabled = !threadId || disabled;

  useEffect(() => { setDraft(readDraft(threadId)); setStatus(''); }, [threadId]);
  const handleChange = (nextValue: string) => { setDraft(nextValue); writeDraft(threadId, nextValue); };
  const handleClear = () => { setDraft(''); writeDraft(threadId, ''); setStatus(''); onClearReplyTarget?.(); };
  const handleSent = (result: MmSendResult) => { handleClear(); onSent?.(result); };

  const handleCopyAndOpen = async () => {
    if (isDisabled) return;
    await copyTextSafe(draft);
    const mmOrigin = parseMmOrigin(mmUrl);
    openThreadInMm(mmOrigin, threadId);
    setStatus(mmOrigin ? STATUS_COPIED_OPEN : STATUS_COPIED_NO_MM);
  };

  return (
    <ComposerShell
      threadId={threadId}
      value={draft}
      disabled={isDisabled}
      sendDisabled={sendDisabled}
      replyTarget={replyTarget}
      onClearReplyTarget={onClearReplyTarget}
      onChange={handleChange}
      onCopyAndOpen={() => void handleCopyAndOpen()}
      onClearDraft={handleClear}
      onSent={handleSent}
      extraStatus={status}
    />
  );
}

export default DraftComposer;
