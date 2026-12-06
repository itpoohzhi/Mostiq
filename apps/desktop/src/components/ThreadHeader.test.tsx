import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ExtendedPassport } from '../api';
import ThreadHeader from './ThreadHeader';

const makePassport = (): ExtendedPassport & { last_post_at?: number } => ({
  thread_id: 'th-1',
  title: 'Привет, коллеги! Обсуждаем стабилизацию релиза и дальнейший план развертывания сервиса',
  title_locked: 0,
  title_source: 'auto',
  status: 'needs_reply',
  channel_id: 'ch-infra',
  channel_name: 'cloud-infra',
  is_dm: false,
  posts_count: 7,
  last_post_at: 1700000000000,
  gist: '',
  pains: [],
});

describe('ThreadHeader informative metadata', () => {
  it('normalizes the subject and renders place, source, activity and count', () => {
    const onOpenChannel = vi.fn();
    render(<ThreadHeader passport={makePassport()} onOpenPassport={vi.fn()} onOpenChannel={onOpenChannel} scrolled />);
    const header = screen.getByTestId('slim-thread-header');
    const title = screen.getByTestId('thread-header-title');
    expect(header.getAttribute('data-scrolled')).toBe('true');
    // UX-v20: шапка показывает до 160 символов (2 строки), приветствие срезается.
    expect(title.textContent).toBe('Обсуждаем стабилизацию релиза и дальнейший план развертывания сервиса');
    expect(title.textContent!.length).toBeLessThanOrEqual(160);
    expect(title.getAttribute('title')).toContain('Обсуждаем стабилизацию');
    expect(title.getAttribute('title')).not.toContain('Привет');
    const place = screen.getByTestId('thread-header-place');
    expect(place.tagName).toBe('BUTTON');
    expect(place.textContent).toBe('# cloud-infra');
    fireEvent.click(place);
    expect(onOpenChannel).toHaveBeenCalledWith('ch-infra');
    expect(screen.getByTestId('thread-header-source').textContent).toBe('auto');
    expect(screen.getByTestId('thread-header-activity')).toBeTruthy();
    expect(screen.getByTestId('thread-header-count').textContent).toBe('• 7 сообщ.');
    expect(screen.getByTestId('thread-status-badge')).toBeTruthy();
  });

  it('uses a non-clickable place badge and preserves alert/mute badges', () => {
    const passport = { ...makePassport(), title_locked: 1, last_post_at: 0 };
    render(<ThreadHeader passport={passport} onOpenPassport={vi.fn()} isAlert isMuted />);
    expect(screen.getByTestId('thread-header-place').tagName).toBe('SPAN');
    expect(screen.getByTestId('thread-header-source').textContent).toBe('зафиксирован');
    expect(screen.queryByTestId('thread-header-activity')).toBeNull();
    expect(screen.getByTestId('thread-header-alert-badge')).toBeTruthy();
    expect(screen.getByTestId('thread-header-mute-badge')).toBeTruthy();
  });
});
