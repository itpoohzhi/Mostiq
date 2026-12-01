import { useEffect, useState } from 'react';
import { DRAFT_KEY_PREFIX } from '../components/menu/menuActions';

export const DRAFT_CHANGED_EVENT = 'mostiq:draft-changed';

export function readDraftIdsFromStorage(): Set<string> {
  const ids = new Set<string>();
  if (typeof window === 'undefined' || !window.localStorage) return ids;
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(DRAFT_KEY_PREFIX)) continue;
      const value = window.localStorage.getItem(key);
      if (value && value.trim().length > 0) ids.add(key.slice(DRAFT_KEY_PREFIX.length));
    }
  } catch { /* ignore */ }
  return ids;
}

export function emitDraftChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(DRAFT_CHANGED_EVENT));
}

export function useDraftIndex(): Set<string> {
  const [draftIds, setDraftIds] = useState<Set<string>>(() => readDraftIdsFromStorage());
  useEffect(() => {
    const sync = () => setDraftIds(readDraftIdsFromStorage());
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key.startsWith(DRAFT_KEY_PREFIX)) sync();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(DRAFT_CHANGED_EVENT, sync);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(DRAFT_CHANGED_EVENT, sync);
    };
  }, []);
  return draftIds;
}
