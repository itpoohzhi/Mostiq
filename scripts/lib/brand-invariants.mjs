// Храповик брендинга: текстовый TopBar, единый заголовок и PNG macOS Dock.
// Возвращает список нарушений (пустой массив = гейт пройден).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LEGACY_ULTRA_LOGO_SHA256 = '7489b8e597929cc094e0060dc53e98b4cedc33b499e812ae006a1bfaa90a490b';
export const LEGACY_DOCK_ICON_SHA256 = 'd1dcee89dea5a43bdecc282acee7fa74ec394f4f4ca9686c3fb71be781e3aba9';
export const APPROVED_DOCK_ICON_SHA256 = '6bfab2827c27c3c8d72f009477e71c3f2301418e09af00f98f1cd7813feffd23';

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const BRAND_ASSETS = [
  {
    rel: 'apps/desktop/electron/assets/app-icon.png',
    width: 512,
    height: 512,
    sha256: APPROVED_DOCK_ICON_SHA256,
  },
];

const TOPBAR_REL = 'apps/desktop/src/components/TopBar.tsx';
const WINDOW_TITLE = 'GIGA MostIQ — МостИк';

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

// Читает только сигнатуру и IHDR — этого достаточно для гейта геометрии и формата.
export function readPngIhdr(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 26) return null;
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
  };
}

export function checkBrandAssets(root, opts = {}) {
  const failures = [];
  // Legacy-хеши запрещены всегда; opts.denyHashes только расширяет deny-list.
  const deny = new Set([
    LEGACY_ULTRA_LOGO_SHA256,
    LEGACY_DOCK_ICON_SHA256,
    ...(opts.denyHashes ?? []),
  ]);

  for (const asset of BRAND_ASSETS) {
    const abs = join(root, asset.rel);
    if (!existsSync(abs)) {
      failures.push(`Brand asset missing: ${asset.rel}`);
      continue;
    }
    const buf = readFileSync(abs);
    if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
      failures.push(`Brand asset is not a PNG (bad signature): ${asset.rel}`);
      continue;
    }
    const ihdr = readPngIhdr(buf);
    if (!ihdr) {
      failures.push(`Brand asset IHDR unreadable: ${asset.rel}`);
      continue;
    }
    if (ihdr.width !== asset.width || ihdr.height !== asset.height) {
      failures.push(`Brand asset size mismatch: ${asset.rel} (${ihdr.width}x${ihdr.height} != ${asset.width}x${asset.height})`);
    }
    if (ihdr.bitDepth !== 8 || ihdr.colorType !== 6) {
      failures.push(`Brand asset must be 8-bit RGBA (colorType 6): ${asset.rel} (bitDepth=${ihdr.bitDepth}, colorType=${ihdr.colorType})`);
    }
    const hash = sha256Hex(buf);
    if (deny.has(hash)) {
      failures.push(`Brand asset hash in deny-list (legacy ULTRA art): ${asset.rel}`);
    }
    if (!opts.skipExpectedHash && hash !== asset.sha256) {
      failures.push(`Brand asset sha256 mismatch: ${asset.rel}`);
    }
  }

  const topBarAbs = join(root, TOPBAR_REL);
  if (!existsSync(topBarAbs)) {
    failures.push(`Brand consumer missing: ${TOPBAR_REL}`);
  } else if (/<img\b|topbar-logo|giga-mostiq-logo|\.png/.test(readFileSync(topBarAbs, 'utf8'))) {
    failures.push('R-BRAND-01: TopBar.tsx must contain only text branding, without image references');
  }
  if (existsSync(join(root, 'apps/desktop/src/assets/giga-mostiq-logo.png'))) {
    failures.push('R-BRAND-01: forbidden TopBar logo asset exists');
  }
  const contracts = [
    ['apps/desktop/index.html', `<title>${WINDOW_TITLE}</title>`],
    ['apps/desktop/electron/windows.mjs', `export const DISPLAY_WINDOW_TITLE = '${WINDOW_TITLE}'`],
    ['apps/desktop/src/lib/displayBrand.ts', `DISPLAY_WINDOW_TITLE = '${WINDOW_TITLE}'`],
    ['apps/desktop/src/main.tsx', 'document.title = DISPLAY_WINDOW_TITLE;'],
  ];
  for (const [rel, expected] of contracts) {
    if (!existsSync(join(root, rel)) || !readFileSync(join(root, rel), 'utf8').includes(expected)) {
      failures.push(`R-BRAND-03: window title contract missing in ${rel}`);
    }
  }
  const windows = join(root, 'apps/desktop/electron/windows.mjs');
  if (existsSync(windows) && !/title:\s*DISPLAY_WINDOW_TITLE\b/.test(readFileSync(windows, 'utf8'))) {
    failures.push('R-BRAND-03: BrowserWindow must use DISPLAY_WINDOW_TITLE');
  }

  return failures;
}

export default checkBrandAssets;
export const check = checkBrandAssets;
