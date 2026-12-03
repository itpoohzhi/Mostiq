import type { ThreadsViewMode } from '../../hooks/useThreadSession';

export function CrtModeIcon({ mode }: { mode: ThreadsViewMode }) {
  return (
    <svg
      className="crt-mode-icon"
      width={12}
      height={12}
      style={{ width: 'var(--micro-icon)', height: 'var(--micro-icon)' }}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {mode === 'crt' ? (
        <>
          <rect x="1.5" y="2.5" width="13" height="9" rx="1.5" />
          <path d="M5 14h6M8 11.5V14M4 6h8M4 8.5h5" />
        </>
      ) : (
        <>
          <path d="M5 4h9M5 8h9M5 12h9" />
          <path d="M2 4h.01M2 8h.01M2 12h.01" strokeWidth="2.4" />
        </>
      )}
    </svg>
  );
}
