import { useEffect, useRef, useState } from 'react';
import type { UpdateState } from '../api/customMenuTypes';
import './update-banner.css';

export default function UpdateBanner() {
  const [state, setState] = useState<UpdateState>({ status: 'idle' });
  const [token, setToken] = useState('');
  const [pending, setPending] = useState(false);
  const bridge = window.mostiqDesktop;
  const dialogRef = useRef<HTMLDivElement>(null);
  const locked = pending || state.status === 'downloading';
  const visible = Boolean(bridge) && !['idle', 'busy'].includes(state.status) && !(state.status === 'up_to_date' && !state.manual)
    && !(state.status === 'error' && !state.manual && state.errorCode === 'network_offline');
  useEffect(() => {
    if (!visible) return;
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => previous?.focus();
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!locked) setState({ status: 'idle' }); }
      if (event.key !== 'Tab') return;
      const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)') ?? []);
      const first = controls[0], last = controls.at(-1);
      if (!first) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialogRef.current)) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [visible, locked]);
  useEffect(() => {
    if (!bridge) return;
    const off = [bridge.onUpdateStatus(setState), bridge.onUpdateReady(setState),
      bridge.onUpdateProgress((progress) => setState({ ...progress, status: 'downloading' }))];
    void bridge.checkUpdate({ manual: false }).then(setState).catch(() => setState({ status: 'idle' }));
    return () => off.forEach((dispose) => dispose());
  }, [bridge]);
  const run = async (action: () => Promise<UpdateState>) => {
    setPending(true);
    try { setState(await action()); } catch { setState({ status: 'error', manual: true, errorMessage: 'Не удалось проверить или загрузить обновление' }); }
    finally { setPending(false); }
  };
  if (!bridge || !visible) return null;
  const close = () => { if (!locked) setState({ status: 'idle' }); };
  const title = state.status === 'available' ? 'Доступно обновление'
    : state.status === 'downloading' ? 'Загрузка обновления'
    : state.status === 'ready' ? 'Обновление готово'
    : state.status === 'needs_token' ? 'Нужен токен GitLab'
    : state.status === 'error' ? 'Ошибка обновления' : 'Обновление Giga MostIQ';
  return <div className="update-modal-backdrop" data-testid="update-banner" onClick={close}>
    <div ref={dialogRef} tabIndex={-1} className="update-modal" role="dialog" aria-modal="true" aria-label="Обновление Giga MostIQ" onClick={(event) => event.stopPropagation()}>
    <header className="update-modal-header"><h2>{title}</h2><button aria-label="Закрыть обновление" disabled={locked} onClick={close}>×</button></header>
    <p role="status" aria-live="polite">{state.status === 'available' ? `Доступна версия ${state.version}. Обновить сейчас?`
      : state.status === 'downloading' ? `Загрузка версии ${state.version}: ${state.percent ?? 0}%`
      : state.status === 'ready' ? `Версия ${state.version} загружена и проверена.`
      : state.status === 'needs_token' ? (state.errorMessage || 'Для доступа к релизам нужен токен GitLab')
      : state.status === 'up_to_date' ? 'У вас установлена последняя версия'
      : (state.errorMessage || 'Не удалось проверить или загрузить обновление')}
    </p>
    {state.status === 'downloading' && <progress aria-label="Загрузка обновления" value={state.percent ?? 0} max={100} />}
    <div className="update-modal-actions">
      {state.status === 'up_to_date' && <button data-testid="update-modal-ok" onClick={close}>ОК</button>}
      {state.status === 'available' && <button className="update-modal-primary" data-testid="update-modal-download" disabled={pending} onClick={() => void run(() => bridge.downloadUpdate())}>Обновить</button>}
      {state.status === 'ready' && <button className="update-modal-primary" data-testid="update-banner-install" disabled={pending} onClick={() => {
        setPending(true);
        void bridge.installUpdate().then((result) => {
          if (!result.ok) setState({ status: 'error', manual: true, errorMessage: 'Не удалось запустить установку обновления' });
          else if (result.fallbackFinder) setState({ status: 'idle' });
        }).catch(() => setState({ status: 'error', manual: true, errorMessage: 'Не удалось запустить установку обновления' })).finally(() => setPending(false));
      }}>{state.canAutoInstall ? 'Установить и перезапустить' : 'Показать в Finder'}</button>}
      {state.status === 'needs_token' && <>
        <input aria-label="Токен GitLab" type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
        <button data-testid="update-banner-token-btn" disabled={pending || !token.trim()} onClick={() => {
          const value = token; setToken(''); void run(() => bridge.setGitlabToken({ token: value }));
        }}>Сохранить токен</button>
        <button data-testid="update-banner-glab-import" disabled={pending} onClick={() => void run(() => bridge.setGitlabToken({ fromGlab: true }))}>Импортировать из glab</button>
      </>}
      {state.status === 'error' && <button disabled={pending} onClick={() => void run(() => bridge.checkUpdate({ manual: true }))}>Повторить</button>}
      {['available', 'ready', 'needs_token', 'error'].includes(state.status) && <button disabled={locked} onClick={close}>{['available', 'ready'].includes(state.status) ? 'Позже' : 'Закрыть'}</button>}
    </div>
    </div>
  </div>;
}
