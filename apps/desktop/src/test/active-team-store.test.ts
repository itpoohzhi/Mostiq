// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACTIVE_TEAM_STORAGE_KEY,
  getActiveTeamIdSnapshot,
  reconcileActiveTeams,
  resetActiveTeamStoreForTests,
  setActiveTeamId,
} from '../lib/activeTeam';

describe('activeTeam store (REQ-05/REQ-06)', () => {
  beforeEach(() => {
    const bag = new Map<string, string>();
    const storage = {
      getItem: (k: string) => bag.get(k) ?? null,
      setItem: (k: string, v: string) => { bag.set(k, String(v)); },
      removeItem: (k: string) => { bag.delete(k); },
      clear: () => { bag.clear(); },
    };
    vi.stubGlobal('localStorage', storage);
    Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  });

  it('persists active team in localStorage and reconciles unknown team ids safely', () => {
    resetActiveTeamStoreForTests('');
    reconcileActiveTeams([
      { id: 't1', name: 'genai', display_name: 'GenAI', unread_count: 2 },
      { id: 't2', name: 'sberdev', display_name: 'SBER DEVICES', unread_count: 5 },
    ]);
    setActiveTeamId('t2');
    expect(getActiveTeamIdSnapshot()).toBe('t2');
    expect(window.localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY)).toBe('t2');

    // Unknown id rejected while knownTeams populated
    setActiveTeamId('invalid-id');
    expect(getActiveTeamIdSnapshot()).toBe('t2');

    // Reconciliation drops missing team back to '' («Все пространства»)
    reconcileActiveTeams([{ id: 't1', name: 'genai', display_name: 'GenAI', unread_count: 2 }]);
    expect(getActiveTeamIdSnapshot()).toBe('');
  });
});
