import { useEffect, useState } from 'react';
import type { MmSendResult } from '../api/realtimeTypes';
import { ExternalLinkIcon } from './icons';
import MmSendControls from './MmSendControls';

export interface DraftComposerProps {
  threadId: string | null;
  mmUrl?: string;
  disabled?: boolean;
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
export function DraftComposer({ threadId, mmUrl = '', disabled = false, onSent }: DraftComposerProps) {
  const [draft, setDraft] = useState<string>(() => readDraft(threadId));
  const [status, setStatus] = useState<string>('');
  const isDisabled = !threadId || disabled;

  useEffect(() => { setDraft(readDraft(threadId)); setStatus(''); }, [threadId]);
  const handleChange = (nextValue: string) => { setDraft(nextValue); writeDraft(threadId, nextValue); };
  const handleClear = () => { setDraft(''); writeDraft(threadId, ''); setStatus(''); };
  const handleSent = (result: MmSendResult) => { handleClear(); onSent?.(result); };

  const handleCopyAndOpen = async () => {
    if (!threadId || disabled) return;
    await copyTextSafe(draft);
    const mmOrigin = parseMmOrigin(mmUrl);
    openThreadInMm(mmOrigin, threadId);
    setStatus(mmOrigin ? STATUS_COPIED_OPEN : STATUS_COPIED_NO_MM);
  };

  return (
    <section className="draft-composer" data-testid="draft-composer" aria-label="Локальный черновик ответа">
      <textarea
        className="draft-composer__input" data-testid="draft-composer-input" aria-label="Локальный черновик ответа"
        placeholder="Подготовьте текст ответа локально…" rows={3} disabled={isDisabled} value={draft}
        onChange={(e) => handleChange(e.target.value)}
      />
      <p className="draft-composer__caption">Черновик сохраняется локально. Отправка в Mattermost выполняется только после подтверждения.</p>
      <div className="draft-composer__actions">
        <MmSendControls key={threadId ?? 'none'} threadId={threadId} text={draft} disabled={isDisabled} onSent={handleSent} />
        <button type="button" className="btn-secondary" data-testid="draft-copy-open-btn" disabled={isDisabled} onClick={() => void handleCopyAndOpen()}>
          <ExternalLinkIcon size={14} />
          <span>Скопировать и открыть в MM</span>
        </button>
        <button type="button" className="btn-secondary" data-testid="draft-clear-btn" disabled={isDisabled || draft.length === 0} onClick={handleClear}>
          Очистить
        </button>
      </div>
      <p className="draft-composer__status" role="status" aria-live="polite" data-testid="draft-status">{status}</p>
    </section>
  );
}

export default DraftComposer;
