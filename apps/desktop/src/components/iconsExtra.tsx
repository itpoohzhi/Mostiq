import type { ReactNode } from 'react';
import type { IconProps } from './icons';

function MiniSvg({ size = 16, className, 'aria-hidden': ariaHidden, 'aria-label': ariaLabel, title, children }: IconProps & { children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden={ariaHidden ?? (ariaLabel ? undefined : true)} aria-label={ariaLabel} role={ariaLabel ? 'img' : undefined}>
      {title ? <title>{title}</title> : null}
      {children}
    </svg>
  );
}

export function ChevronLeftIcon(props: IconProps) {
  return <MiniSvg {...props}><path d="m15 18-6-6 6-6" /></MiniSvg>;
}

export function XIcon(props: IconProps) {
  return <MiniSvg {...props}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></MiniSvg>;
}

export function SmilePlusIcon(props: IconProps) {
  return (
    <MiniSvg {...props}>
      <path d="M22 11v1a10 10 0 1 1-9-10" />
      <path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <line x1="9" x2="9.01" y1="9" y2="9" />
      <line x1="15" x2="15.01" y1="9" y2="9" />
      <path d="M16 5h6" />
      <path d="M19 2v6" />
    </MiniSvg>
  );
}
