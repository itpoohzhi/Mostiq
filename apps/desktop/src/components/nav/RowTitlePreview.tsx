import type { CSSProperties, ReactNode } from 'react';
import { CompactMarkdown } from '../feed/CompactMarkdown';

export const ROW_PREVIEW_STYLE: Record<1 | 2, CSSProperties> = {
  1: { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: 1.35 },
  2: { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', whiteSpace: 'normal', lineHeight: 1.35 },
};

export interface RowTitlePreviewProps {
  title: string;
  avatar?: ReactNode;
  preview?: string;
  previewLines: 0 | 1 | 2;
  previewClassName?: string;
}

/** Заголовок и превью строки навигации с безопасным Markdown/эмодзи без вложенных кнопок. */
export function RowTitlePreview({
  title, avatar,
  preview,
  previewLines,
  previewClassName = 'thread-preview',
}: RowTitlePreviewProps) {
  return (
    <>
      <span className="thread-title" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
        {avatar}
        <CompactMarkdown text={title} interactive={false} />
      </span>
      {previewLines > 0 && preview ? (
        <span
          className={previewClassName}
          data-preview-lines={previewLines}
          style={previewLines === 2 ? ROW_PREVIEW_STYLE[2] : ROW_PREVIEW_STYLE[1]}
        >
          <CompactMarkdown text={preview} interactive={false} />
        </span>
      ) : null}
    </>
  );
}
