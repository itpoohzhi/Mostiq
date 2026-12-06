import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeEvents } from '../api/client';
import { fetchLlmStatus } from '../api/mmRealtime';
import { fetchLlmSettings } from '../api/settings';
import type { CoreEvent, LlmSettings, LlmStatus } from '../api/types';

const DEFAULT_UNAVAILABLE_REASON = 'LLM недоступен';

export interface LlmAvailabilityState {
  llmAvailable: boolean;
  llmStatusReason: string | null;
  llmCheckedAt: number | null;
}

export interface UseLlmAvailabilityOptions {
  coreReady?: boolean;
  initialAvailable?: boolean;
  initialReason?: string | null;
}

export interface UseLlmAvailabilityResult extends LlmAvailabilityState {
  loading: boolean;
  refresh: (probe?: boolean) => Promise<void>;
}

type AvailabilityPayload = LlmSettings | LlmStatus | (CoreEvent & { reason?: string | null });

function normalizeReason(available: boolean, reason: unknown): string | null {
  if (available) return null;
  return typeof reason === 'string' && reason.trim() ? reason.trim() : DEFAULT_UNAVAILABLE_REASON;
}

function extractAvailabilityPatch(raw: unknown): Partial<LlmAvailabilityState> | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.llm_available !== 'boolean') return null;
  const llmAvailable = rec.llm_available;
  const llmStatusReason = normalizeReason(llmAvailable, rec.llm_status_reason ?? rec.reason);
  const llmCheckedAt = typeof rec.llm_checked_at === 'number' && Number.isFinite(rec.llm_checked_at)
    ? rec.llm_checked_at
    : null;
  return { llmAvailable, llmStatusReason, llmCheckedAt };
}

function mergeAvailability(
  prev: LlmAvailabilityState,
  patch: Partial<LlmAvailabilityState>,
): LlmAvailabilityState {
  return {
    llmAvailable: patch.llmAvailable ?? prev.llmAvailable,
    llmStatusReason: patch.llmStatusReason !== undefined ? patch.llmStatusReason : prev.llmStatusReason,
    llmCheckedAt: patch.llmCheckedAt !== undefined ? patch.llmCheckedAt : prev.llmCheckedAt,
  };
}

function resolveOptions(options?: boolean | UseLlmAvailabilityOptions): UseLlmAvailabilityOptions {
  if (typeof options === 'boolean') return { coreReady: options };
  return options ?? {};
}

/** SSOT-хук доступности LLM (GET /settings/llm + SSE llm.status) для всех зависимых контролов UI. */
export function useLlmAvailability(
  options?: boolean | UseLlmAvailabilityOptions,
): UseLlmAvailabilityResult {
  const opts = resolveOptions(options);
  const coreReady = opts.coreReady ?? true;
  const [state, setState] = useState<LlmAvailabilityState>(() => ({
    llmAvailable: opts.initialAvailable ?? true,
    llmStatusReason: opts.initialReason ?? null,
    llmCheckedAt: null,
  }));
  const [loading, setLoading] = useState(false);
  const mountedRef = useRef(true);
  /** Было ли хоть одно подтверждённое состояние (ответ ядра или SSE): до него сбой опроса = «LLM недоступен». */
  const knownRef = useRef(opts.initialAvailable !== undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyPayload = useCallback((raw: AvailabilityPayload | null | undefined) => {
    if (!mountedRef.current) return;
    const patch = extractAvailabilityPatch(raw);
    if (patch) { knownRef.current = true; setState((prev) => mergeAvailability(prev, patch)); }
  }, []);

  const refresh = useCallback(async (probe = false) => {
    if (mountedRef.current) setLoading(true);
    try {
      const res = probe ? await fetchLlmStatus({ refresh: true }) : await fetchLlmSettings();
      applyPayload(res);
    } catch {
      // Временный сбой опроса сохраняет последнее известное состояние; если состояния ещё не было вовсе
      // (ядро недоступно при старте) — честно «LLM недоступен» (LLM_UNREACHABLE), а не вечный оптимизм.
      if (mountedRef.current && !knownRef.current) {
        setState((prev) => mergeAvailability(prev, { llmAvailable: false, llmStatusReason: 'LLM_UNREACHABLE' }));
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [applyPayload]);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (coreReady) void refresh(false);
  }, [coreReady, refresh]);

  useEffect(() => {
    const handleEvent = (ev: CoreEvent | null | undefined) => {
      if (!ev) return;
      if (ev.type === 'llm.status') {
        applyPayload(ev);
        return;
      }
      if (ev.type === 'core.ready') {
        void refreshRef.current(false);
      }
    };
    const offBridge = subscribeEvents((ev) => handleEvent(ev));
    const offMostiq = typeof window !== 'undefined'
      ? window.mostiq?.onCoreEvent?.((ev) => handleEvent(ev))
      : undefined;
    return () => {
      offBridge();
      offMostiq?.();
    };
  }, [applyPayload]);

  return { ...state, loading, refresh };
}
