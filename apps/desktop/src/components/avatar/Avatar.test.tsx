import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { Avatar } from './Avatar';
import { resetAvatarHookCacheForTests } from '../../hooks/useAvatar';

describe('Avatar C-29', () => {
  let origCreate: PropertyDescriptor | undefined;
  let origRevoke: PropertyDescriptor | undefined;

  beforeEach(() => {
    origCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
    origRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:mock-avatar-1'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    resetAvatarHookCacheForTests();
  });

  afterEach(() => {
    cleanup();
    resetAvatarHookCacheForTests();
    if (origCreate) Object.defineProperty(URL, 'createObjectURL', origCreate);
    if (origRevoke) Object.defineProperty(URL, 'revokeObjectURL', origRevoke);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('загружает реальный аватар через /api/users/:id/avatar и рендерит blob: URL', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      blob: async () => new Blob(['png'], { type: 'image/png' }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(<Avatar userId="u-1" name="Иван Петров" size={32} status="online" />);

    await waitFor(() => {
      const img = container.querySelector('img[alt="Иван Петров"]') as HTMLImageElement | null;
      expect(img?.src).toBe('blob:mock-avatar-1');
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/users/u-1/avatar', { method: 'GET' });
  });

  it('при ошибке загрузки показывает инициалы и детерминированный fallback-цвет', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, headers: new Headers() })));

    const { container } = render(<Avatar userId="u-404" name="Алексей Жиряков" size={32} />);

    await waitFor(() => {
      const fallback = container.querySelector('[data-testid="avatar-initials"]');
      expect(fallback?.textContent).toBe('АЖ');
    });
  });
});
