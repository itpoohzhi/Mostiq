import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { getBridge, type RightPanelTab, type WorkspaceSettings, type WorkspaceSettingsResult } from '../api';
import { fetchWorkspaceSettings, patchWorkspaceSettings } from '../api/settings';
import {
  LEFT_WIDTH_DEFAULT, LEFT_WIDTH_MAX, LEFT_WIDTH_MIN,
  RIGHT_WIDTH_DEFAULT, RIGHT_WIDTH_MAX, RIGHT_WIDTH_MIN,
  clampNumber, clampWorkspaceWidths,
} from '../lib/workspaceLayout';

const STORAGE_KEY = 'mostiq_workspace_layout_v1';

const DEFAULTS: WorkspaceSettings = {
  left_width: LEFT_WIDTH_DEFAULT,
  right_width: RIGHT_WIDTH_DEFAULT,
  right_panel_open: true,
  active_right_tab: 'passport',
};

function readLocalLayout(): WorkspaceSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const p = JSON.parse(raw) as Partial<WorkspaceSettings>;
    return {
      left_width: clampNumber(Number(p.left_width), LEFT_WIDTH_MIN, LEFT_WIDTH_MAX, DEFAULTS.left_width),
      right_width: clampNumber(Number(p.right_width), RIGHT_WIDTH_MIN, RIGHT_WIDTH_MAX, DEFAULTS.right_width),
      right_panel_open: p.right_panel_open === undefined ? true : Boolean(p.right_panel_open),
      active_right_tab: p.active_right_tab === 'settings' ? 'settings' : 'passport',
    };
  } catch { return DEFAULTS; }
}

function writeLocalLayout(s: WorkspaceSettings) {
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

function readViewportWidth(el: HTMLElement | null): number {
  if (el && el.clientWidth > 0) return el.clientWidth;
  return typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
}

function normalizeTab(tab: unknown, fallback: RightPanelTab): RightPanelTab {
  return tab === 'settings' || tab === 'passport' ? tab : fallback;
}

// A server result is only authoritative when its rev is not behind the local one
// (stale in-flight fetches must never overwrite newer optimistic state).
function acceptResult(res: WorkspaceSettingsResult, revRef: { current: number }): boolean {
  if (res.rev < revRef.current) return false;
  revRef.current = res.rev;
  return true;
}

export function useWorkspaceLayout(containerRef: RefObject<HTMLElement | null>, coreReady = true) {
  const [settings, setSettings] = useState<WorkspaceSettings>(() => readLocalLayout());
  const [viewportWidth, setViewportWidth] = useState<number>(() => (typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280));
  const [draggingSide, setDraggingSide] = useState<'left' | 'right' | null>(null);
  const [degraded, setDegraded] = useState(false);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const revRef = useRef(0);
  const degradedRef = useRef(false);
  const draggingRef = useRef<'left' | 'right' | null>(null);

  const applyVars = useCallback((left: number, right: number, vw: number, open: boolean) => {
    const el = containerRef.current;
    if (!el) return;
    const clamped = clampWorkspaceWidths(vw, left, right, { rightPanelOpen: open });
    el.style.setProperty('--left-pane-w', `${clamped.left}px`);
    el.style.setProperty('--right-pane-w', `${clamped.right}px`);
    return clamped;
  }, [containerRef]);

  useEffect(() => {
    if (!coreReady) return;
    let alive = true;
    void fetchWorkspaceSettings().then((res) => {
      if (!alive || !acceptResult(res, revRef)) return;
      degradedRef.current = res.degraded_legacy_core;
      setDegraded(res.degraded_legacy_core);
      const local = settingsRef.current;
      const src = res.degraded_legacy_core ? readLocalLayout() : res.settings;
      const next: WorkspaceSettings = { ...src, active_right_tab: normalizeTab(src.active_right_tab, local.active_right_tab) };
      setSettings(next);
      applyVars(next.left_width, next.right_width, readViewportWidth(containerRef.current), next.right_panel_open);
    }).catch(() => {});
    return () => { alive = false; };
  }, [coreReady, applyVars, containerRef]);

  useEffect(() => {
    const off = getBridge().onEvent((ev) => {
      if (ev?.type !== 'ui.workspace.updated' || draggingRef.current || !ev.settings || typeof ev.settings !== 'object') return;
      if (typeof ev.rev === 'number' && ev.rev <= revRef.current) return;
      if (typeof ev.rev === 'number') revRef.current = ev.rev;
      const incoming = ev.settings as Partial<WorkspaceSettings>;
      setSettings((prev) => ({ ...prev, ...incoming, active_right_tab: incoming.active_right_tab === 'settings' ? 'settings' : (incoming.active_right_tab === 'passport' ? 'passport' : prev.active_right_tab) }));
    });
    const onStorage = (e: StorageEvent) => {
      if (degradedRef.current && e.key === STORAGE_KEY) setSettings(readLocalLayout());
    };
    window.addEventListener('storage', onStorage);
    return () => { off(); window.removeEventListener('storage', onStorage); };
  }, []);

  useEffect(() => {
    let rafId = 0;
    const updateVw = () => setViewportWidth(readViewportWidth(containerRef.current));
    const scheduleVw = () => {
      if (typeof requestAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(updateVw);
      } else updateVw();
    };
    updateVw();
    const el = containerRef.current;
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleVw) : null;
    if (el) ro?.observe(el);
    window.addEventListener('resize', scheduleVw);
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', scheduleVw);
    };
  }, [containerRef]);

  const layout = useMemo(
    () => clampWorkspaceWidths(viewportWidth, settings.left_width, settings.right_width, { rightPanelOpen: settings.right_panel_open }),
    [viewportWidth, settings.left_width, settings.right_width, settings.right_panel_open],
  );

  useEffect(() => {
    if (!draggingRef.current) applyVars(layout.left, layout.right, viewportWidth, settings.right_panel_open);
  }, [layout.left, layout.right, viewportWidth, settings.right_panel_open, applyVars]);

  const sendPatch = useCallback((patch: Partial<WorkspaceSettings>) => patchWorkspaceSettings({
    ...patch, expected_rev: revRef.current, viewport_width: readViewportWidth(containerRef.current),
  }), [containerRef]);

  const applyServerSettings = useCallback((res: WorkspaceSettingsResult) => {
    if (!acceptResult(res, revRef)) return;
    setSettings((prev) => ({ ...prev, ...res.settings, active_right_tab: normalizeTab(res.settings.active_right_tab, prev.active_right_tab) }));
  }, []);

  const retryAfterConflict = useCallback(async (patch: Partial<WorkspaceSettings>): Promise<boolean> => {
    try {
      const fresh = await fetchWorkspaceSettings();
      acceptResult(fresh, revRef);
      applyServerSettings(await sendPatch(patch));
      return true;
    } catch { return false; }
  }, [applyServerSettings, sendPatch]);

  // Optimistic UI: never revert user choices on 409/error; keep local state and
  // persist it locally so the next successful patch carries the intent forward.
  const commitPatch = useCallback(async (patch: Partial<WorkspaceSettings>) => {
    const merged = { ...settingsRef.current, ...patch };
    setSettings(merged);
    if (degradedRef.current) { writeLocalLayout(merged); return; }
    try {
      applyServerSettings(await sendPatch(patch));
    } catch (err) {
      if (String(err).includes('409') && await retryAfterConflict(patch)) return;
      writeLocalLayout(settingsRef.current);
    }
  }, [applyServerSettings, retryAfterConflict, sendPatch]);

  const startDrag = useCallback((side: 'left' | 'right', e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    const target = e.currentTarget;
    try { target.setPointerCapture?.(e.pointerId); } catch { /* jsdom */ }
    const startX = e.clientX;
    const prevSnapshot = settingsRef.current;
    const startWidth = side === 'left' ? prevSnapshot.left_width : prevSnapshot.right_width;
    const vw = readViewportWidth(containerRef.current);
    draggingRef.current = side;
    setDraggingSide(side);

    let pendingWidth = startWidth;
    let rafId: number | null = null;
    const paint = (nextW: number) => {
      const clamped = clampWorkspaceWidths(vw, side === 'left' ? nextW : prevSnapshot.left_width, side === 'right' ? nextW : prevSnapshot.right_width, { rightPanelOpen: prevSnapshot.right_panel_open });
      pendingWidth = side === 'left' ? clamped.left : clamped.right;
      applyVars(clamped.left, clamped.right, vw, prevSnapshot.right_panel_open);
    };

    const onMove = (ev: PointerEvent) => {
      const delta = ev.clientX - startX;
      const rawNext = side === 'left' ? startWidth + delta : startWidth - delta;
      pendingWidth = clampNumber(rawNext, side === 'left' ? LEFT_WIDTH_MIN : RIGHT_WIDTH_MIN, side === 'left' ? LEFT_WIDTH_MAX : RIGHT_WIDTH_MAX, startWidth);
      if (rafId === null) {
        rafId = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => { rafId = null; paint(pendingWidth); }) : (paint(pendingWidth), null);
      }
    };

    const finish = () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
      paint(pendingWidth);
      draggingRef.current = null;
      setDraggingSide(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      target.removeEventListener('lostpointercapture', finish);
      try { if (target.hasPointerCapture?.(e.pointerId)) target.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      if (pendingWidth !== startWidth) {
        void commitPatch(side === 'left' ? { left_width: pendingWidth } : { right_width: pendingWidth });
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    target.addEventListener('lostpointercapture', finish);
  }, [applyVars, commitPatch, containerRef]);

  const stepResize = useCallback((side: 'left' | 'right', delta: number) => {
    const prev = settingsRef.current;
    const min = side === 'left' ? LEFT_WIDTH_MIN : RIGHT_WIDTH_MIN;
    const max = side === 'left' ? LEFT_WIDTH_MAX : RIGHT_WIDTH_MAX;
    const cur = side === 'left' ? prev.left_width : prev.right_width;
    const next = clampNumber(cur + delta, min, max, cur);
    if (next !== cur) void commitPatch(side === 'left' ? { left_width: next } : { right_width: next });
  }, [commitPatch]);

  const resetWidth = useCallback((side: 'left' | 'right') => {
    const def = side === 'left' ? LEFT_WIDTH_DEFAULT : RIGHT_WIDTH_DEFAULT;
    void commitPatch(side === 'left' ? { left_width: def } : { right_width: def });
  }, [commitPatch]);

  const setRightPanelOpen = useCallback((open: boolean) => {
    void commitPatch({ right_panel_open: open });
  }, [commitPatch]);

  const setActiveRightTab = useCallback((tab: RightPanelTab) => {
    void commitPatch({ active_right_tab: tab, right_panel_open: true });
  }, [commitPatch]);

  return {
    leftWidth: layout.left,
    rightWidth: layout.right,
    layout,
    rightPanelOpen: settings.right_panel_open,
    activeRightTab: settings.active_right_tab,
    setRightPanelOpen,
    setActiveRightTab,
    draggingSide,
    startDrag,
    stepResize,
    resetWidth,
    degraded,
  };
}
