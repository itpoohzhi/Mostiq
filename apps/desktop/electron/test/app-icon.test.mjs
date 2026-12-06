// Регрессия BRAND-NO-ULTRA: иконка приложения — «Гига Мост» 512x512 RGBA, а не legacy ULTRA.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveAppIconPath } from '../app-icon-path.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const LEGACY_DOCK_ICON_SHA256 = 'd1dcee89dea5a43bdecc282acee7fa74ec394f4f4ca9686c3fb71be781e3aba9';
const APPROVED_DOCK_ICON_SHA256 = '6bfab2827c27c3c8d72f009477e71c3f2301418e09af00f98f1cd7813feffd23';
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

test('resolveAppIconPath указывает на electron/assets/app-icon.png', () => {
  assert.equal(resolveAppIconPath(), path.join(APP_ROOT, 'electron', 'assets', 'app-icon.png'));
  assert.equal(
    resolveAppIconPath('/tmp/mostiq-root'),
    path.join('/tmp/mostiq-root', 'electron', 'assets', 'app-icon.png'),
  );
});

test('файл иконки существует и имеет PNG-сигнатуру', () => {
  const file = resolveAppIconPath();
  assert.ok(existsSync(file), `нет файла иконки: ${file}`);
  const buf = readFileSync(file);
  assert.deepEqual([...buf.subarray(0, 8)], PNG_SIGNATURE);
  assert.equal(buf.toString('ascii', 12, 16), 'IHDR');
});

test('IHDR иконки: 512x512, bitDepth 8, colorType 6 (RGBA)', () => {
  const buf = readFileSync(resolveAppIconPath());
  assert.equal(buf.readUInt32BE(16), 512);
  assert.equal(buf.readUInt32BE(20), 512);
  assert.equal(buf[24], 8);
  assert.equal(buf[25], 6);
});

test('sha256 иконки утверждён и не совпадает с legacy ULTRA', () => {
  const hash = createHash('sha256').update(readFileSync(resolveAppIconPath())).digest('hex');
  assert.notEqual(hash, LEGACY_DOCK_ICON_SHA256);
  assert.equal(hash, APPROVED_DOCK_ICON_SHA256);
});
