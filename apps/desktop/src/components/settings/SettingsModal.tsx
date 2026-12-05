import { useEffect, useRef, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import SettingsPanel from '../SettingsPanel';

type Props = ComponentProps<typeof SettingsPanel> & { open: boolean; onClose: () => void };

export default function SettingsModal({ open, onClose, ...settings }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCloseRef.current(); }
      if (event.key !== 'Tab') return;
      const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') ?? []).filter((el) => !el.closest('[hidden]'));
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); previous?.focus(); };
  }, [open]);
  if (!open) return null;
  return createPortal(
    <div className="settings-modal-overlay" data-testid="settings-modal-overlay" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialogRef} tabIndex={-1} className="settings-modal" role="dialog" aria-modal="true" aria-label="Настройки" data-testid="settings-modal">
        <header className="settings-modal-header"><h2>Настройки</h2><button type="button" aria-label="Закрыть настройки" data-testid="settings-modal-close" onClick={onClose}>×</button></header>
        <SettingsPanel {...settings} />
      </div>
    </div>, document.body,
  );
}
