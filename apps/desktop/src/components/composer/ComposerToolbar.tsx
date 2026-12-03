import { useState } from 'react';
import { EmojiPicker } from '../emoji/EmojiPicker';
import type { MarkdownFormatAction } from './markdownActions';
import './composer.css';

interface ToolBtn {
  action: MarkdownFormatAction;
  label: string;
  glyph: string;
  title: string;
}

const TOOLS: readonly ToolBtn[] = [
  { action: 'bold', label: 'Жирный', glyph: 'B', title: 'Жирный (Ctrl/Cmd+B)' },
  { action: 'italic', label: 'Курсив', glyph: 'I', title: 'Курсив (Ctrl/Cmd+I)' },
  { action: 'strike', label: 'Зачёркнутый', glyph: 'S', title: 'Зачёркнутый' },
  { action: 'code', label: 'Код', glyph: '<>', title: 'Встроенный код (Ctrl/Cmd+E)' },
  { action: 'codeblock', label: 'Блок кода', glyph: '{}', title: 'Блок кода (Ctrl/Cmd+Shift+K)' },
  { action: 'list', label: 'Список', glyph: '•', title: 'Маркированный список (Ctrl/Cmd+Shift+L)' },
  { action: 'ordered_list', label: 'Нумерованный список', glyph: '1.', title: 'Нумерованный список' },
  { action: 'quote', label: 'Цитата', glyph: '”', title: 'Цитата (Ctrl/Cmd+Shift+Q)' },
];

export interface ComposerToolbarProps {
  disabled?: boolean;
  linkOpen: boolean;
  emojiOpen: boolean;
  onFormat: (action: MarkdownFormatAction) => void;
  onToggleLink: () => void;
  onInsertLink: (label: string, url: string) => boolean;
  onToggleEmoji: () => void;
  onInsertEmoji: (char: string) => void;
  onClosePopovers: () => void;
}

export function ComposerToolbar({
  disabled = false,
  linkOpen,
  emojiOpen,
  onFormat,
  onToggleLink,
  onInsertLink,
  onToggleEmoji,
  onInsertEmoji,
  onClosePopovers,
}: ComposerToolbarProps) {
  const [linkLabel, setLinkLabel] = useState('');
  const [linkUrl, setLinkUrl] = useState('');
  const [linkErr, setLinkErr] = useState('');

  const handleApplyLink = () => {
    const ok = onInsertLink(linkLabel, linkUrl);
    if (!ok) {
      setLinkErr('Укажите URL с http:// или https://');
      return;
    }
    setLinkLabel('');
    setLinkUrl('');
    setLinkErr('');
    onClosePopovers();
  };

  return (
    <div className="composer-toolbar-wrap">
      <div className="composer-toolbar" role="toolbar" aria-label="Форматирование сообщения">
        {TOOLS.map((t) => (
          <button
            key={t.action}
            type="button"
            className="composer-tool-btn"
            data-testid={`composer-tool-${t.action}`}
            aria-label={t.label}
            title={t.title}
            disabled={disabled}
            onClick={() => onFormat(t.action)}
          >
            <span aria-hidden="true">{t.glyph}</span>
          </button>
        ))}
        <button
          type="button"
          className="composer-tool-btn"
          data-testid="composer-tool-link"
          aria-label="Ссылка"
          aria-expanded={linkOpen}
          title="Вставить ссылку (Ctrl/Cmd+K)"
          disabled={disabled}
          onClick={onToggleLink}
        >
          <span aria-hidden="true">🔗</span>
        </button>
        <button
          type="button"
          className="composer-tool-btn"
          data-testid="composer-tool-emoji"
          aria-label="Эмодзи"
          aria-expanded={emojiOpen}
          title="Вставить эмодзи"
          disabled={disabled}
          onClick={onToggleEmoji}
        >
          <span aria-hidden="true">😊</span>
        </button>
      </div>
      {linkOpen && (
        <div className="composer-link-popover" data-testid="composer-link-popover">
          <input
            type="text"
            aria-label="Текст ссылки"
            placeholder="Текст ссылки"
            value={linkLabel}
            onChange={(e) => setLinkLabel(e.target.value)}
          />
          <input
            type="url"
            aria-label="URL ссылки"
            placeholder="https://example.com"
            value={linkUrl}
            onChange={(e) => { setLinkUrl(e.target.value); setLinkErr(''); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); handleApplyLink(); }
              if (e.key === 'Escape') { e.preventDefault(); onClosePopovers(); }
            }}
          />
          <button type="button" className="btn-secondary" data-testid="composer-link-apply" onClick={handleApplyLink}>Вставить</button>
          <button type="button" className="btn-secondary" onClick={onClosePopovers}>Отмена</button>
          {linkErr && <span className="composer-hint" role="alert">{linkErr}</span>}
        </div>
      )}
      {emojiOpen && (
        <EmojiPicker
          onSelect={(rec) => {
            onInsertEmoji(rec.char);
            onClosePopovers();
          }}
          onClose={onClosePopovers}
        />
      )}
    </div>
  );
}
