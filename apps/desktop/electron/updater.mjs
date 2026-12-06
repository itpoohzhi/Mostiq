import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import tls from 'node:tls';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { validateUpdateApp, installUpdate } from './updater-install.mjs';
const exec = promisify(execFile);
const host = 'gl.eye.sbdv.ru';
export const GLAB_TOKEN_ARGS = ['config', 'get', 'token', '--host', host];
export function resolveGlabBinary(existsSync = fs.existsSync) {
  return ['/opt/homebrew/bin/glab', '/usr/local/bin/glab'].find((candidate) => existsSync(candidate)) || 'glab';
}
export function compareVersions(a, b) {
  const parse = (v) => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v);
    if (!match) throw new Error('Некорректная версия');
    return match.slice(1).map(Number);
  };
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return Math.sign(x[i] - y[i]);
  return 0;
}
export function verifySha256(bytes, expected) {
  if (!/^[a-f0-9]{64}$/i.test(expected) || createHash('sha256').update(bytes).digest('hex') !== expected.toLowerCase()) {
    throw new Error('SHA-256 обновления не совпадает');
  }
  return true;
}
export function safeUpdateUrl(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.hostname !== host || url.port || url.username || url.password
    || !url.pathname.startsWith('/api/v4/projects/689/packages/generic/mostiq-macos/')) throw new Error('Запрещён адрес обновления');
  return url;
}
export function createUpdater({ app, shell, coreDir, dataDir, emit = () => {}, execImpl = exec, glabBinary }) {
  const dir = path.join(app.getPath('userData'), 'updates');
  const healthPath = path.join(dir, 'launch-health');
  let available = null, ready = null, busy = false;
  const secrets = () => import(pathToFileURL(path.join(coreDir, 'src/secret-store.js')).href);
  const getToken = async () => process.env.MOSTIQ_GITLAB_TOKEN || process.env.GITLAB_TOKEN
    || (await secrets()).readSecretFile(dataDir, 'gitlab_token');
  const notify = (state) => { emit('update:status', state); return state; };
  async function request(url, token, { file, progress } = {}) {
    const caPath = path.join(os.homedir(), '.config/sber-vpn/ru-trusted-ca.pem');
    const ca = fs.existsSync(caPath) ? [...tls.rootCertificates, fs.readFileSync(caPath, 'utf8')] : undefined;
    return new Promise((resolve, reject) => {
      const req = https.get(url, { ca, headers: token ? { 'PRIVATE-TOKEN': token } : {} }, (res) => {
        if (res.statusCode !== 200) {
          res.resume(); const error = new Error('Запрос обновления отклонён'); error.status = res.statusCode; reject(error); return;
        }
        const chunks = []; let received = 0;
        const total = Number(res.headers['content-length']) || 0;
        const output = file ? fs.createWriteStream(file, { mode: 0o600 }) : null;
        output?.on('error', (err) => { req.destroy(err); reject(err); });
        res.on('data', (chunk) => {
          received += chunk.length;
          if (received > (file ? 1024 * 1024 * 1024 : 4 * 1024 * 1024)) { req.destroy(new Error('Превышен размер обновления')); return; }
          if (!output) chunks.push(chunk);
          progress?.({ received, total, percent: total ? Math.min(100, Math.round(received / total * 100)) : 0 });
        });
        res.on('error', (err) => { output?.destroy(); reject(err); });
        if (output) { output.on('finish', () => resolve(file)); res.pipe(output); }
        else res.on('end', () => resolve(Buffer.concat(chunks)));
      });
      req.setTimeout(120000, () => req.destroy(new Error('Таймаут обновления')));
      req.on('error', reject);
    });
  }
  async function check(manual = false) {
    if (busy) return { status: 'busy' };
    busy = true;
    try {
      const token = await getToken();
      const releases = JSON.parse((await request(`https://${host}/api/v4/projects/gigawebaccess%2Fmostiq/releases`, token)).toString());
      if (!Array.isArray(releases)) throw new Error('Некорректный список релизов');
      const candidates = releases.filter((r) => !r.upcoming_release && /^v?\d+\.\d+\.\d+$/.test(r.tag_name))
        .sort((a, b) => compareVersions(b.tag_name, a.tag_name));
      const release = candidates[0];
      if (!release || compareVersions(release.tag_name, app.getVersion()) <= 0) return notify({ status: 'up_to_date', manual });
      const link = release.assets?.links?.find((item) => item.name === 'latest.json');
      if (!link) throw new Error('Отсутствует манифест обновления');
      const manifest = JSON.parse((await request(safeUpdateUrl(link.url), token)).toString());
      if (manifest.version !== release.tag_name.replace(/^v/, '') || manifest.platform !== process.platform
        || manifest.arch !== process.arch || typeof manifest.file !== 'string' || path.basename(manifest.file) !== manifest.file
        || !manifest.file.endsWith('.zip') || !/^[a-f0-9]{64}$/i.test(manifest.sha256)) throw new Error('Несовместимое обновление');
      safeUpdateUrl(manifest.url);
      available = manifest;
      return notify({ status: 'available', version: manifest.version, manual });
    } catch (error) {
      return notify({ status: [401, 403].includes(error.status) ? 'needs_token' : 'error', manual });
    } finally { busy = false; }
  }
  async function download() {
    if (busy || !available) return { status: 'error' };
    busy = true; ready = null;
    let work = null;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      work = fs.mkdtempSync(path.join(dir, 'download-'));
      const zipPath = path.join(work, available.file);
      const token = await getToken();
      const checksum = (await request(safeUpdateUrl(`${available.url}.sha256`), token)).toString().trim().split(/\s+/)[0];
      if (checksum !== available.sha256) throw new Error('Манифест и checksum расходятся');
      fs.writeFileSync(`${zipPath}.sha256`, `${checksum}  ${available.file}\n`, { mode: 0o600 });
      await request(safeUpdateUrl(available.url), token, { file: zipPath,
        progress: (p) => emit('update:progress', { version: available.version, ...p }) });
      const hash = createHash('sha256');
      for await (const chunk of fs.createReadStream(zipPath)) hash.update(chunk);
      if (hash.digest('hex') !== checksum) throw new Error('Неверный SHA-256');
      const unpacked = path.join(work, 'unpacked');
      await exec('ditto', ['-x', '-k', zipPath, unpacked], { shell: false });
      const newAppPath = path.join(unpacked, 'Giga MostIQ.app');
      await validateUpdateApp(newAppPath, available.version);
      ready = { zipPath, newAppPath };
      const target = path.resolve(app.getPath('exe'), '../../..');
      let canAutoInstall = app.isPackaged && target.endsWith('.app') && !fs.existsSync(`${target}.prev`);
      try { fs.accessSync(path.dirname(target), fs.constants.W_OK); fs.accessSync(target, fs.constants.W_OK); }
      catch { canAutoInstall = false; }
      const state = { status: 'ready', version: available.version, canAutoInstall };
      emit('update:ready', state); return state;
    } catch {
      ready = null;
      if (work) try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
      return notify({ status: 'error' });
    }
    finally { busy = false; }
  }
  return { check, download,
    async setToken(payload) {
      let token = payload.token;
      if (payload.fromGlab === true) {
        const res = await execImpl(glabBinary || resolveGlabBinary(), GLAB_TOKEN_ARGS, { shell: false, maxBuffer: 16384 });
        token = String(res?.stdout ?? '').trim();
      }
      if (typeof token !== 'string' || !token.trim() || token.length > 4096 || /[\r\n]/.test(token)) throw new Error('Некорректный токен');
      (await secrets()).writeSecretFile(dataDir, 'gitlab_token', token);
      return check(true);
    },
    install: () => ready ? installUpdate({ app, shell, ...ready, healthPath }) : { ok: false },
    markHealthy() {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(healthPath, String(process.pid), { mode: 0o600 });
      const active = ready ? path.resolve(path.dirname(ready.zipPath)) : null;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith('download-')) continue;
        const full = path.join(dir, entry.name);
        if (path.resolve(full) !== active) try { fs.rmSync(full, { recursive: true, force: true }); } catch {}
      }
    },
  };
}
