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
  passport_title?: string | null;
  title?: string | null;
  preview?: string | null;
  is_dm?: boolean | null;
}

export function isRawTechnicalId(s?: string | null): boolean {
  const value = typeof s === 'string' ? s.trim() : '';
  if (!value) return false;
  return RAW_DM_RE.test(value) || RAW_MM_ID_RE.test(value) || RAW_PAIR_ID_RE.test(value);
}

function cleanDisplayText(value?: string | null): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed && !isRawTechnicalId(trimmed) ? trimmed : '';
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

export function displayAuthorLabel(
  author?: string | null,
  displayName?: string | null,
): string {
  return cleanDisplayText(displayName) || cleanDisplayText(author) || 'Участник';
}

export function displayThreadTitle(input: ThreadTitleInput): string {
  const fallback = input?.is_dm ? 'Личный диалог' : 'Тред без заголовка';
  const source = cleanDisplayText(input?.passport_title)
    || cleanDisplayText(input?.title)
    || cleanDisplayText(input?.preview);
  return source ? formatThreadSubject(source, { maxLen: 64, fallback }) : fallback;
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
