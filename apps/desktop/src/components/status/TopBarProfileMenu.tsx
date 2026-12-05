import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '../../api/client';
import type { CustomStatusDto, PresenceStatus } from '../../api/types-presence';
import { Avatar } from '../avatar/Avatar';
import { ChevronIcon } from '../icons';
import { ProfileModal } from './ProfileModal';
import { STATUS_OPTIONS, presenceStatusLabel } from './StatusMenu';

type ProfileBridge = {
  setCustomStatus?: (p: { text?: string; emoji?: string; clear?: boolean }) => Promise<{ ok?: boolean; cancelled?: boolean; custom_status?: CustomStatusDto | null }>;
  mmLogout?: (mmUrl?: string) => Promise<unknown>;
  mmAuthLogout?: (mmUrl?: string) => Promise<unknown>;
};

const DND_DURATIONS = [
  { id: '30m', label: '30 мин', sec: 30 * 60 },
  { id: '1h', label: '1 ч', sec: 60 * 60 },
  { id: '2h', label: '2 ч', sec: 120 * 60 },
  { id: 'today', label: 'Сегодня', sec: 0 },
] as const;

function endOfTodayUnix(): number {
  const end = new Date();
  end.setHours(23, 59, 59, 0);
  return Math.floor(end.getTime() / 1000);
}

/** Переносит фокус в диалог при открытии, закрывает по Escape и возвращает фокус на место. */
function useDialogFocusEscape(open: boolean, targetRef: RefObject<HTMLElement | null>, onEscape: () => void) {
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;
  useEffect(() => {
    if (!open) return;
    const prevFocus = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    targetRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onEscapeRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) prevFocus.focus();
    };
  }, [open, targetRef]);
}

export interface TopBarProfileMenuProps {
  /** null — статус ещё загружается (до ответа /presence/me). */
  status: PresenceStatus | null;
  customStatus?: CustomStatusDto | null;
  userId?: string;
  meName: string;
  mmUrl?: string;
  disabled?: boolean;
  onSelectStatus: (status: PresenceStatus, options?: { dnd_end_time?: number }) => void | Promise<void>;
  onCustomStatusUpdated?: (next: CustomStatusDto | null) => void;
  onLoggedOut?: () => void;
}

export function TopBarProfileMenu({
  status, customStatus, userId = '', meName, mmUrl = '', disabled = false,
  onSelectStatus, onCustomStatusUpdated, onLoggedOut,
}: TopBarProfileMenuProps) {
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const summaryRef = useRef<HTMLElement | null>(null);
  const customEmojiRef = useRef<HTMLInputElement | null>(null);
  const logoutCancelRef = useRef<HTMLButtonElement | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const [emojiInput, setEmojiInput] = useState('');
  const [textInput, setTextInput] = useState('');
  const [busy, setBusy] = useState(false);

  const cleanMe = (meName || '').replace(/^@+/, '').trim();
  const meLabel = !cleanMe || cleanMe === 'me' ? 'Профиль не определён' : `@${cleanMe}`;
  const closeMenu = useCallback(() => { if (detailsRef.current) detailsRef.current.open = false; }, []);
  const closeProfile = useCallback(() => setProfileOpen(false), []);

  useDialogFocusEscape(customOpen, customEmojiRef, () => setCustomOpen(false));
  useDialogFocusEscape(logoutOpen, logoutCancelRef, () => { if (!logoutBusy) setLogoutOpen(false); });

  const focusMenuItem = useCallback((idx: number) => {
    const items = Array.from(detailsRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]') ?? []);
    if (items.length === 0) return;
    const bounded = ((idx % items.length) + items.length) % items.length;
    items.forEach((el, i) => { el.tabIndex = i === bounded ? 0 : -1; });
    items[bounded].focus();
  }, []);

  const onMenuKeyDown = useCallback((e: ReactKeyboardEvent<HTMLElement>) => {
    const items = Array.from(detailsRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]') ?? []);
    const activeIdx = Math.max(0, items.indexOf(document.activeElement as HTMLElement));
    if (e.key === 'ArrowDown') { e.preventDefault(); focusMenuItem(activeIdx + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusMenuItem(activeIdx - 1); }
    else if (e.key === 'Escape') { e.preventDefault(); closeMenu(); summaryRef.current?.focus(); }
    else if (e.key === 'Enter' || e.key === ' ') {
      const target = document.activeElement as HTMLElement | null;
      if (target && (target.getAttribute('role') === 'menuitem' || target.getAttribute('role') === 'menuitemradio')) {
        e.preventDefault(); target.click();
      }
    }
  }, [closeMenu, focusMenuItem]);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => { if (detailsRef.current?.open && !detailsRef.current.contains(e.target as Node)) closeMenu(); };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [closeMenu]);

  const chooseStatus = (next: PresenceStatus, options?: { dnd_end_time?: number }) => {
    closeMenu();
    summaryRef.current?.focus();
    void onSelectStatus(next, options);
  };

  const openCustom = () => {
    closeMenu();
    setEmojiInput(customStatus?.emoji ?? 'speech_balloon');
    setTextInput(customStatus?.text ?? '');
    setCustomOpen(true);
  };

  const saveCustomStatus = async (clear: boolean) => {
    if (busy || (!clear && !textInput.trim() && !emojiInput.trim())) return;
    setBusy(true);
    try {
      const bridge = (window as unknown as { mostiq?: ProfileBridge }).mostiq;
      const payload = clear ? { clear: true } : { text: textInput.trim(), emoji: emojiInput.trim() };
      const res = bridge?.setCustomStatus
        ? await bridge.setCustomStatus(payload)
        : await apiFetch<{ ok?: boolean; cancelled?: boolean; custom_status?: CustomStatusDto | null }>(
          '/presence/me/custom', { method: clear ? 'DELETE' : 'PUT', body: clear ? {} : payload },
        );
      if (!res?.cancelled) {
        onCustomStatusUpdated?.(clear ? null : (res?.custom_status ?? { emoji: payload.emoji || '', text: payload.text || '' }));
        setCustomOpen(false);
      }
    } finally { setBusy(false); }
  };

  const openLogoutConfirm = () => {
    closeMenu();
    setLogoutError('');
    setLogoutOpen(true);
  };

  const handleLogout = async () => {
    if (logoutBusy) return;
    setLogoutBusy(true);
    setLogoutError('');
    try {
      const bridge = (window as unknown as { mostiq?: ProfileBridge }).mostiq;
      const bridgeLogout = bridge?.mmLogout ?? bridge?.mmAuthLogout;
      if (bridgeLogout) {
        const res = await bridgeLogout(mmUrl);
        if (res && typeof res === 'object' && (res as { ok?: boolean }).ok === false) {
          throw new Error('Не удалось очистить авторизацию Mattermost');
        }
      }
      const apiRes = await apiFetch<{ ok?: boolean }>('/mm/session', { method: 'DELETE' });
      if (apiRes && typeof apiRes === 'object' && apiRes.ok === false) {
        throw new Error('Не удалось завершить сессию Mattermost');
      }
      setLogoutOpen(false);
      onLoggedOut?.();
    } catch (err) {
      setLogoutError(err instanceof Error && err.message ? err.message : 'Не удалось выйти из Mattermost');
    } finally {
      setLogoutBusy(false);
    }
  };

  const customLabel = customStatus?.text || customStatus?.emoji
    ? `${customStatus.emoji ? `:${customStatus.emoji}: ` : ''}${customStatus.text || ''}`.trim() : '';

  return (
    <>
      <details
        ref={detailsRef} className="topbar-profile-details" data-testid="status-menu" aria-disabled={disabled || undefined}
        onClickCapture={(e) => { if (disabled) { e.preventDefault(); e.stopPropagation(); } }}
      >
        <summary ref={summaryRef} className="topbar-profile-summary" data-testid="status-menu-summary" aria-haspopup="menu" title={`${meLabel} · ${status ? presenceStatusLabel(status) : 'Статус загружается…'}`}>
          <Avatar userId={userId || cleanMe || 'me'} name={cleanMe || 'Профиль'} size={24} status={status ?? undefined} />
          <span className="topbar-me" data-testid="me-indicator">{meLabel}</span>
          {customLabel ? <span className="topbar-custom-status" data-testid="topbar-custom-status">{customLabel}</span> : null}
          <ChevronIcon size={12} aria-hidden />
        </summary>
        <div className="topbar-team-menu topbar-profile-menu" role="menu" aria-label="Профиль и статус" data-testid="status-menu-list" onKeyDown={onMenuKeyDown}>
          <div role="menuitem" tabIndex={0} className="topbar-team-option" data-testid="profile-menu-custom-status" onClick={openCustom}>
            <span className="topbar-team-option__label">{customLabel ? `Статус: ${customLabel}` : 'Задать свой статус'}</span>
          </div>
          <div className="topbar-menu-separator" role="separator" />
          {STATUS_OPTIONS.map((opt) => (
            <div key={opt.value}>
              <div role="menuitemradio" aria-checked={opt.value === status} tabIndex={-1} className="topbar-team-option" data-testid={`status-option-${opt.value}`} onClick={() => chooseStatus(opt.value)}>
                <span className={`presence-dot presence-dot--${opt.value}`} aria-hidden="true" />
                <span className="topbar-team-option__label">{opt.label}</span>
              </div>
              {opt.value === 'dnd' ? (
                <div className="topbar-profile-dnd-row" aria-label="Длительность Не беспокоить">
                  {DND_DURATIONS.map((d) => (
                    <span
                      key={d.id} role="menuitem" tabIndex={-1} className="topbar-dnd-chip" data-testid={`dnd-duration-${d.id}`}
                      onClick={() => chooseStatus('dnd', { dnd_end_time: d.sec > 0 ? Math.floor(Date.now() / 1000) + d.sec : endOfTodayUnix() })}
                    >{d.label}</span>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
          <div className="topbar-menu-separator" role="separator" />
          <div role="menuitem" tabIndex={-1} className="topbar-team-option" data-testid="profile-menu-profile" onClick={() => { closeMenu(); setProfileOpen(true); }}>
            <span className="topbar-team-option__label">Профиль</span>
          </div>
          <div role="menuitem" tabIndex={-1} className="topbar-team-option topbar-profile-logout" data-testid="profile-menu-logout" onClick={openLogoutConfirm}>
            <span className="topbar-team-option__label">Выйти</span>
          </div>
        </div>
      </details>
      <ProfileModal open={profileOpen} onClose={closeProfile} fallbackName={cleanMe} />
      {customOpen && typeof document !== 'undefined' ? createPortal(
        <div className="profile-modal-backdrop" data-testid="custom-status-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setCustomOpen(false); }}>
          <div className="profile-modal" role="dialog" aria-modal="true" aria-labelledby="custom-status-title" data-testid="custom-status-modal">
            <div className="profile-modal__header">
              <h2 id="custom-status-title">Пользовательский статус</h2>
              <button type="button" onClick={() => setCustomOpen(false)} aria-label="Закрыть">×</button>
            </div>
            <form className="profile-modal__form" onSubmit={(e: FormEvent) => { e.preventDefault(); void saveCustomStatus(false); }}>
              <label className="field">Эмодзи<input ref={customEmojiRef} aria-label="Эмодзи статуса" value={emojiInput} onChange={(e) => setEmojiInput(e.target.value)} placeholder="wave" /></label>
              <label className="field">Текст статуса<input aria-label="Текст статуса" value={textInput} onChange={(e) => setTextInput(e.target.value)} placeholder="На встрече" /></label>
              <div className="profile-modal__actions">
                <button type="button" data-testid="custom-status-clear" disabled={busy} onClick={() => void saveCustomStatus(true)}>Очистить</button>
                <button type="button" onClick={() => setCustomOpen(false)}>Отмена</button>
                <button type="submit" disabled={busy || (!textInput.trim() && !emojiInput.trim())}>Сохранить</button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      ) : null}
      {logoutOpen && typeof document !== 'undefined' ? createPortal(
        <div className="profile-modal-backdrop" data-testid="logout-confirm-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !logoutBusy) setLogoutOpen(false); }}>
          <div className="profile-modal" role="dialog" aria-modal="true" aria-labelledby="logout-confirm-title" data-testid="logout-confirm-modal">
            <div className="profile-modal__header">
              <h2 id="logout-confirm-title">Выйти из Mattermost</h2>
              <button type="button" disabled={logoutBusy} onClick={() => setLogoutOpen(false)} aria-label="Закрыть">×</button>
            </div>
            <p>Вы действительно хотите выйти из текущей сессии Mattermost?</p>
            {logoutError ? <p role="alert" data-testid="logout-error">{logoutError}</p> : null}
            <div className="profile-modal__actions">
              <button ref={logoutCancelRef} type="button" data-testid="logout-cancel-btn" disabled={logoutBusy} onClick={() => setLogoutOpen(false)}>Отмена</button>
              <button type="button" data-testid="logout-confirm-btn" disabled={logoutBusy} onClick={() => void handleLogout()}>{logoutBusy ? 'Выход…' : 'Выйти'}</button>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
