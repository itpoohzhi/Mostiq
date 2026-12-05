import { useEffect, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { LEFT_WIDTH_MAX, LEFT_WIDTH_MIN, RIGHT_WIDTH_MAX, RIGHT_WIDTH_MIN, type ClampedWorkspaceLayout } from '../lib/workspaceLayout';
import { ChevronLeftIcon, ChevronRightIcon } from './iconsExtra';
import PaneSplitter from './PaneSplitter';

interface Props {
  containerRef: RefObject<HTMLDivElement | null>;
  layout: ClampedWorkspaceLayout;
  leftWidth: number;
  rightWidth: number;
  rightPanelOpen: boolean;
  drawerLeftOpen?: boolean;
  draggingSide: 'left' | 'right' | null;
  onStartDrag: (side: 'left' | 'right', e: ReactPointerEvent<HTMLDivElement>) => void;
  onStep: (side: 'left' | 'right', delta: number) => void;
  onReset: (side: 'left' | 'right') => void;
  onCloseDrawers?: () => void;
  onToggleRightPanel?: () => void;
  hideLeftRail?: boolean;
  leftRail: ReactNode;
  center: ReactNode;
  rightPane: ReactNode;
}

export default function WorkspaceShell({
  containerRef, layout, leftWidth, rightWidth, rightPanelOpen, drawerLeftOpen = false,
  draggingSide, onStartDrag, onStep, onReset, onCloseDrawers, onToggleRightPanel, hideLeftRail = false, leftRail, center, rightPane,
}: Props) {
  useEffect(() => {
    if (!layout.drawer) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseDrawers?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [layout.drawer, onCloseDrawers]);

  const cls = [
    'layout',
    'workspace-grid',
    rightPanelOpen ? 'workspace-grid--with-right' : 'workspace-grid--no-right',
    layout.drawer ? 'workspace-grid--drawer' : '',
    draggingSide ? 'is-resizing' : '',
  ].filter(Boolean).join(' ');

  return (
    <div
      ref={containerRef}
      style={hideLeftRail ? { gridTemplateColumns: layout.drawer || !rightPanelOpen ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) 1px var(--right-pane-w, 340px)' } : undefined}
      className={cls}
      data-testid="workspace-shell"
      data-layout={layout.drawer ? 'drawer' : 'desktop'}
      data-right-open={String(rightPanelOpen)}
      data-dragging={draggingSide ?? undefined}
    >
      {layout.drawer ? (
        <>
          {!hideLeftRail && <div className={drawerLeftOpen ? 'workspace-drawer workspace-drawer--left is-open' : 'workspace-drawer workspace-drawer--left'}>
            {leftRail}
          </div>}
          {center}
          {rightPanelOpen && (
            <div className="workspace-drawer workspace-drawer--right is-open" role="dialog" aria-label="Паспорт и настройки">
              {rightPane}
            </div>
          )}
        </>
      ) : (
        <>
          {!hideLeftRail && <>{leftRail}
          <PaneSplitter
            side="left"
            label="Ширина левой панели"
            value={leftWidth}
            min={LEFT_WIDTH_MIN}
            max={LEFT_WIDTH_MAX}
            dragging={draggingSide === 'left'}
            onStartDrag={onStartDrag}
            onStep={onStep}
            onReset={onReset}
          /></>}
          {center}
          {rightPanelOpen && (
            <>
              <PaneSplitter
                side="right"
                label="Ширина правой панели"
                value={rightWidth}
                min={RIGHT_WIDTH_MIN}
                max={RIGHT_WIDTH_MAX}
                dragging={draggingSide === 'right'}
                onStartDrag={onStartDrag}
                onStep={onStep}
                onReset={onReset}
              />
              {rightPane}
            </>
          )}
        </>
      )}
      {onToggleRightPanel && (
        <button
          type="button"
          className="edge-panel-grip"
          data-testid="edge-panel-grip"
          aria-expanded={rightPanelOpen}
          aria-controls="right-pane"
          aria-label={rightPanelOpen ? 'Свернуть боковую панель (Cmd+.)' : 'Открыть боковую панель (Cmd+.)'}
          title={rightPanelOpen ? 'Свернуть панель (⌘.)' : 'Открыть панель (⌘.)'}
          onClick={onToggleRightPanel}
        >
          {rightPanelOpen ? <ChevronRightIcon size={14} aria-hidden /> : <ChevronLeftIcon size={14} aria-hidden />}
        </button>
      )}
    </div>
  );
}
