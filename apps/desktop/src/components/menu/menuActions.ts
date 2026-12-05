// Безопасные действия меню треда: локальное ядро + мост window.mostiq; write-запросов к MM нет.
import { apiFetch } from '../../api/client';
import { undoMuteAudit } from '../../api/settings';

export const UNDO_WINDOW_MS = 8000;
export const DRAFT_KEY_PREFIX = 'mostiq_draft_';

export type ThreadTriageAction = 'answered' | 'no_reply_needed' | 'done' | 'snooze' | 'reopen' | 'pin' | 'unpin';
export type ThreadMenuAction = ThreadTriageAction | 'mute';
export type MenuMuteScope = 'thread' | 'user_in_channel' | 'user_global' | 'channel';

export interface UndoNotice {
  message: string;
  durationMs: number; // всегда >= UNDO_WINDOW_MS
  onUndo: () => void;
}
export type UndoNoticeFn = (notice: UndoNotice) => void;
export interface MuteTargets { threadId?: string; channelId?: string; userId?: string }

export interface ExternalOpenResult {
  ok: boolean;
  error_code?: string;
}

type MostiqBridge = { openExternalSafe?: (url: string) => Promise<unknown> };
type DesktopBridge = { openExternal?: (url: string) => Promise<unknown> };
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const TRIAGE_ACTIONS = new Set<string>(['answered', 'no_reply_needed', 'done', 'snooze', 'reopen', 'pin', 'unpin']);
const CORE_STATUSES = new Set(['inbox', 'answered', 'no_reply_needed', 'snoozed', 'done', 'archived']);
const ACTION_DONE_LABELS: Readonly<Record<ThreadTriageAction, string>> = {
  answered: 'Отмечено: вы ответили',
  no_reply_needed: 'Отмечено: ответ не требуется',
  done: 'Тред завершён',
  snooze: 'Тред отложен',
  reopen: 'Тред возвращён в «Нужен ответ»',
  pin: 'Тред закреплён локально',
  unpin: 'Тред откреплён локально',
};

/** https без credentials или разрешённый loopback http; иначе пустая строка. */
export function safeMmOrigin(mmUrl: string): string {
  try {
    const url = new URL(String(mmUrl ?? ''));
    if (url.username || url.password) return '';
    if (url.protocol === 'https:') return url.origin;
    if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return url.origin;
    return '';
  } catch {
    return '';
  }
}

/** Каноническая ссылка строго из origin + postId; пермалинки из пропсов сообщения игнорируются. */
export function buildSafePermalink(mmUrl: string, postId: string): string {
  const origin = safeMmOrigin(mmUrl);
  const id = String(postId ?? '').trim();
  if (!origin || !id) return '';
  return `${origin}/_redirect/pl/${encodeURIComponent(id)}`;
}

/** Внешний URL открывается только через единый типизированный мост IPC. */
export async function openSafeExternalDetailed(url: string): Promise<ExternalOpenResult> {
  const target = String(url ?? '');
  if (!safeMmOrigin(target) || typeof window === 'undefined') {
    return { ok: false, error_code: 'UNSAFE_EXTERNAL_URL' };
  }
  try {
    const win = window as unknown as { desktopApi?: DesktopBridge; mostiq?: MostiqBridge };
    const opener = win.desktopApi?.openExternal ?? win.mostiq?.openExternalSafe;
    if (!opener) return { ok: false, error_code: 'BRIDGE_UNAVAILABLE' };
    const res = await opener(target);
    if (res && typeof res === 'object') {
      const typed = res as { ok?: unknown; error_code?: unknown };
      if (typed.ok === true) return { ok: true };
      return { ok: false, error_code: typeof typed.error_code === 'string' ? typed.error_code : 'OPEN_EXTERNAL_FAILED' };
    }
    return res === true ? { ok: true } : { ok: false, error_code: 'OPEN_EXTERNAL_FAILED' };
  } catch {
    return { ok: false, error_code: 'OPEN_EXTERNAL_FAILED' };
  }
}

export async function openSafeExternal(url: string): Promise<boolean> {
  const res = await openSafeExternalDetailed(url);
  return res.ok;
}

/** Clipboard API + fallback textarea; ошибки окружения не пробрасываются. */
export async function copyToClipboardSafe(text: string): Promise<boolean> {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* ниже fallback */ }
  if (typeof document === 'undefined' || !document.body) return false;
  const el = document.createElement('textarea');
  try {
    el.value = value;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    return Boolean(document.execCommand?.('copy'));
  } catch {
    return false;
  } finally {
    el.parentNode?.removeChild(el);
  }
}

function quoteLine(author: string, text: string): string {
  const name = String(author ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const excerpt = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!name) return excerpt ? `> ${excerpt}` : '';
  return excerpt ? `> ${name}: ${excerpt}` : `> ${name}`;
}

/** Дописывает цитату в локальный черновик localStorage['mostiq_draft_' + threadId]. */
export function appendReplyQuoteToDraft(threadId: string, author: string, text: string): string {
  const id = String(threadId ?? '').trim();
  if (!id || typeof window === 'undefined') return '';
  const key = `${DRAFT_KEY_PREFIX}${id}`;
  let prev = '';
  try { prev = window.localStorage?.getItem(key) ?? ''; } catch { prev = ''; }
  const line = quoteLine(author, text);
  if (!line) return '';
  const next = prev.trim() ? `${prev.replace(/\s+$/, '')}\n${line}\n` : `${line}\n`;
  try { window.localStorage?.setItem(key, next); } catch { /* квота/приватный режим */ }
  if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('mostiq:draft-sync', { detail: { threadId: id, value: next } }));
  }
  return next;
}

function emitUndo(message: string, onUndo: () => void, onUndoNotice?: UndoNoticeFn): void {
  onUndoNotice?.({ message, durationMs: UNDO_WINDOW_MS, onUndo });
}

function postTriage(threadId: string, body: Record<string, unknown>): Promise<unknown> {
  return apiFetch(`/threads/${encodeURIComponent(threadId)}/triage`, { method: 'POST', body });
}

function undoStatus(prev?: string | null): string {
  const status = String(prev ?? '').trim();
  return CORE_STATUSES.has(status) ? status : 'inbox';
}

/** Мьют любого скоупа ядра; Undo строго через undoByAuditId. */
export async function applyMuteWithUndo(
  scope: MenuMuteScope,
  targets: MuteTargets,
  onReload?: () => void,
  onUndoNotice?: UndoNoticeFn,
): Promise<boolean> {
  const ids = { threadId: String(targets.threadId ?? ''), channelId: String(targets.channelId ?? ''), userId: String(targets.userId ?? '') };
  const required: Record<MenuMuteScope, Array<keyof MuteTargets>> = {
    thread: ['threadId'], user_in_channel: ['userId', 'channelId'], user_global: ['userId'], channel: ['channelId'],
  };
  if (required[scope].some((key) => !ids[key])) return false;
  try {
    const res = await apiFetch<{ audit_id?: string }>('/mute-rules', {
      method: 'POST',
      body: { scope, ...ids, unmute_override: 0, reason: 'Мьют из меню треда' },
    });
    onReload?.();
    const auditId = String(res?.audit_id ?? '');
    if (auditId) {
      emitUndo('Мьют применён локально', () => {
        void undoMuteAudit(auditId).then(() => onReload?.()).catch(() => {});
      }, onUndoNotice);
    }
    return true;
  } catch {
    return false;
  }
}

/** Локальный triage с Undo >= 8000 мс: pin<->unpin, статус -> prevStatus || 'inbox'. */
export async function applyThreadTriageWithUndo(
  threadId: string,
  action: ThreadMenuAction,
  prevStatus?: string | null,
  prevPinned?: boolean,
  onReload?: () => void,
  onUndoNotice?: UndoNoticeFn,
): Promise<boolean> {
  const id = String(threadId ?? '').trim();
  if (!id) return false;
  if (action === 'mute') return applyMuteWithUndo('thread', { threadId: id }, onReload, onUndoNotice);
  if (!TRIAGE_ACTIONS.has(action)) return false;
  try {
    await postTriage(id, { action });
    onReload?.();
    const inverse = action === 'pin' ? 'unpin' : action === 'unpin' ? 'pin' : null;
    const undoBody: Record<string, unknown> = inverse
      ? { action: inverse }
      : { status: undoStatus(prevStatus), ...(prevPinned !== undefined ? { pinned: prevPinned } : {}) };
    emitUndo(ACTION_DONE_LABELS[action], () => {
      void postTriage(id, undoBody).then(() => onReload?.()).catch(() => {});
    }, onUndoNotice);
    return true;
  } catch {
    return false;
  }
}
