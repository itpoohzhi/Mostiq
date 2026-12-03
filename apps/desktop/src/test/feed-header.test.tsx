import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ThreadHeader from '../components/ThreadHeader';
import { buildThreadMenuItems } from '../components/menu/threadMenuItems';
import { MessageBubble } from '../components/feed/MessageBubble';

const srcRoot = resolve(__dirname, '..');

function findSrcFile(dir: string, target: string): string | null {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findSrcFile(full, target);
      if (hit) return hit;
    } else if (entry.name === target) {
      return full;
    }
  }
  return null;
}

const readSrc = (name: string) => {
  const found = findSrcFile(srcRoot, name);
  if (!found) throw new Error(`Missing source file: ${name}`);
  return readFileSync(found, 'utf8');
};

const makePassport = (status: 'answered' | 'needs_reply') =>
  ({
    thread_id: 'th-42',
    threadId: 'th-42',
    title: 'Релиз v2.4',
    place: '#engineering',
    channel_name: 'engineering',
    message_count: 14,
    status,
    is_locked: true,
    locked: true,
  }) as any;

describe('T-GUI REQ-U02..REQ-U07: ThreadHeader, MessageBubble и CSS токены', () => {
  it('REQ-U02: ThreadHeader рендерит компактную строку, статус-точку/бейдж и dot-menu при rightPanelOpen=false', () => {
    const { rerender } = render(
      <ThreadHeader
        passport={makePassport('answered')}
        rightPanelOpen={false}
        onSummarize={vi.fn()}
        onOpenPassport={vi.fn()}
      />,
    );

    expect(screen.getByTestId('thread-status-dot')).toBeTruthy();
    expect(screen.queryByTestId('thread-status-badge')).toBeNull();
    expect(screen.getByText(/Релиз v2\.4/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('chat-header-dot-menu'));
    for (const id of [
      'menu-item-open-passport',
      'menu-item-ai-summary',
      'menu-item-answered',
      'menu-item-open-mm',
      'menu-item-copy-thread-id',
      'menu-item-thread-tech-details',
    ]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }

    rerender(
      <ThreadHeader
        passport={makePassport('needs_reply')}
        rightPanelOpen={false}
        onSummarize={vi.fn()}
        onOpenPassport={vi.fn()}
      />,
    );
    expect(screen.getByTestId('thread-status-badge')).toBeTruthy();

    const menuCss = readSrc('menu.css');
    expect(menuCss).toMatch(/\.thread-head__dot-trigger[^{]*\{[^}]*opacity:\s*1\b/s);
  });

  it('REQ-U03..U05: MessageBubble при groupPosition="middle" и replyQuote ставит header до цитаты', () => {
    const { container } = render(
      <MessageBubble
        message={{
          id: 'msg-2',
          author: 'Alice',
          text: 'Подтверждаю деплой',
          ts: 1733229240000,
        }}
        groupPosition="middle"
        replyQuote={{
          targetId: 'msg-1',
          author: 'Bob',
          excerpt: 'Проверь миграции',
          missing: false,
        }}
        actionsSlot={<button type="button" data-testid="msg-action-btn">Reply</button>}
      />,
    );

    const header = container.querySelector('header.message-header') as HTMLElement;
    const quote = screen.getByTestId('reply-quote');
    expect(header).toBeTruthy();
    expect(header.compareDocumentPosition(quote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const ident = container.querySelector('.message-ident') as HTMLElement;
    expect(ident).toBeTruthy();
    expect(ident.textContent?.trim()).toBe('');
    expect(ident.querySelector('[data-testid="msg-continuation-author"]')).toBeNull();

    const metaRight = container.querySelector('.message-meta-right') as HTMLElement;
    expect(metaRight.querySelector('[data-testid="msg-action-btn"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="message-footer"] time')).toBeTruthy();
    expect(container.querySelector('.message-body-wrap--quoted')).toBeTruthy();
  });

  it('REQ-U06..U07: статическая проверка CSS и useFeedVirtualizer.ts без hardcoded цветов', () => {
    const bubblesCss = readSrc('bubbles.css');
    const stylesCss = readSrc('styles.css');
    const menuCss = readSrc('menu.css');
    const tokensCss = readSrc('tokens.css');
    const virtualizerTs = readSrc('useFeedVirtualizer.ts');

    const allCss = `${bubblesCss}\n${stylesCss}\n${tokensCss}`;
    expect(allCss).toContain('width: min(100%, var(--bubble-max-w))');
    expect(allCss).toContain('justify-content: space-between');
    expect(tokensCss).toContain('--quote-accent');
    expect(tokensCss).toContain('--message-divider');
    expect(virtualizerTs).toContain('data-theme');
    expect(virtualizerTs).toContain('data-sidebar');

    for (const css of [bubblesCss, stylesCss, menuCss]) {
      const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(stripped.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toHaveLength(0);
      expect(stripped.match(/rgba?\(/gi) ?? []).toHaveLength(0);
    }
  });

  it('REQ-U02/LLM: ai-summary в DotMenu задизейблен при llmAvailable=false или enriching=true и не вызывает onSummarize', () => {
    const onSummarize = vi.fn();
    const disabledItems = buildThreadMenuItems({
      threadId: 'th-42',
      llmAvailable: false,
      llmStatusReason: 'Нет API-ключа',
      onSummarize,
    });
    const item = disabledItems.find((e) => e.id === 'ai-summary');
    expect(item && !('kind' in item && item.kind === 'separator')).toBe(true);
    if (item && 'disabled' in item) {
      expect(item.disabled).toBe(true);
      expect(item.ariaDisabled).toBe(true);
      expect(item.reason).toContain('Нет API-ключа');
      item.onSelect?.();
      expect(onSummarize).not.toHaveBeenCalled();
    }
    const enrichingItem = buildThreadMenuItems({ threadId: 'th-42', llmAvailable: true, enriching: true, onSummarize })
      .find((e) => e.id === 'ai-summary');
    if (enrichingItem && 'disabled' in enrichingItem) {
      expect(enrichingItem.disabled).toBe(true);
      enrichingItem.onSelect?.();
      expect(onSummarize).not.toHaveBeenCalled();
    }
  });
});
