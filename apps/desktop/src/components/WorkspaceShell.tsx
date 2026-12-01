import { useEffect, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { LEFT_WIDTH_MAX, LEFT_WIDTH_MIN, RIGHT_WIDTH_MAX, RIGHT_WIDTH_MIN, type ClampedWorkspaceLayout } from '../lib/workspaceLayout';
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
  leftRail: ReactNode;
  center: ReactNode;
  rightPane: ReactNode;
}

export default function WorkspaceShell({
  containerRef, layout, leftWidth, rightWidth, rightPanelOpen, drawerLeftOpen = false,
  draggingSide, onStartDrag, onStep, onReset, onCloseDrawers, leftRail, center, rightPane,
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
      className={cls}
      data-testid="workspace-shell"
      data-layout={layout.drawer ? 'drawer' : 'desktop'}
      data-right-open={String(rightPanelOpen)}
      data-dragging={draggingSide ?? undefined}
    >
      {layout.drawer ? (
        <>
          <div className={drawerLeftOpen ? 'workspace-drawer workspace-drawer--left is-open' : 'workspace-drawer workspace-drawer--left'}>
            {leftRail}
          </div>
          {center}
          {rightPanelOpen && (
            <div className="workspace-drawer workspace-drawer--right is-open" role="dialog" aria-label="Паспорт и настройки">
              {rightPane}
            </div>
          )}
        </>
      ) : (
        <>
          {leftRail}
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
          />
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
    </div>
  );
}
