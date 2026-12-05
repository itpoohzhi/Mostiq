// W3-C (REQ-01..REQ-04, REQ-07): «Каналы» №1 + «Треды» в NavTabs, время в TopicRowItem,
// dropdown тем с [data-theme-preview]; смоук @Андрей Пронин + email/code; 0 fetch к MM, 0 вложенных <button>.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import uiPresets from '../../../../packages/mostiq-core/src/ui-presets.json';
import { TABS, type DirectoryUser, type MentionInteraction, type ThreadSummary } from '../api/types';
import NavTabs from '../components/nav/NavTabs';
import { TopicRowItem } from '../components/nav/ChannelRows';
import { MessageBody } from '../components/feed/MessageBody';
import { ThemeSelect } from '../components/settings/ThemePresetGrid';

const fetchSpy = vi.fn();
const topic = (ts?: number): ThreadSummary => ({ id: 't1', title: 'Обсуждение релиза', last_post_at: ts });
const pad2 = (n: number): string => String(n).padStart(2, '0');

beforeEach(() => { vi.stubGlobal('fetch', fetchSpy); });
afterEach(() => { vi.unstubAllGlobals(); fetchSpy.mockClear(); });

function renderTopic(ts?: number) {
  const view = render(<TopicRowItem topic={topic(ts)} selected={false} onSelect={vi.fn()} />);
  return { ...view, time: view.container.querySelector('time.topic-time') };
}

describe('NavTabs: «Каналы» на 1-м месте, «Треды» и «Поиск» (AD-002/AD-007)', () => {
  it('порядок: Каналы №0 -> TABS c «Треды» -> Поиск; клики и roving-клавиши строго локальные', () => {
    const onChange = vi.fn();
    const onToggle = vi.fn();
    const onSearch = vi.fn();
    const { container } = render(
      <NavTabs value="threads" onOpenFeed={vi.fn()} onChange={onChange} onToggleChannels={onToggle} onOpenSearch={onSearch} />,
    );
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Лента', 'Каналы', ...TABS.map((t) => t.label), 'Поиск']);
    expect(tabs[0].getAttribute('data-testid')).toBe('nav-tab-feed');
    const threadsTab = screen.getByTestId('nav-tab-threads');
    expect(threadsTab.textContent).toBe('Треды');
    expect(threadsTab.getAttribute('aria-selected')).toBe('true');
    expect(tabs[tabs.length - 1].getAttribute('data-testid')).toBe('nav-tab-search');
    fireEvent.click(threadsTab);
    expect(onChange).toHaveBeenCalledWith('threads');
    fireEvent.click(tabs[1]);
    expect(onToggle).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(tabs[1], { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith('needs_reply');
    expect(container.querySelectorAll('button button')).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('TopicRowItem: время последнего сообщения (AD-003)', () => {
  it('сегодня -> HH:MM (мс и секунды), текущий год -> ДД.ММ, прошлые годы -> ДД.ММ.ГГ', () => {
    const today = new Date();
    today.setHours(9, 5, 0, 0);
    const ms = renderTopic(today.getTime());
    expect(ms.time?.textContent).toBe('09:05');
    expect(ms.time?.getAttribute('datetime')).toBe(today.toISOString());
    expect(renderTopic(Math.floor(today.getTime() / 1000)).time?.textContent).toBe('09:05');
    const thisYear = new Date(today.getFullYear(), (today.getMonth() + 6) % 12, 15, 12, 0, 0);
    expect(renderTopic(thisYear.getTime()).time?.textContent).toBe(`15.${pad2(thisYear.getMonth() + 1)}`);
    expect(renderTopic(new Date(2023, 4, 17, 8, 30).getTime()).time?.textContent).toBe('17.05.23');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('без last_post_at <time> не рендерится; вложенных <button> нет даже с rightActionSlot', () => {
    expect(renderTopic(undefined).time).toBeNull();
    expect(renderTopic(0).time).toBeNull();
    const slot = render(
      <TopicRowItem topic={topic(1)} selected onSelect={vi.fn()} rightActionSlot={<button type="button">⋯</button>} />,
    );
    expect(slot.container.querySelectorAll('button button')).toHaveLength(0);
    expect(slot.container.querySelectorAll('.rail-row__open button')).toHaveLength(0);
    expect(slot.container.querySelectorAll('.rail-row__actions > button')).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('ThemeSelect: dropdown тем в цветах своей темы (AD-004)', () => {
  it('клик по триггеру открывает [role=option][data-theme-preview] без вложенных button', () => {
    const onChange = vi.fn();
    const { container } = render(<ThemeSelect value="mattermost-denim" onChange={onChange} />);
    const trigger = screen.getByTestId('theme-select-trigger');
    expect(trigger.getAttribute('data-theme-preview')).toBe('mattermost-denim');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelectorAll('[role="option"][data-theme-preview]')).toHaveLength(0);
    fireEvent.click(trigger);
    const options = Array.from(document.querySelectorAll('[role="option"][data-theme-preview]'));
    expect(options.map((el) => el.getAttribute('data-theme-preview'))).toEqual(uiPresets.presets.map((p) => p.id));
    for (const el of options) {
      expect(el.tagName).toBe('LI');
      expect(el.querySelector('button')).toBeNull();
    }
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelectorAll('button button')).toHaveLength(0);
    fireEvent.click(screen.getByTestId('theme-option-telegram-classic'));
    expect(onChange).toHaveBeenCalledWith('telegram-classic');
    expect(document.querySelectorAll('[role="option"][data-theme-preview]')).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('смоук @упоминаний: омонимы, email, code, 0 fetch к MM (AD-005)', () => {
  it('@Андрей Пронин кликабелен внутри p.message-text; email и code не токенизируются', () => {
    const users: DirectoryUser[] = [
      { id: 'u1', username: 'a.pronin', display_name: 'Андрей Пронин' },
      { id: 'u2', username: 'andrey.pronin', display_name: 'Андрей Пронин' },
    ];
    const context: MentionInteraction = { users, onSearchMention: vi.fn() };
    const text = '@Андрей Пронин, ops@company.ru\n```\n@andrey.pronin\n```';
    const { container } = render(<MessageBody text={text} mentionContext={context} />);
    const chip = screen.getByTestId('mention-chip');
    expect(chip.textContent).toBe('@Андрей Пронин');
    expect(chip.closest('p.message-text')).not.toBeNull();
    expect(chip.parentElement?.closest('button')).toBeNull();
    expect(container.textContent).toContain('ops@company.ru');
    expect(container.querySelector('pre.msg-code code')?.textContent).toBe('@andrey.pronin');
    expect(document.querySelectorAll('button button')).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
