import type { MouseEvent } from 'react';
import { tokenizeUrlSegments } from '../lib/urlSegments';
import { openSafeExternalDetailed } from './menu/menuActions';

interface Props {
  text: string;
  onNotice?: (message: string) => void;
}

export default function PassportLinksText({ text, onNotice }: Props) {
  const segments = tokenizeUrlSegments(text);
  if (segments.length === 0) return null;

  const handleOpen = (href: string, event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    void openSafeExternalDetailed(href).then((res) => {
      if (!res.ok) onNotice?.('Не удалось открыть ссылку безопасно');
    });
  };

  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.kind === 'link') {
          return (
            <a
              key={`${idx}-${seg.href}`}
              href={seg.href}
              rel="noopener noreferrer"
              className="passport-link"
              data-testid="passport-external-link"
              onClick={(e) => handleOpen(seg.href, e)}
            >
              {seg.text}
            </a>
          );
        }
        if (seg.kind === 'blocked') {
          return (
            <span
              key={`${idx}-blk`}
              className="passport-link-blocked"
              title="Ссылка заблокирована политикой безопасности"
            >
              {seg.text}
            </span>
          );
        }
        return <span key={`${idx}-txt`}>{seg.text}</span>;
      })}
    </>
  );
}
