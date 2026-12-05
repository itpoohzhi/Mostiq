import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fetchMe } from '../../api/threads';
import type { MeInfo } from '../../api/types';

type ProfileInfo = MeInfo & { nickname?: string };

export interface ProfileModalProps {
  open: boolean;
  onClose: () => void;
  fallbackName?: string;
}

export function ProfileModal({ open, onClose, fallbackName = '' }: ProfileModalProps) {
  const [me, setMe] = useState<ProfileInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const prevFocus = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    closeBtnRef.current?.focus();
    let alive = true;
    setLoading(true);
    setError('');
    void fetchMe()
      .then((info) => {
        if (alive) setMe(info as ProfileInfo);
      })
      .catch(() => {
        if (alive) setError('Не удалось загрузить профиль');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      alive = false;
      window.removeEventListener('keydown', onKey);
      if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) {
        prevFocus.focus();
      }
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  const username = me?.username || fallbackName || '—';
  const displayName = me?.display_name || username;
  const email = me?.email || '—';
  const nickname = me?.nickname || '—';

  return createPortal(
    <div
      className="profile-modal-backdrop"
      data-testid="profile-modal-backdrop"
      onClick={(e) => { if (e.target === e.currentTarget) onCloseRef.current(); }}
    >
      <div className="profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-modal-title" data-testid="profile-modal">
        <div className="profile-modal__header">
          <h2 id="profile-modal-title">Профиль Mattermost</h2>
          <button ref={closeBtnRef} type="button" onClick={() => onCloseRef.current()} aria-label="Закрыть профиль">×</button>
        </div>
        {loading ? <p data-testid="profile-modal-loading">Загрузка…</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        <dl className="profile-modal__fields">
          <div className="profile-modal__row">
            <dt className="profile-modal__label">Имя</dt>
            <dd className="profile-modal__value" data-testid="profile-display-name">{displayName}</dd>
          </div>
          <div className="profile-modal__row">
            <dt className="profile-modal__label">Логин</dt>
            <dd className="profile-modal__value" data-testid="profile-username">{username.startsWith('@') ? username : `@${username}`}</dd>
          </div>
          <div className="profile-modal__row">
            <dt className="profile-modal__label">Email</dt>
            <dd className="profile-modal__value" data-testid="profile-email">{email}</dd>
          </div>
          <div className="profile-modal__row">
            <dt className="profile-modal__label">Никнейм</dt>
            <dd className="profile-modal__value" data-testid="profile-nickname">{nickname}</dd>
          </div>
        </dl>
        <div className="profile-modal__actions">
          <button type="button" onClick={onClose}>Закрыть</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
