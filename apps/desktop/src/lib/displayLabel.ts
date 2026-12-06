// Единая санитизация отображаемых имён каналов, авторов и тредов (spec §1.4).
import { formatThreadSubject } from '../components/threadSubject';

export const RAW_DM_RE = /^\S+__\S+$/;
export const RAW_MM_ID_RE = /^[a-z0-9]{26}$/;
const RAW_PAIR_ID_RE = /^[a-z0-9]{20,}__?[a-z0-9]{20,}$/i;

export interface ChannelLabelInput {
  channel_name?: string | null;
  resolved_display_name?: string | null;
  peer_name?: string | null;
  is_dm?: boolean | null;
  kind?: string | null;
}

export interface ThreadTitleInput {
  peer_name?: string | null; title_locked?: boolean | number; first_preview?: string | null;
  passport_title?: string | null;
  title?: string | null;
  preview?: string | null;
  is_dm?: boolean | null;
  /** Необязательный лимит длины (по умолчанию 64; шапка треда передаёт 160). */
  maxLen?: number | null;
}

export function isRawTechnicalId(s?: string | null): boolean {
  const value = typeof s === 'string' ? s.trim() : '';
  if (!value) return false;
  return RAW_DM_RE.test(value) || RAW_MM_ID_RE.test(value) || RAW_PAIR_ID_RE.test(value);
}

function cleanDisplayText(value?: string | null): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed && !isRawTechnicalId(trimmed) && !/^(Личная переписка|Личные сообщения)$/i.test(trimmed) ? trimmed : '';
}

export function displayChannelLabel(
  input: ChannelLabelInput | string | null | undefined,
): string {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (RAW_DM_RE.test(trimmed)) return 'Личные сообщения';
    return cleanDisplayText(trimmed) || 'Канал';
  }
  if (!input) return 'Канал';
  const kind = typeof input.kind === 'string' ? input.kind.trim().toLowerCase() : '';
  const isDm =
    Boolean(input.is_dm) ||
    kind === 'dm' ||
    kind === 'd' ||
    kind === 'direct' ||
    (typeof input.channel_name === 'string' && RAW_DM_RE.test(input.channel_name.trim())) ||
    (typeof input.resolved_display_name === 'string' && RAW_DM_RE.test(input.resolved_display_name.trim()));
  return (
    cleanDisplayText(input.resolved_display_name) ||
    cleanDisplayText(input.peer_name) ||
    cleanDisplayText(input.channel_name) ||
    (isDm ? 'Личные сообщения' : 'Канал')
  );
}

const LEGACY_PLACEHOLDER_RE = /^участник$/i;

export type AuthorState = 'full' | 'username' | 'pending' | 'unresolved';

export interface AuthorDisplayInput {
  display_name?: string | null;
  nickname?: string | null;
  username?: string | null;
  author?: string | null;
  user_id?: string | null;
  hydrate_state?: 'pending' | 'done' | 'failed' | null;
}

/** Единая цепочка разрешения имени автора (ux-contracts §4.1). Литерал-заглушка и сырые ID запрещены. */
export function resolveAuthorDisplay(input: AuthorDisplayInput): { label: string; state: AuthorState } {
  const clean = (v?: string | null) => {
    const t = cleanDisplayText(v);
    return t && !LEGACY_PLACEHOLDER_RE.test(t) ? t : '';
  };
  const full = clean(input.display_name) || clean(input.nickname) || clean(input.author);
  if (full) return { label: full, state: 'full' };
  const username = (input.username ?? '').trim().replace(/^@/, '');
  if (username) return { label: `@${username}`, state: 'username' };
  if (input.hydrate_state === 'pending') return { label: '', state: 'pending' };
  return { label: 'Неизвестный пользователь', state: 'unresolved' };
}

/** Обёртка: человекочитаемое имя или '' (без заглушек и сырых ID). */
export function displayAuthorLabel(
  author?: string | null,
  displayName?: string | null,
): string {
  const { label, state } = resolveAuthorDisplay({ display_name: displayName, author });
  return state === 'full' ? label : '';
}

/** Лимит заголовка: компактные строки списков — 64, шапка треда — 160 (UX-v20). */
export const THREAD_TITLE_MAX_COMPACT = 64;
export const THREAD_TITLE_MAX_HEADER = 160;

export function displayThreadTitle(input: ThreadTitleInput, opts: number | { maxLen?: number } = {}): string {
  const requested = typeof opts === 'number' ? opts : (opts.maxLen ?? input.maxLen);
  const maxLen = Number.isFinite(requested) && Number(requested) > 0 ? Number(requested) : THREAD_TITLE_MAX_COMPACT;
  if (input.is_dm && !input.title_locked && !cleanDisplayText(input.passport_title)) {
    const peer = displayPeerName(input.peer_name);
    return peer ? `Личная переписка с ${peer}` : 'Личная переписка';
  }
  const fallback = input?.is_dm ? 'Личная переписка' : 'Тред без заголовка';
  const source = cleanDisplayText(input?.passport_title)
    || cleanDisplayText(input?.title)
    || cleanDisplayText(input?.first_preview || input?.preview);
  return !source && input.is_dm && displayPeerName(input.peer_name) ? `Личная переписка с ${displayPeerName(input.peer_name)}` : source ? formatThreadSubject(source, { maxLen, fallback }) : fallback;
}

/** Не выдаём служебную подпись диалога за имя собеседника. */
export function displayPeerName(value?: string | null): string {
  const label = displayAuthorLabel(value);
  return /^(Личные сообщения|Личная переписка|Личный диалог|ЛС)$/i.test(label) ? '' : label;
}

/** Явная метка размещения сообщения: # канал / Группа / ЛС · собеседник. */
export function formatPlaceBadge(input: ChannelLabelInput | string | null | undefined): string {
  const label = displayChannelLabel(input);
  if (typeof input === 'string' || !input) return `# ${label}`;
  const kind = typeof input.kind === 'string' ? input.kind.trim().toLowerCase() : '';
  const isDm =
    Boolean(input.is_dm) ||
    kind === 'dm' ||
    kind === 'd' ||
    kind === 'direct' ||
    (typeof input.channel_name === 'string' && RAW_DM_RE.test(input.channel_name.trim()));
  if (isDm) return label === 'Личные сообщения' ? label : `ЛС · ${label}`;
  if (kind === 'g' || kind === 'group') return `Группа · ${label}`;
  return `# ${label.replace(/^#\s*/, '')}`;
}
