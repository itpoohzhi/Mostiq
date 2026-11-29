import { useEffect, useState } from 'react';
import {
  api,
  type ExplainResult,
  type MuteRule,
  type MuteScope,
  type ReplayResult,
} from '../api';

interface Props {
  open: boolean;
  onClose: () => void;
  threadId: string | null;
  channelName: string;
}

const SCOPES: { key: MuteScope; label: string }[] = [
  { key: 'thread', label: 'Тред' },
  { key: 'channel', label: 'Канал' },
  { key: 'user', label: 'Пользователь' },
  { key: 'keyword', label: 'Ключевое слово' },
];

// Anti-Noise & Replay: 4 скоупа, unmute_override, Explain/DecisionTrace, Undo, dry-run.
export default function AntiNoiseModal({ open, onClose, threadId, channelName }: Props) {
  const [scope, setScope] = useState<MuteScope>('thread');
  const [target, setTarget] = useState('');
  const [override, setOverride] = useState(true);
  const [rules, setRules] = useState<MuteRule[]>([]);
  const [explain, setExplain] = useState<ExplainResult | null>(null);
  const [replay, setReplay] = useState<ReplayResult | null>(null);
  const [auditId, setAuditId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    api.muteRules()
      .then((result) => { if (alive) setRules(result.rules); })
      .catch((err) => { if (alive) setError(String(err)); });
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { alive = false; window.removeEventListener('keydown', onKey); };
  }, [open, onClose]);

  useEffect(() => {
    if (scope === 'thread') setTarget(threadId ?? '');
    else if (scope === 'channel') setTarget(channelName);
    else setTarget('');
  }, [scope, threadId, channelName]);

  if (!open) return null;

  const run = async <T,>(action: () => Promise<T>, apply: (value: T) => void) => {
    try {
      apply(await action());
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  };

  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div
        className="modal noise-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Anti-Noise & Replay"
        onClick={(event) => event.stopPropagation()}
      >
        <h2>Anti-Noise &amp; Replay</h2>
        <fieldset className="scopes">
          <legend>Скоуп правила</legend>
          {SCOPES.map((item) => (
            <label key={item.key}>
              <input
                type="radio"
                name="mute-scope"
                checked={scope === item.key}
                onChange={() => setScope(item.key)}
              />
              {item.label}
            </label>
          ))}
        </fieldset>
        <label className="field">
          Цель правила
          <input
            aria-label="Цель правила"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          />
        </label>
        <label className="field-inline">
          <input
            type="checkbox"
            aria-label="unmute_override"
            checked={override}
            onChange={(event) => setOverride(event.target.checked)}
          />
          unmute_override — пробивать mute для @упоминаний и DM
        </label>
        <div className="noise-actions">
          <button
            type="button"
            onClick={() => run(
              () => api.createMuteRule({ scope, target, unmute_override: override }),
              (result) => {
                setRules((prev) => [...prev, result.rule]);
                setAuditId(result.audit_id);
              },
            )}
            disabled={!target}
          >
            Создать правило
          </button>
          <button
            type="button"
            onClick={() => run(
              () => api.explain(threadId ?? ''),
              (result) => {
                setExplain(result);
                if (result.audit_id) setAuditId(result.audit_id);
              },
            )}
            disabled={!threadId}
          >
            Explain
          </button>
          <button
            type="button"
            onClick={() => run(() => api.replay({ scope, target }), setReplay)}
          >
            Replay (dry-run)
          </button>
          <button
            type="button"
            onClick={() => run(
              () => api.undo(auditId ?? ''),
              () => { setAuditId(null); setReplay(null); setRules([]); },
            )}
            disabled={!auditId}
          >
            Undo
          </button>
          <button type="button" onClick={onClose}>Закрыть</button>
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        {explain && (
          <div className="trace" data-testid="decision-trace">
            <h3>DecisionTrace · {explain.decision}</h3>
            <p>{explain.reason}</p>
            <ol>
              {explain.trace.map((step, index) => (
                <li key={`${step.step}-${index}`}>
                  <code>{step.step}</code> · {step.matched ? 'match' : 'skip'}
                  {step.detail ? ` · ${step.detail}` : ''}
                </li>
              ))}
            </ol>
          </div>
        )}
        {replay && (
          <div className="replay" data-testid="replay-result">
            <h3>Replay dry-run</h3>
            <p>
              dry-run · затронуто {replay.affected} · замьючено {replay.muted} · возвращено {replay.restored}
            </p>
            <ul>
              {replay.samples.map((sample) => (
                <li key={sample.thread_id}>{sample.title} → {sample.decision}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="rules" data-testid="mute-rules">
          <h3>Активные правила ({rules.length})</h3>
          <ul>
            {rules.map((rule) => (
              <li key={rule.id}>
                {rule.scope}: {rule.target} {rule.unmute_override ? '· override' : ''}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
