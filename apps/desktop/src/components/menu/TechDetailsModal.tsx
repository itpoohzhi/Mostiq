import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '../../api/client';
import { CopyIcon } from '../icons';
import { ensureMenuLayer } from './popoverManager';

export interface TechDetailsTarget {
  kind: 'thread' | 'channel';
  id: string;
  title?: string;
}

export interface TechDetailsModalProps {
  target: TechDetailsTarget | null;
  onClose: () => void;
  onNotice?: (msg: string) => void;
}

interface DiagnosticsPayload {
  kind?: 'thread' | 'channel';
  thread_id?: string;
  channel_id?: string;
  post_count?: number;
  needs_reply?: boolean;
  needs_reply_code?: string;
  answered_at?: number;
  index_phase?: string;
  index_lag_note?: string;
  triage_status?: string;
}

function getPortalRoot(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  try {
    return ensureMenuLayer(document);
  } catch {
    return document.body;
  }
}

function formatTimestamp(value?: number): string {
  const ts = Number(value ?? 0);
  if (!Number.isFinite(ts) || ts <= 0) return '—';
  return new Date(ts).toISOString();
}

export function TechDetailsModal({ target, onClose, onNotice }: TechDetailsModalProps) {
  const [data, setData] = useState<DiagnosticsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!target) {
      setData(null);
      setError(null);
      setLoading(false);
      setCopied(false);
      return;
    }
    let cancelled = false;
    const encId = encodeURIComponent(target.id);
    const path = target.kind === 'thread' ? `/threads/${encId}/diagnostics` : `/channels/${encId}/diagnostics`;
    setLoading(true);
    setError(null);
    setCopied(false);
    apiFetch<DiagnosticsPayload>(path)
      .then((res) => { if (!cancelled) { setData(res); setLoading(false); } })
      .catch((err) => { if (!cancelled) { setError(err instanceof Error ? err.message : String(err)); setLoading(false); } });
    return () => { cancelled = true; };
  }, [target?.kind, target?.id]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!target) return null;
  const portalRoot = getPortalRoot();
  if (!portalRoot) return null;

  const handleCopyId = async () => {
    try { await navigator.clipboard?.writeText(target.id); } catch { /* ignore */ }
    setCopied(true);
    onNotice?.('ID скопирован');
  };

  const rows: Array<{ label: string; value: string }> = [
    ...(target.kind === 'thread' ? [{ label: 'thread_id', value: data?.thread_id ?? target.id }] : []),
    { label: 'channel_id', value: data?.channel_id ?? (target.kind === 'channel' ? target.id : '—') },
    { label: 'post_count', value: data?.post_count != null ? String(data.post_count) : '—' },
    ...(target.kind === 'thread'
      ? [
          { label: 'needs_reply', value: data?.needs_reply != null ? String(data.needs_reply) : '—' },
          { label: 'answered_at', value: formatTimestamp(data?.answered_at) },
        ]
      : [{ label: 'index_phase', value: data?.index_phase ?? '—' }]),
  ];

  return createPortal(
    <div className="modal-overlay tech-details-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal tech-details-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={target.title ? `Технические сведения: ${target.title}` : 'Технические сведения'}
        data-testid="tech-details-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <h2>{target.title ? `Технические сведения — ${target.title}` : 'Технические сведения'}</h2>
        {loading && <p className="muted-text" data-testid="tech-details-loading">Загрузка диагностики…</p>}
        {error && <p className="error" data-testid="tech-details-error">{error}</p>}
        <div className="tech-details-body" data-testid="tech-details-body">
          {rows.map((row) => (
            <span key={row.label}>{row.label}: <code className="mono">{row.value}</code></span>
          ))}
        </div>
        <div className="noise-actions">
          <button type="button" className="btn-secondary" data-testid="tech-details-copy-id" onClick={handleCopyId}>
            <CopyIcon size={12} />
            <span>{copied ? 'ID скопирован' : 'Скопировать ID'}</span>
          </button>
          <button type="button" className="btn-secondary" data-testid="tech-details-close" onClick={onClose}>Закрыть</button>
        </div>
      </div>
    </div>,
    portalRoot,
  );
}

export default TechDetailsModal;
