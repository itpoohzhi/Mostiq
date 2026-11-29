import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Данные клиента живут только в MM_CLIENT_DATA_DIR (APFS), никогда в Google Drive.
function resolveDataDir(): string {
  const configured = process.env.MM_CLIENT_DATA_DIR;
  if (configured && configured.trim()) return path.resolve(configured.trim());
  const track = process.env.MM_CLIENT_TRACK || 'mostiq';
  return path.join(os.homedir(), 'work', 'mm-client-data', track);
}

// Токен Core читается на стороне dev-сервера и НЕ попадает в бандл рендерера.
function readToken(dataDir: string): string {
  for (const name of ['api-token', 'api.token']) {
    try {
      const value = fs.readFileSync(path.join(dataDir, name), 'utf8').trim();
      if (value) return value;
    } catch {
      // файла ещё нет — Core поднимется позже
    }
  }
  return '';
}

const dataDir = resolveDataDir();
const corePort = Number(process.env.MM_CORE_PORT || 8787);
const token = readToken(dataDir);

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 5273,
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${corePort}`,
        changeOrigin: false,
        ws: false,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    css: false,
    restoreMocks: true,
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    testTimeout: 15000,
  },
});
