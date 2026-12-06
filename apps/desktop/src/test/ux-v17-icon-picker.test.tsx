// UX v17: храповик брендинга BRAND-NO-ULTRA и широкий пикер моделей LLM (портал + fixed).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
// @ts-ignore — общий ESM-модуль гейта без деклараций типов.
import {
  APPROVED_DOCK_ICON_SHA256, APPROVED_TOPBAR_LOGO_SHA256, LEGACY_DOCK_ICON_SHA256, LEGACY_ULTRA_LOGO_SHA256,
  checkBrandAssets,
} from '../../../../scripts/lib/brand-invariants.mjs';
import IceChatComposer from '../components/chat/IceChatComposer';

const LONG_ID = 'web-access/deepseek/deepseek-v4.1-flash-1017';
const SHORT_ID = 'gigachat/GigaChat-2-Max';
const MODELS = [
  { id: LONG_ID, name: LONG_ID },
  { id: SHORT_ID, name: 'GigaChat 2 Max' },
  { id: 'web-access/openai/gpt-5.1-codex-max-preview', name: 'web-access/openai/gpt-5.1-codex-max-preview' },
];

const api = vi.hoisted(() => ({ fetchLlmModels: vi.fn(), fetchLlmSettings: vi.fn(), updateLlmSettings: vi.fn() }));

vi.mock('../api/settings', () => ({
  fetchLlmModels: api.fetchLlmModels,
  fetchLlmSettings: api.fetchLlmSettings,
  updateLlmSettings: api.updateLlmSettings,
}));

const temps: string[] = [];
const initialViewport = { width: window.innerWidth, height: window.innerHeight };

function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(dir, 'AGENTS.md')) && existsSync(join(dir, 'scripts', 'check-invariants.mjs'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('repo root not found');
}

// Минимальный PNG: гейт читает только сигнатуру и IHDR, CRC вспомогательных чанков не важен.
function png(width: number, height: number, colorType = 6, bitDepth = 8, salt = 'mostiq'): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(width, 8);
  ihdr.writeUInt32BE(height, 12);
  ihdr[16] = bitDepth;
  ihdr[17] = colorType;
  const text = Buffer.alloc(12 + salt.length);
  text.writeUInt32BE(salt.length, 0);
  text.write('tEXt', 4, 'ascii');
  text.write(salt, 8, 'utf8');
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    ihdr, text, Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]),
  ]);
}

function makeRoot(logo: Buffer): string {
  const root = mkdtempSync(join(tmpdir(), 'mostiq-brand-'));
  temps.push(root);
  const files: Array<[string, Buffer | string]> = [
    ['apps/desktop/src/assets/giga-mostiq-logo.png', logo],
    ['apps/desktop/electron/assets/app-icon.png', png(512, 512, 6, 8, 'dock')],
    ['apps/desktop/src/components/TopBar.tsx', "import logo from '../assets/giga-mostiq-logo.png';\n"],
  ];
  for (const [rel, data] of files) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, data);
  }
  return root;
}

function setViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true, writable: true });
}

function mockRect(el: Element, rect: Partial<DOMRect>): void {
  const base = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ ...base, ...rect } as DOMRect);
}

function renderComposer() {
  return render(
    <IceChatComposer
      draft="" onDraftChange={() => {}} onSubmit={() => {}} onClear={() => {}} onCompact={() => {}}
      llmAvailable llmBlocked={false} busy={false} thinking={false}
    />,
  );
}

async function openModelMenu(): Promise<HTMLElement> {
  renderComposer();
  await waitFor(() => expect((screen.getByTestId('chat-model-selector') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByTestId('chat-model-selector'));
  return screen.getByTestId('chat-model-menu') as HTMLElement;
}

beforeEach(() => {
  api.fetchLlmModels.mockResolvedValue({ models: MODELS, default_model: LONG_ID, recommended_model: LONG_ID });
  api.fetchLlmSettings.mockResolvedValue({ model: LONG_ID });
  api.updateLlmSettings.mockImplementation(async (patch: { model: string }) => ({ model: patch.model }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  setViewport(initialViewport.width, initialViewport.height);
  while (temps.length) rmSync(temps.pop() as string, { recursive: true, force: true });
});

describe('BRAND-NO-ULTRA: checkBrandAssets', () => {
  it('реальные ассеты репозитория проходят гейт', () => {
    expect(checkBrandAssets(repoRoot())).toEqual([]);
  });

  it('утверждённые sha256 зафиксированы и не равны legacy', () => {
    const root = repoRoot();
    const logo = createHash('sha256').update(readFileSync(join(root, 'apps/desktop/src/assets/giga-mostiq-logo.png'))).digest('hex');
    const dock = createHash('sha256').update(readFileSync(join(root, 'apps/desktop/electron/assets/app-icon.png'))).digest('hex');
    expect(logo).toBe(APPROVED_TOPBAR_LOGO_SHA256);
    expect(dock).toBe(APPROVED_DOCK_ICON_SHA256);
    expect(logo).not.toBe(LEGACY_ULTRA_LOGO_SHA256);
    expect(dock).not.toBe(LEGACY_DOCK_ICON_SHA256);
  });

  it('legacy-хеш из deny-list отклоняется', () => {
    const logo = png(256, 256, 6, 8, 'legacy-ultra');
    const root = makeRoot(logo);
    const hash = createHash('sha256').update(logo).digest('hex');
    const fails: string[] = checkBrandAssets(root, { skipExpectedHash: true, denyHashes: [hash] });
    expect(fails.some((f) => f.includes('deny-list'))).toBe(true);
  });

  it('размер 1650x818 отклоняется', () => {
    const fails: string[] = checkBrandAssets(makeRoot(png(1650, 818)), { skipExpectedHash: true });
    expect(fails.some((f) => f.includes('size mismatch'))).toBe(true);
  });

  it('non-RGBA (colorType 2) отклоняется', () => {
    const fails: string[] = checkBrandAssets(makeRoot(png(256, 256, 2)), { skipExpectedHash: true });
    expect(fails.some((f) => f.includes('RGBA'))).toBe(true);
  });

  it('несовпадение утверждённого sha256 отклоняется', () => {
    const fails: string[] = checkBrandAssets(makeRoot(png(256, 256)));
    expect(fails.some((f) => f.includes('sha256 mismatch'))).toBe(true);
  });
});

describe('UX v17: пикер моделей LLM', () => {
  it('не режет длинный хвост имени модели и держит полный id в title', async () => {
    await openModelMenu();
    const btn = screen.getByTestId('chat-model-selector');
    expect(btn.textContent).toContain('deepseek-v4.1-flash-1017');
    expect(btn.textContent).not.toContain('…');
    expect(btn.getAttribute('title')).toBe(LONG_ID);
  });

  it('рендерит меню порталом в document.body вне дока', async () => {
    const menu = await openModelMenu();
    expect(menu.parentElement).toBe(document.body);
    expect(document.querySelector('.ice-composer-dock')?.contains(menu)).toBe(false);
    expect(menu.getAttribute('role')).toBe('listbox');
    expect(menu.querySelectorAll('[role="option"]').length).toBe(MODELS.length);
  });

  it('выбор пункта в портале отправляет PATCH /settings/llm', async () => {
    await openModelMenu();
    fireEvent.click(screen.getByTestId(`chat-model-option-${SHORT_ID}`));
    await waitFor(() => expect(api.updateLlmSettings).toHaveBeenCalledWith({ model: SHORT_ID }));
    await waitFor(() => expect(screen.queryByTestId('chat-model-menu')).toBeNull());
  });

  it('Escape закрывает меню моделей', async () => {
    await openModelMenu();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('chat-model-menu')).toBeNull());
  });

  it('клик внутри портала не закрывает меню, клик снаружи закрывает', async () => {
    const menu = await openModelMenu();
    fireEvent.pointerDown(menu);
    expect(screen.queryByTestId('chat-model-menu')).not.toBeNull();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByTestId('chat-model-menu')).toBeNull());
  });

  for (const vw of [360, 1280]) {
    it(`поповер укладывается в viewport ${vw}px`, async () => {
      setViewport(vw, 860);
      renderComposer();
      await waitFor(() => expect((screen.getByTestId('chat-model-selector') as HTMLButtonElement).disabled).toBe(false));
      const btn = screen.getByTestId('chat-model-selector');
      mockRect(document.querySelector('.ice-composer') as Element, { left: 12, right: vw - 12, width: vw - 24, top: 640, bottom: 760, height: 120 });
      mockRect(btn, { left: 40, right: 220, width: 180, top: 700, bottom: 728, height: 28 });
      fireEvent.click(btn);
      const menu = screen.getByTestId('chat-model-menu') as HTMLElement;
      await waitFor(() => expect(menu.style.position).toBe('fixed'));
      const left = Number.parseFloat(menu.style.left);
      const width = Number.parseFloat(menu.style.width);
      expect(left).toBeGreaterThanOrEqual(12);
      expect(left + width).toBeLessThanOrEqual(vw - 12);
    });
  }
});
