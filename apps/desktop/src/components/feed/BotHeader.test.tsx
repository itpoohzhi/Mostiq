import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { BotHeader } from './BotHeader';
import { resolveBotIdentity } from '../../lib/botIdentity';
import { resetAvatarHookCacheForTests } from '../../hooks/useAvatar';

/** Контракт AD-004: BotHeader получает только {name, iconUrl, showAvatar}; лишние поля человека (legacy) он обязан игнорировать. */
function botProps(extra: Record<string, unknown>): ComponentProps<typeof BotHeader> {
  return extra as unknown as ComponentProps<typeof BotHeader>;
}

const OWNER_NAME = 'Виталий Копачев';

describe('BotHeader REQ-05 (T-GUI-05.1/05.4)', () => {
  afterEach(() => {
    cleanup();
    resetAvatarHookCacheForTests();
  });

  it('в bot-header нет ФИО владельца вебхука, даже если оно передано как legacy author/userId', () => {
    render(<BotHeader {...botProps({ name: 'Proxy alerts', iconUrl: null, userId: 'owner-1', author: OWNER_NAME })} />);
    const header = screen.getByTestId('bot-header');
    expect(header.textContent).toContain('Proxy alerts');
    expect(header.textContent).not.toContain(OWNER_NAME);
    expect(header.textContent).not.toContain('Копачев');
  });

  it('бейдж BOT с aria-label="Бот"', () => {
    render(<BotHeader {...botProps({ name: 'Proxy alerts', iconUrl: null })} />);
    const badge = screen.getByTestId('bot-badge');
    expect(badge.textContent).toBe('BOT');
    expect(badge.getAttribute('aria-label')).toBe('Бот');
  });

  it('fallback-аватар — SVG-глиф без inline style, внутри нет .avatar человека', () => {
    render(<BotHeader {...botProps({ name: 'Proxy alerts', iconUrl: null, userId: 'owner-1', author: OWNER_NAME })} />);
    const header = screen.getByTestId('bot-header');
    const fallback = screen.getByTestId('bot-fallback-avatar');
    expect(fallback.hasAttribute('style')).toBe(false);
    expect(fallback.querySelector('svg') ?? fallback.closest('svg')).not.toBeNull();
    expect(header.querySelector('.avatar')).toBeNull();
    expect(header.querySelector('[data-testid="author-chip"], .author-chip')).toBeNull();
  });

  it('showAvatar=false скрывает аватар, но имя и BOT остаются', () => {
    render(<BotHeader {...botProps({ name: 'Proxy alerts', iconUrl: null, showAvatar: false })} />);
    expect(screen.queryByTestId('bot-fallback-avatar')).toBeNull();
    expect(screen.getByTestId('bot-header').textContent).toContain('Proxy alerts');
    expect(screen.getByTestId('bot-badge')).toBeTruthy();
  });
});

describe('resolveBotIdentity: is_empty_attachment (F-021)', () => {
  const base = { webhook: { is_bot: true } } as unknown as Parameters<typeof resolveBotIdentity>[0];

  it('webhook.is_empty_attachment', () => {
    const msg = { webhook: { is_bot: true, is_empty_attachment: true } } as unknown as Parameters<typeof resolveBotIdentity>[0];
    expect(resolveBotIdentity(msg).isEmptyAttachment).toBe(true);
  });

  it('верхнеуровневый is_empty_attachment', () => {
    expect(resolveBotIdentity({ ...base, is_empty_attachment: true }).isEmptyAttachment).toBe(true);
  });

  it('props.is_empty_attachment', () => {
    const msg = { ...base, props: { is_empty_attachment: true } } as unknown as Parameters<typeof resolveBotIdentity>[0];
    expect(resolveBotIdentity(msg).isEmptyAttachment).toBe(true);
  });

  it('без флага — false', () => {
    expect(resolveBotIdentity(base).isEmptyAttachment).toBe(false);
  });
});

describe('BotHeader C-31', () => {
  afterEach(() => {
    cleanup();
    resetAvatarHookCacheForTests();
    vi.unstubAllGlobals();
  });

  it('рендерит override_username и бейдж BOT, а при override_icon_url запрашивает /api/proxy-icon', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      blob: async () => new Blob(['png'], { type: 'image/png' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const origCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    const origRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: vi.fn(() => 'blob:proxy-icon-1') });
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: vi.fn() });

    try {
      const { container } = render(
        <BotHeader {...botProps({ name: 'Proxy alerts', iconUrl: 'https://grafana.local/icon.png' })} />,
      );

      expect(screen.getByTestId('bot-header').textContent).toContain('Proxy alerts');
      expect(screen.getByTestId('bot-badge').textContent).toBe('BOT');
      await waitFor(() => {
        const img = container.querySelector('img[alt="Proxy alerts"]') as HTMLImageElement | null;
        expect(img?.src).toBe('blob:proxy-icon-1');
      });
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/media/proxy-icon?url=https%3A%2F%2Fgrafana.local%2Ficon.png',
        { method: 'GET' },
      );
    } finally {
      if (origCreate) Object.defineProperty(URL, 'createObjectURL', origCreate);
      if (origRevoke) Object.defineProperty(URL, 'revokeObjectURL', origRevoke);
    }
  });
});
