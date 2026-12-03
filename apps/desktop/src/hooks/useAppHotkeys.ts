import { useEffect } from 'react';

export interface UseAppHotkeysOptions {
  onOpenSettings: () => void;
  onToggleRightPanel: () => void;
}

/** Глобальные горячие клавиши: Cmd/Ctrl+, (Настройки) и Cmd/Ctrl+. (боковая панель). */
export function useAppHotkeys({ onOpenSettings, onToggleRightPanel }: UseAppHotkeysOptions): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || (!e.metaKey && !e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key === ',' || e.code === 'Comma') {
        e.preventDefault();
        onOpenSettings();
      } else if (e.key === '.' || e.code === 'Period') {
        e.preventDefault();
        onToggleRightPanel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onOpenSettings, onToggleRightPanel]);
}
