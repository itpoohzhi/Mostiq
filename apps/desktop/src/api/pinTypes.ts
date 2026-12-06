export type PinEntityType = 'channel' | 'thread';
export interface PinnedFields { ui_pinned?: boolean; ui_pinned_at?: number | null }
export function isUiPinned(item: unknown): boolean {
  const row = (item ?? {}) as PinnedFields & { isPinned?: boolean };
  return row.ui_pinned === true || row.isPinned === true;
}
export function getUiPinnedAt(item: unknown): number | null {
  const row = (item ?? {}) as PinnedFields & { pinnedAt?: number; pinned_at?: number };
  const at = row.ui_pinned_at ?? row.pinnedAt ?? row.pinned_at;
  return typeof at === 'number' && Number.isFinite(at) ? at : null;
}
export function normalizePinnedFields(item: unknown): PinnedFields {
  return { ui_pinned: isUiPinned(item), ui_pinned_at: getUiPinnedAt(item) };
}
