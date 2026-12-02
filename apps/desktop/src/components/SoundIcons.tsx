// W2-05 (AD-005, REQ-02): мини-иконки звука топика (lucide volume-2 / volume-x),
// наследуют currentColor; SVG инлайном, т.к. icons.tsx почти у потолка 150 LOC.
import type { ReactNode } from 'react';
import type { IconProps } from './icons';

function SoundSvg({
  size = 16,
  className,
  'aria-hidden': ariaHidden,
  'aria-label': ariaLabel,
  title,
  children,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden={ariaHidden ?? (ariaLabel ? undefined : true)}
      aria-label={ariaLabel}
      role={ariaLabel ? 'img' : undefined}
    >
      {title ? <title>{title}</title> : null}
      {children}
    </svg>
  );
}

const SPEAKER_PATH = 'M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z';

export function VolumeIcon(props: IconProps) {
  return (
    <SoundSvg {...props}>
      <path d={SPEAKER_PATH} />
      <path d="M16 9a5 5 0 0 1 0 6" />
      <path d="M19.364 18.364a9 9 0 0 0 0-12.728" />
    </SoundSvg>
  );
}

export function VolumeOffIcon(props: IconProps) {
  return (
    <SoundSvg {...props}>
      <path d={SPEAKER_PATH} />
      <line x1="22" x2="16" y1="9" y2="15" />
      <line x1="16" x2="22" y1="9" y2="15" />
    </SoundSvg>
  );
}
