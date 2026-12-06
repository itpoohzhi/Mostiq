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
const PKG_PREFIX = '/api/v4/projects/689/packages/generic/mostiq-macos/';
const NETWORK_ERR_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED']);
const TLS_ERR_RE = /^(?:CERT_|UNABLE_TO_VERIFY_|SELF_SIGNED_|DEPTH_ZERO_SELF_SIGNED_CERT|ERR_TLS_)/;
export const GLAB_TOKEN_ARGS = ['config', 'get', 'token', '--host', host];
export function resolveGlabBinary(existsSync = fs.existsSync) {
  return ['/opt/homebrew/bin/glab', '/usr/local/bin/glab'].find((candidate) => existsSync(candidate)) || 'glab';
}
export function loadCorporateCaPool() {
  const candidates = [
    process.env.MM_LLM_CA_FILE,
    process.env.SSL_CERT_FILE,
    process.env.NODE_EXTRA_CA_CERTS,
    path.join(os.homedir(), '.config/sber-vpn/ru-trusted-ca.pem'),
  ].filter(Boolean);
  const extras = [];
  for (const file of candidates) {
    try {
      const pem = fs.readFileSync(file, 'utf8').trim();
      if (pem) extras.push(pem);
    } catch { /* опциональный корпоративный CA */ }
  }
  return extras.length ? [...new Set([...tls.rootCertificates, ...extras])] : undefined;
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
    || !url.pathname.startsWith(PKG_PREFIX)) throw new Error('Запрещён адрес обновления');
  return url;
}
function isSafeRedirectTarget(nextUrl, currentUrl) {
  if (nextUrl.protocol !== 'https:' || nextUrl.origin !== currentUrl.origin || nextUrl.port || nextUrl.username || nextUrl.password) return false;
  if (currentUrl.pathname.startsWith(PKG_PREFIX)) return nextUrl.pathname.startsWith(PKG_PREFIX);
  return nextUrl.pathname.startsWith('/api/v4/projects/');
}
function updaterErr(errorCode, safeMessage) {
  return Object.assign(new Error(safeMessage), { errorCode, safeMessage });
}
export function classifyUpdaterError(error, hasToken) {
  const status = error?.status;
  if ([401, 403].includes(status) || (status === 404 && !hasToken)) {
    return { status: 'needs_token', errorCode: 'needs_token', errorMessage: 'Для доступа к приватному репозиторию GitLab нужен токен' };
  }
  if (status === 404 && hasToken) {
    return { status: 'error', errorCode: 'release_not_found', errorMessage: 'Релиз не найден или у токена нет доступа к проекту' };
  }
  if (Number.isInteger(status) && status >= 400) {
    return { status: 'error', errorCode: 'http_error', errorMessage: `Ошибка сервера GitLab (HTTP ${status})` };
  }
  const code = String(error?.code || error?.cause?.code || '');
  if (NETWORK_ERR_CODES.has(code)) {
    return { status: 'error', errorCode: 'network_offline', errorMessage: 'Нет связи с GitLab (проверьте корпоративный VPN)' };
  }
  if (TLS_ERR_RE.test(code) || /certificate|self-signed|unable to verify/i.test(String(error?.message || ''))) {
    return { status: 'error', errorCode: 'tls_error', errorMessage: 'Ошибка проверки TLS-сертификата GitLab' };
  }
  if (error?.errorCode) {
    return { status: 'error', errorCode: error.errorCode, errorMessage: error.safeMessage || 'Ошибка проверки обновления' };
  }
  return { status: 'error', errorCode: 'update_failed', errorMessage: 'Не удалось проверить или загрузить обновление' };
}
export function createUpdater({ app, shell, coreDir, dataDir, emit = () => {}, execImpl = exec, glabBinary }) {
  const dir = path.join(app.getPath('userData'), 'updates');
  const healthPath = path.join(dir, 'launch-health');
  let available = null, ready = null, busy = false;
  const secrets = () => import(pathToFileURL(path.join(coreDir, 'src/secret-store.js')).href);
  const getToken = async () => process.env.MOSTIQ_GITLAB_TOKEN || process.env.GITLAB_TOKEN
    || (await secrets()).readSecretFile(dataDir, 'gitlab_token');
  const notify = (state) => { emit('update:status', state); return state; };
  async function request(rawUrl, token, { file, progress, redirectsLeft = 3 } = {}) {
    const currentUrl = new URL(String(rawUrl));
    const ca = loadCorporateCaPool();
    const agent = new https.Agent({ keepAlive: false, ...(ca ? { ca } : {}) });
    return new Promise((resolve, reject) => {
      const done = (fn, val) => { try { agent.destroy(); } catch {} fn(val); };
      const req = https.get(currentUrl.toString(), { agent, headers: token ? { 'PRIVATE-TOKEN': token } : {} }, (res) => {
        if ([301, 302, 307, 308].includes(res.statusCode)) {
          res.resume();
          if (redirectsLeft <= 0) return done(reject, updaterErr('too_many_redirects', 'Слишком много редиректов обновления'));
          const loc = res.headers?.location;
          let nextUrl;
          try { nextUrl = new URL(String(loc || ''), currentUrl); } catch { return done(reject, updaterErr('redirect_blocked', 'Некорректный адрес редиректа обновления')); }
          if (!loc || !isSafeRedirectTarget(nextUrl, currentUrl)) {
            return done(reject, updaterErr('redirect_blocked', 'Запрещён редирект на сторонний адрес обновления'));
          }
          return done(resolve, request(nextUrl.toString(), token, { file, progress, redirectsLeft: redirectsLeft - 1 }));
        }
        if (res.statusCode !== 200) {
          res.resume();
          const error = new Error('Запрос обновления отклонён');
          error.status = res.statusCode;
          return done(reject, error);
        }
        const chunks = []; let received = 0;
        const total = Number(res.headers['content-length']) || 0;
        const output = file ? fs.createWriteStream(file, { mode: 0o600 }) : null;
        output?.on('error', (err) => { req.destroy(err); done(reject, err); });
        res.on('data', (chunk) => {
          received += chunk.length;
          if (received > (file ? 1024 * 1024 * 1024 : 4 * 1024 * 1024)) {
            req.destroy(updaterErr('size_limit', 'Превышен размер обновления'));
            return;
          }
          if (!output) chunks.push(chunk);
          progress?.({ received, total, percent: total ? Math.min(100, Math.round(received / total * 100)) : 0 });
        });
        res.on('error', (err) => { output?.destroy(); done(reject, err); });
        if (output) { output.on('finish', () => done(resolve, file)); res.pipe(output); }
        else res.on('end', () => done(resolve, Buffer.concat(chunks)));
      });
      req.setTimeout(120000, () => req.destroy(Object.assign(new Error('Таймаут обновления'), { code: 'ETIMEDOUT' })));
      req.on('error', (err) => done(reject, err));
    });
  }
  async function check(manual = false) {
    if (busy) return { status: 'busy' };
    busy = true;
    let hasToken = false;
    try {
      const token = await getToken();
      hasToken = Boolean(token && String(token).trim());
      const releases = JSON.parse((await request(`https://${host}/api/v4/projects/gigawebaccess%2Fmostiq/releases`, token)).toString());
      if (!Array.isArray(releases)) throw updaterErr('manifest_invalid', 'Некорректный список релизов GitLab');
      const candidates = releases.filter((r) => !r.upcoming_release && /^v?\d+\.\d+\.\d+$/.test(r.tag_name))
        .sort((a, b) => compareVersions(b.tag_name, a.tag_name));
      const release = candidates[0];
      if (!release || compareVersions(release.tag_name, app.getVersion()) <= 0) return notify({ status: 'up_to_date', manual });
      const link = release.assets?.links?.find((item) => item.name === 'latest.json');
      if (!link) throw updaterErr('manifest_missing', 'В релизе отсутствует манифест обновления');
      const manifest = JSON.parse((await request(safeUpdateUrl(link.url), token)).toString());
      if (manifest.version !== release.tag_name.replace(/^v/, '') || manifest.platform !== process.platform
        || manifest.arch !== process.arch || typeof manifest.file !== 'string' || path.basename(manifest.file) !== manifest.file
        || !manifest.file.endsWith('.zip') || !/^[a-f0-9]{64}$/i.test(manifest.sha256)) {
        throw updaterErr('manifest_invalid', 'Несовместимый манифест обновления');
      }
      safeUpdateUrl(manifest.url);
      available = manifest;
      return notify({ status: 'available', version: manifest.version, manual });
    } catch (error) {
      return notify({ ...classifyUpdaterError(error, hasToken), manual });
    } finally { busy = false; }
  }
  async function download() {
    if (busy || !available) return { status: 'error', errorCode: 'no_available_update', errorMessage: 'Нет доступного обновления для загрузки' };
    busy = true; ready = null;
    let work = null; let hasToken = false;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      work = fs.mkdtempSync(path.join(dir, 'download-'));
      const zipPath = path.join(work, available.file);
      const token = await getToken();
      hasToken = Boolean(token && String(token).trim());
      const checksum = (await request(safeUpdateUrl(`${available.url}.sha256`), token)).toString().trim().split(/\s+/)[0];
      if (checksum !== available.sha256) throw updaterErr('sha256_mismatch', 'Манифест и контрольная сумма расходятся');
      fs.writeFileSync(`${zipPath}.sha256`, `${checksum}  ${available.file}\n`, { mode: 0o600 });
      await request(safeUpdateUrl(available.url), token, { file: zipPath,
        progress: (p) => emit('update:progress', { version: available.version, ...p }) });
      const hash = createHash('sha256');
      for await (const chunk of fs.createReadStream(zipPath)) hash.update(chunk);
      if (hash.digest('hex') !== checksum) throw updaterErr('sha256_mismatch', 'Неверный SHA-256 архива обновления');
      const unpacked = path.join(work, 'unpacked');
      await execImpl('/usr/bin/ditto', ['-x', '-k', zipPath, unpacked], { shell: false });
      const newAppPath = path.join(unpacked, 'Giga MostIQ.app');
      await validateUpdateApp(newAppPath, available.version);
      ready = { zipPath, newAppPath };
      const target = path.resolve(app.getPath('exe'), '../../..');
      let canAutoInstall = app.isPackaged && target.endsWith('.app') && !fs.existsSync(`${target}.prev`);
      try { fs.accessSync(path.dirname(target), fs.constants.W_OK); fs.accessSync(target, fs.constants.W_OK); }
      catch { canAutoInstall = false; }
      const state = { status: 'ready', version: available.version, canAutoInstall };
      emit('update:ready', state); return state;
    } catch (error) {
      ready = null;
      if (work) try { fs.rmSync(work, { recursive: true, force: true }); } catch {}
      const mapped = classifyUpdaterError(error, hasToken);
      return notify({ status: mapped.status === 'needs_token' ? 'needs_token' : 'error', manual: true, errorCode: mapped.errorCode, errorMessage: mapped.errorMessage });
    }
    finally { busy = false; }
  }
  return { check, download,
    async setToken(payload) {
      let token = payload.token;
      if (payload.fromGlab === true) {
        try {
          const res = await execImpl(glabBinary || resolveGlabBinary(), GLAB_TOKEN_ARGS, { shell: false, maxBuffer: 16384 });
          token = String(res?.stdout ?? '').trim();
        } catch {
          return notify({
            status: 'needs_token',
            manual: true,
            errorCode: 'glab_import_failed',
            errorMessage: 'Не удалось прочитать токен из glab — введите токен вручную',
          });
        }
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
