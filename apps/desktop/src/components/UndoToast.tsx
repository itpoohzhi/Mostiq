const UNDO_TOAST_STYLE = { position: 'fixed', right: 'var(--space-4)', bottom: 'var(--space-4)', zIndex: 'var(--z-menu)' } as const;

export function UndoToast({ message, onUndo, onDismiss }: { message: string; onUndo: () => void; onDismiss: () => void }) {
  return (
    <div className="toast" role="status" data-testid="undo-toast" style={UNDO_TOAST_STYLE}>
      <span className="toast__body">{message}</span>
      <button type="button" className="btn-secondary" data-testid="undo-toast-btn" onClick={onUndo}>Отменить</button>
      <button type="button" className="toast__dismiss" aria-label="Скрыть уведомление" onClick={onDismiss}>✕</button>
    </div>
  );
}
