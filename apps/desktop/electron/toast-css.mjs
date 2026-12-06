import { CLOSE_PAD_RIGHT, CLOSE_PAD_TOP, CLOSE_SIZE, TOAST_GEOMETRY as G } from './toast-layout.mjs';

export const TOAST_BASE_CSS = `
html, body { margin: 0; height: 100%; overflow: hidden; }
body {
  position: relative;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  padding: ${G.padding / 2}px ${G.right}px ${G.padding / 2}px ${G.left - G.border}px;
  background: var(--toast-bg);
  color: var(--toast-fg);
  font: var(--toast-font);
  border-left: ${G.border}px solid var(--toast-accent);
  user-select: none;
  cursor: default;
}
body.toast-silent { border-left-color: var(--toast-accent-silent); }
.toast-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: ${G.top - 2}px; flex-shrink: 0; margin-bottom: 2px; }
.reason { color: var(--toast-accent); font-size: 10px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.reason-alert { color: var(--toast-accent-alert); }
.toast-close {
  position: absolute;
  top: ${CLOSE_PAD_TOP}px;
  right: ${CLOSE_PAD_RIGHT}px;
  width: ${CLOSE_SIZE}px;
  height: ${CLOSE_SIZE}px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  color: var(--toast-close-fg);
  font-size: 14px;
  line-height: 1;
  font-weight: 600;
}
.toast-header { height: var(--toast-header-h); flex-shrink: 0; display: flex; align-items: center; gap: 8px; margin-bottom: ${G.headerGap}px; min-width: 0; }
.toast-avatar { width: ${G.avatar}px; height: ${G.avatar}px; flex: 0 0 ${G.avatar}px; border-radius: 50%; overflow: hidden; display: flex; align-items: center; justify-content: center; background: var(--toast-avatar-bg); color: var(--toast-avatar-fg); font-size: 12px; font-weight: 700; }
.toast-avatar-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.toast-avatar-bot { width: 18px; height: 18px; display: block; }
.toast-avatar-initials { line-height: 1; letter-spacing: 0.02em; }
.title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; flex: 1 1 auto; min-width: 0; color: var(--toast-fg); font-size: var(--toast-font-size); font-weight: 600; line-height: ${G.titleLineHeight}; white-space: normal; word-break: break-word; overflow: hidden; }
.toast-nav { display: flex; flex-direction: column; gap: ${G.rowGap}px; margin-bottom: ${G.bodyGap}px; min-width: 0; flex-shrink: 0; }
.toast-channel-row, .toast-thread-row { width: 100%; max-width: 100%; height: var(--toast-nav-h); line-height: var(--toast-nav-h); box-sizing: border-box; font-size: 11.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--toast-thread-fg); }
.toast-channel-row { color: var(--toast-pill-fg); }
.text { color: var(--toast-fg); font-size: var(--toast-font-size, 15px); font-weight: 400; line-height: ${G.bodyLineHeight}; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.text code, .title code, .toast-thread-row code { font-family: var(--toast-mono); font-size: 11.5px; padding: 0 4px; border-radius: 4px; background: var(--toast-code-bg); overflow-wrap: anywhere; }
.text a, .title a, .toast-thread-row a { color: var(--toast-link); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 2px; pointer-events: none; }
.text strong, .title strong, .toast-thread-row strong { font-weight: 600; color: var(--toast-strong-fg); }
.text em, .title em, .toast-thread-row em { font-style: italic; }
.text del, .title del, .toast-thread-row del { color: var(--toast-muted); }
.toast-quote { font-style: italic; color: var(--toast-muted); }
.toast-mention { font-weight: 600; color: var(--toast-fg); }
.toast-emoji { font-family: inherit; }
.attachments { color: var(--toast-muted); font-size: 11px; height: 16px; line-height: 16px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.toast-bottom { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: auto; padding-top: 4px; }
.extra, .toast-time { flex-shrink: 0; color: var(--toast-muted); font-size: 11px; white-space: nowrap; font-variant-numeric: tabular-nums; }
`;

