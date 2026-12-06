import { useEffect, useState } from 'react';
import type { UpdateState } from '../api/customMenuTypes';
import './update-banner.css';

export default function UpdateBanner() {
  const [state, setState] = useState<UpdateState>({ status: 'idle' });
  const [token, setToken] = useState('');
  const [pending, setPending] = useState(false);
  const bridge = window.mostiqDesktop;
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
  const silentOffline = state.status === 'error' && state.manual !== true && state.errorCode === 'network_offline';
  if (!bridge || state.status === 'idle' || state.status === 'busy' || (state.status === 'up_to_date' && !state.manual) || silentOffline) return null;
  return <footer className="update-banner" data-testid="update-banner" aria-label="Обновление приложения">
    <span role="status" aria-live="polite">{state.status === 'available' ? `Доступна версия ${state.version}`
      : state.status === 'downloading' ? `Загрузка ${state.version}: ${state.percent ?? 0}%`
      : state.status === 'ready' ? `Версия ${state.version} готова`
      : state.status === 'needs_token' ? (state.errorMessage || 'Для обновлений нужен токен GitLab')
      : state.status === 'up_to_date' ? 'Установлена последняя версия'
      : (state.errorMessage || 'Не удалось проверить или загрузить обновление')}</span>
    <div className="update-banner-actions">
      {state.status === 'available' && <button disabled={pending} onClick={() => void run(() => bridge.downloadUpdate())}>Скачать</button>}
      {state.status === 'ready' && <button data-testid="update-banner-install" disabled={pending} onClick={() => {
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
      <button aria-label="Скрыть обновление" disabled={pending} onClick={() => setState({ status: 'idle' })}>×</button>
    </div>
  </footer>;
}
