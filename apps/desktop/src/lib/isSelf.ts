export type SelfState = true | false | null;

export function resolveSelf(msg: unknown, meUserId: unknown): SelfState {
  if (!msg || typeof msg !== 'object') return null;
  const record = msg as Record<string, unknown>;
  if (record.is_me === true) return true;
  if (record.user_id === 'me') return true;
  if (!meUserId || typeof meUserId !== 'string' || !meUserId.trim()) return null;
  if (typeof record.user_id === 'string' && record.user_id.trim().length > 0) {
    return record.user_id === meUserId;
  }
  if (record.is_me === false) return false;
  return null;
}
