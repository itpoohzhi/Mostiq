// Храповик брендинга BRAND-NO-ULTRA: утверждённые PNG-ассеты TopBar и macOS Dock.
// Возвращает список нарушений (пустой массив = гейт пройден).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LEGACY_ULTRA_LOGO_SHA256 = '7489b8e597929cc094e0060dc53e98b4cedc33b499e812ae006a1bfaa90a490b';
export const APPROVED_TOPBAR_LOGO_SHA256 = 'eb81ff0e36011329cb510b32387107772505e1859831e9385478694c9f9bbedd';
export const LEGACY_DOCK_ICON_SHA256 = 'd1dcee89dea5a43bdecc282acee7fa74ec394f4f4ca9686c3fb71be781e3aba9';
export const APPROVED_DOCK_ICON_SHA256 = '6bfab2827c27c3c8d72f009477e71c3f2301418e09af00f98f1cd7813feffd23';

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const BRAND_ASSETS = [
  {
    rel: 'apps/desktop/src/assets/giga-mostiq-logo.png',
    width: 256,
    height: 256,
    sha256: APPROVED_TOPBAR_LOGO_SHA256,
  },
  {
    rel: 'apps/desktop/electron/assets/app-icon.png',
    width: 512,
    height: 512,
    sha256: APPROVED_DOCK_ICON_SHA256,
  },
];

const TOPBAR_REL = 'apps/desktop/src/components/TopBar.tsx';
const TOPBAR_LOGO_IMPORT = 'assets/giga-mostiq-logo.png';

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
  } else if (!readFileSync(topBarAbs, 'utf8').includes(TOPBAR_LOGO_IMPORT)) {
    failures.push(`TopBar.tsx must import ${TOPBAR_LOGO_IMPORT}`);
  }

  return failures;
}

export default checkBrandAssets;
