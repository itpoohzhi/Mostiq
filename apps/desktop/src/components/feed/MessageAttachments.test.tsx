import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MessageAttachments } from './MessageAttachments';

// Иконка футера идёт только через useProxyIcon (loopback proxy-icon или blob:).
const proxyIconState = vi.hoisted(() => ({ url: null as string | null }));
vi.mock('../../hooks/useAvatar', () => ({
  useProxyIcon: () => ({ url: proxyIconState.url, loading: false, error: false }),
}));

const MUTE_LABEL = '🔕 Замьютить алерт на 2 часа';
const MUTE_URL = 'https://grafana.eye.salute.ru/alerting/silence/new?matcher=reason%3D[no value]&matcher=wa_tenant%3Dx';

describe('MessageAttachments C-31', () => {
  afterEach(() => {
    cleanup();
    proxyIconState.url = null;
  });

  it('рендерит карточки вложений с цветной полосой, полями, ссылкой и футером', () => {
    render(
      <MessageAttachments
        attachments={[
          {
            color: 'danger',
            pretext: 'Внимание: алерт',
            title: '[FIRING] WebAccessLLMUpstreamRateLimitSpike',
            title_link: 'https://grafana.example/d/1',
            text: 'Доля ошибок **429/403** превысила порог.',
            fields: [
              { title: 'Сервис', value: 'webaccess', short: true },
              { title: 'Подробности', value: 'См. дашборд', short: false },
            ],
            footer: 'Grafana v13.1.0',
          },
        ]}
      />,
    );

    const card = screen.getByTestId('message-attachment');
    expect(card.getAttribute('style') ?? '').toContain('--att-danger');
    expect(screen.getByRole('link', { name: '[FIRING] WebAccessLLMUpstreamRateLimitSpike' }).getAttribute('href')).toBe('https://grafana.example/d/1');
    expect(card.textContent).toContain('Сервис');
    expect(card.textContent).toContain('webaccess');
    expect(screen.getByTestId('attachment-footer').textContent).toContain('Grafana v13.1.0');
  });

  it('возвращает null при пустом списке вложений', () => {
    const { container } = render(<MessageAttachments attachments={[]} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('MessageAttachments REQ-04: --att-color', () => {
  afterEach(cleanup);

  it('выставляет CSS-переменную --att-color и не использует border-left-color', () => {
    render(<MessageAttachments attachments={[{ color: 'danger', title: 'T' }]} />);
    const style = screen.getByTestId('message-attachment').getAttribute('style') ?? '';
    expect(style).toContain('--att-color');
    expect(style).not.toContain('border-left-color');
  });

  it.each([
    ['good', '--att-good'],
    ['warning', '--att-warning'],
    ['danger', '--att-danger'],
    ['', '--att-default'],
    ['not-a-color', '--att-default'],
  ])('цвет %j резолвится в токен %s', (color, token) => {
    render(<MessageAttachments attachments={[{ color, title: 'T' }]} />);
    const style = screen.getByTestId('message-attachment').getAttribute('style') ?? '';
    expect(style).toContain('--att-color');
    expect(style).toContain(token);
  });

  it('валидный #hex из payload передаётся как есть', () => {
    render(<MessageAttachments attachments={[{ color: '#ff8800', title: 'T' }]} />);
    const style = screen.getByTestId('message-attachment').getAttribute('style') ?? '';
    expect(style).toContain('--att-color');
    expect(style.toLowerCase()).toContain('#ff8800');
  });

  it('фолбэки-литералы цвета не просачиваются в style (0 #hex при токенных цветах)', () => {
    render(<MessageAttachments attachments={[{ color: 'warning', title: 'T' }]} />);
    const style = screen.getByTestId('message-attachment').getAttribute('style') ?? '';
    expect(style).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});

describe('MessageAttachments REQ-04: ссылка с [no value] через MessageBody → MarkdownBlocks (OPEN-06)', () => {
  afterEach(cleanup);

  it('даёт ровно один <a> с label и не показывает сырой URL (seq 10863)', () => {
    render(
      <MessageAttachments
        attachments={[
          {
            color: 'danger',
            title: '[FIRING] WebAccessLLMUpstreamRateLimitSpike',
            text: `Проверить распределение. [${MUTE_LABEL}](${MUTE_URL})`,
          },
        ]}
      />,
    );
    const card = screen.getByTestId('message-attachment');
    const anchors = Array.from(card.querySelectorAll('a'));
    expect(anchors).toHaveLength(1);
    expect(anchors[0].textContent).toBe(MUTE_LABEL);
    expect(card.textContent).not.toContain('https://grafana');
  });

  it('href закодирован: нет пробела и квадратных скобок', () => {
    render(<MessageAttachments attachments={[{ color: 'danger', text: `[${MUTE_LABEL}](${MUTE_URL})` }]} />);
    const anchor = screen.getByTestId('message-attachment').querySelector('a');
    expect(anchor).not.toBeNull();
    const href = anchor?.getAttribute('href') ?? '';
    expect(href).toContain('%5Bno%20value%5D');
    expect(href).not.toMatch(/[ [\]]/);
  });
});

describe('MessageAttachments REQ-04: иконка футера', () => {
  afterEach(() => {
    cleanup();
    proxyIconState.url = null;
  });

  it('img.msg-attachment__footer-icon имеет width=16 height=16 и src только proxy/blob', () => {
    proxyIconState.url = 'blob:http://localhost/icon-1';
    render(<MessageAttachments attachments={[{ color: 'good', title: 'T', footer: 'Grafana v13.1.0', footer_icon: 'https://grafana.example/icon.png' }]} />);
    const img = screen.getByTestId('message-attachment').querySelector('img.msg-attachment__footer-icon');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('width')).toBe('16');
    expect(img?.getAttribute('height')).toBe('16');
    expect(img?.getAttribute('src') ?? '').toMatch(/^(blob:|\/api\/media\/proxy-icon)/);
  });

  it('при отсутствии proxy-url иконка не рендерится, внешний http-src невозможен', () => {
    proxyIconState.url = null;
    const { container } = render(
      <MessageAttachments attachments={[{ color: 'good', title: 'T', footer: 'Grafana', footer_icon: 'https://grafana.example/icon.png' }]} />,
    );
    expect(container.querySelector('img.msg-attachment__footer-icon')).toBeNull();
    expect(container.querySelector('img[src^="http"]')).toBeNull();
  });
});

describe('MessageAttachments REQ-04: пустое вложение', () => {
  afterEach(cleanup);

  it('вложение без title/text/fields/footer/pretext/fallback не рендерит карточку', () => {
    render(<MessageAttachments attachments={[{ color: 'danger' }]} />);
    expect(screen.queryAllByTestId('message-attachment')).toHaveLength(0);
  });

  it('пустая карточка не рендерится, соседняя непустая остаётся', () => {
    render(<MessageAttachments attachments={[{ color: 'good' }, { color: 'danger', title: 'Живое' }]} />);
    expect(screen.queryAllByTestId('message-attachment')).toHaveLength(1);
    expect(screen.getByTestId('message-attachment').textContent).toContain('Живое');
  });

  it('вложение только с fallback остаётся видимым', () => {
    render(<MessageAttachments attachments={[{ color: 'good', fallback: 'Запасной текст' } as never]} />);
    expect(screen.getAllByTestId('message-attachment')).toHaveLength(1);
  });
});

describe('MessageAttachments REQ-04: fields short/full', () => {
  afterEach(cleanup);

  it('short-поле получает --short, остальные --full', () => {
    const { container } = render(
      <MessageAttachments
        attachments={[
          {
            color: 'good',
            fields: [
              { title: 'A', value: '1', short: true },
              { title: 'B', value: '2', short: true },
              { title: 'C', value: '3', short: false },
            ],
          },
        ]}
      />,
    );
    expect(container.querySelectorAll('.msg-attachment__field--short')).toHaveLength(2);
    expect(container.querySelectorAll('.msg-attachment__field--full')).toHaveLength(1);
  });
});
