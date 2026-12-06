import { useEffect, useState } from 'react';
import { subscribeEvents } from '../../api';
import {
  fetchAgentHomeSettings, fetchAgentsFile, fetchIndexerSettings, fetchIndexerStatus,
  saveAgentsFile, triggerIndexerMaintenance, triggerIndexerRun, triggerIndexerStop,
  updateAgentHomeSettings, updateIndexerSettings, type IndexerStatus,
} from '../../api/batch2';
import SettingsAccordion from './SettingsAccordion';
import { DotMenu } from '../menu/DotMenu';
import { IndexerStatusLine } from './IndexerStatusLine';
import { SemanticIndexSettings, type SemanticIndexStatus } from './SemanticIndexSettings';

export interface IndexerAndHomeSettingsProps {
  llmAvailable?: boolean;
  onNotice?: (message: string) => void;
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isConflict = (e: unknown) =>
  (typeof e === 'object' && e !== null && (e as { status?: number }).status === 409) || /\b409\b|CONFLICT/i.test(errMsg(e));

export default function IndexerAndHomeSettings({ llmAvailable = true, onNotice }: IndexerAndHomeSettingsProps) {
  const [enabled, setEnabled] = useState(true);
  const [indexerRev, setIndexerRev] = useState<number | undefined>(undefined);
  const [status, setStatus] = useState<IndexerStatus | null>(null);
  const [indexerBusy, setIndexerBusy] = useState(false);
  const [indexerMsg, setIndexerMsg] = useState<string | null>(null);
  const [indexerErr, setIndexerErr] = useState<string | null>(null);
  const [homeDir, setHomeDir] = useState('');
  const [effectiveHomeDir, setEffectiveHomeDir] = useState('');
  const [homeRev, setHomeRev] = useState<number | undefined>(undefined);
  const [agentsContent, setAgentsContent] = useState('');
  const [agentsSha, setAgentsSha] = useState<string | null>(null);
  const [homeBusy, setHomeBusy] = useState(false);
  const [homeMsg, setHomeMsg] = useState<string | null>(null);
  const [homeErr, setHomeErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetchIndexerSettings().then((res) => {
      if (!alive || !res || typeof res !== 'object') return;
      if (typeof res.enabled === 'boolean') setEnabled(res.enabled);
      if (typeof res.revision === 'number') setIndexerRev(res.revision);
      if (res.status) setStatus(res.status);
    }).catch(() => {});
    void fetchIndexerStatus().then((res) => { if (alive && res && typeof res === 'object') setStatus(res); }).catch(() => {});
    void fetchAgentHomeSettings().then((res) => {
      if (!alive || !res || typeof res !== 'object') return;
      const eff = res.effective_agent_home_dir ?? res.agent_home_dir ?? '';
      setHomeDir(res.agent_home_dir ?? '');
      setEffectiveHomeDir(eff);
      if (typeof res.security_revision === 'number') setHomeRev(res.security_revision);
      if (res.agents_meta && 'sha256' in res.agents_meta) setAgentsSha(res.agents_meta.sha256 ?? null);
      if (eff) {
        void fetchAgentsFile().then((doc) => {
          if (alive && doc && typeof doc === 'object') { setAgentsContent(doc.content ?? ''); setAgentsSha(doc.sha256 ?? null); }
        }).catch(() => {});
      }
    }).catch(() => {});
    const unsub = subscribeEvents((ev) => {
      if (!alive || ev?.type !== 'indexer.status') return;
      const s = ev as unknown as IndexerStatus;
      setStatus(s); if (typeof s.enabled === 'boolean') setEnabled(s.enabled);
    });
    return () => { alive = false; unsub(); };
  }, []);

  const runAction = async (setBusy: (b: boolean) => void, setErr: (m: string | null) => void, fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); }
  };
  const notify = (setter: (m: string) => void, msg: string) => { setter(msg); onNotice?.(msg); };
  const onToggleIndexer = (next: boolean) => runAction(setIndexerBusy, setIndexerErr, async () => {
    const res = await updateIndexerSettings({ enabled: next, expected_revision: indexerRev });
    const val = Boolean(res?.enabled ?? next);
    setEnabled(val); if (typeof res?.revision === 'number') setIndexerRev(res.revision); if (res?.status) setStatus(res.status);
    notify(setIndexerMsg, val ? 'Фоновая индексация включена' : 'Фоновая индексация выключена');
  });
  const onRunIndexer = () => runAction(setIndexerBusy, setIndexerErr, async () => {
    const res = await triggerIndexerRun();
    if (res?.status) setStatus(res.status);
    // Run будит фоновый Worker (сброс backoff degraded) и возвращается сразу: прогресс приходит по SSE / статусу.
    notify(setIndexerMsg, res?.skipped ? 'Цикл индексации пропущен' : 'Индексация запущена: фоновый воркер разбужен, ошибочные каналы повторяются');  });
  const onStopIndexer = () => runAction(setIndexerBusy, setIndexerErr, async () => {
    const res = await triggerIndexerStop();
    if (res?.status) setStatus(res.status);
    notify(setIndexerMsg, 'Индексатор остановлен');
  });
  const onMaintainIndexer = () => runAction(setIndexerBusy, setIndexerErr, async () => {
    const res = await triggerIndexerMaintenance();
    notify(setIndexerMsg, res?.ran ? `Оптимизация завершена (${Math.round(res.opt_duration_ms ?? 0)} мс)` : `Оптимизация пропущена${res?.skipped_reason ? `: ${res.skipped_reason}` : ''}`);
    void fetchIndexerStatus().then((s) => { if (s && typeof s === 'object') setStatus(s); }).catch(() => {});
  });
  const onSaveHome = () => runAction(setHomeBusy, setHomeErr, async () => {
    const res = await updateAgentHomeSettings({ agent_home_dir: homeDir.trim(), expected_revision: homeRev });
    setHomeDir(res?.agent_home_dir ?? ''); if (typeof res?.security_revision === 'number') setHomeRev(res.security_revision);
    if (res?.agent_home_dir) {
      const doc = await fetchAgentsFile().catch(() => null);
      if (doc) { setAgentsContent(doc.content ?? ''); setAgentsSha(doc.sha256 ?? null); }
    } else { setAgentsContent(''); setAgentsSha(null); }
    notify(setHomeMsg, res?.agent_home_dir ? 'Каталог агента сохранён' : 'Каталог агента очищен');
  });
  const onReloadAgents = () => runAction(setHomeBusy, setHomeErr, async () => {
    const doc = await fetchAgentsFile();
    setAgentsContent(doc.content ?? ''); setAgentsSha(doc.sha256 ?? null);
    notify(setHomeMsg, 'AGENTS.md обновлён');
  });
  const onSaveAgents = () => runAction(setHomeBusy, setHomeErr, async () => {
    try {
      const doc = await saveAgentsFile({ content: agentsContent, base_sha256: agentsSha });
      setAgentsContent(doc.content ?? agentsContent); setAgentsSha(doc.sha256 ?? null);
      notify(setHomeMsg, 'AGENTS.md сохранён');
    } catch (e) {
      if (isConflict(e)) { setHomeErr('Конфликт версии AGENTS.md (409): файл изменён извне — обновите и сохраните снова'); return; }
      throw e;
    }
  });

  return (
    <>
      <SettingsAccordion title="Фоновая индексация Mattermost" testId="indexer-accordion">
        <section className="settings-section" data-testid="indexer-settings">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-1)' }}>
            <label className="field-inline"><input type="checkbox" data-testid="indexer-enabled-checkbox" aria-label="Фоновая индексация Mattermost" checked={enabled} disabled={indexerBusy} onChange={(e) => void onToggleIndexer(e.target.checked)} />Включить фоновую индексацию</label>
            <DotMenu items={[{ id: 'indexer-run', label: 'Запустить', disabled: indexerBusy, onSelect: () => void onRunIndexer() }, { id: 'indexer-stop', label: 'Остановить', disabled: indexerBusy, onSelect: () => void onStopIndexer() }, { id: 'indexer-maintain', label: 'Оптимизировать', disabled: indexerBusy, onSelect: () => void onMaintainIndexer() }]} label="Действия индексации" testId="indexer-menu" menuTestId="indexer-menu-surface" />
          </div>
          <IndexerStatusLine enabled={enabled} status={status} />
          <SemanticIndexSettings
            semantic={(status as (IndexerStatus & { semantic?: SemanticIndexStatus | null }) | null)?.semantic ?? null}
            onUpdated={(semantic) => setStatus((prev) => (prev ? { ...prev, semantic } as IndexerStatus : prev))}
            onNotice={onNotice}
          />
          {indexerMsg && <p className="settings-status" data-testid="indexer-msg">{indexerMsg}</p>}
          {indexerErr && <p role="alert" className="error" data-testid="indexer-error">{indexerErr}</p>}
        </section>
      </SettingsAccordion>
      <SettingsAccordion title="Домашний каталог агента и AGENTS.md" testId="agent-home-accordion">
        <section className="settings-section" data-testid="agent-home-settings" data-llm-available={llmAvailable}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-1)' }}>
            <span className="muted-text">Настройки агента</span>
            <DotMenu items={[{ id: 'agent-home-save', label: 'Сохранить каталог', disabled: homeBusy, onSelect: () => void onSaveHome() }, { id: 'agents-md-save', label: 'Сохранить AGENTS.md', disabled: homeBusy, onSelect: () => void onSaveAgents() }, { id: 'agents-md-reload', label: 'Обновить', disabled: homeBusy, onSelect: () => void onReloadAgents() }]} label="Действия каталога агента" testId="agent-home-menu" menuTestId="agent-home-menu-surface" />
          </div>
          <label className="field">Домашний каталог агента<input type="text" data-testid="agent-home-input" aria-label="Домашний каталог агента" placeholder={effectiveHomeDir || '~/.mostiq/agents'} value={homeDir} disabled={homeBusy} onChange={(e) => setHomeDir(e.target.value)} /></label>
          {effectiveHomeDir && <p className="muted-text" data-testid="agent-home-effective">{`По умолчанию: ${effectiveHomeDir}`}</p>}
          <label className="field">AGENTS.md<textarea rows={6} data-testid="agents-md-editor" aria-label="Редактор AGENTS.md" placeholder="Инструкции для локального агента…" value={agentsContent} disabled={homeBusy} onChange={(e) => setAgentsContent(e.target.value)} /></label>
          {homeMsg && <p className="settings-status" data-testid="agent-home-msg">{homeMsg}</p>}
          {homeErr && <p role="alert" className="error" data-testid="agent-home-error">{homeErr}</p>}
        </section>
      </SettingsAccordion>
    </>
  );
}
