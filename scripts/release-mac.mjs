import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const outIndex = process.argv.indexOf('--out-dir');
const out = path.resolve(outIndex >= 0 ? process.argv[outIndex + 1] : 'dist-mac');
const latest = JSON.parse(fs.readFileSync(path.join(out, 'latest.json'), 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(latest.version) || path.basename(latest.file) !== latest.file) throw new Error('Некорректный манифест');
const files = [latest.file, `${latest.file}.sha256`, 'latest.json'];
for (const file of files) fs.accessSync(path.join(out, file));
if (createHash('sha256').update(fs.readFileSync(path.join(out, latest.file))).digest('hex') !== latest.sha256) throw new Error('SHA-256 не совпадает');
if (!process.argv.includes('--publish') || process.argv.includes('--dry-run')) {
  console.log(`Dry run: v${latest.version}: ${files.join(', ')}`);
} else {
  const glab = ['/opt/homebrew/bin/glab', '/usr/local/bin/glab'].find((p) => fs.existsSync(p)) || 'glab';
  const token = process.env.GITLAB_TOKEN || execFileSync(glab, ['config', 'get', 'token', '--host', 'gl.eye.sbdv.ru'],
    { shell: false, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (!token || /[\r\n]/.test(token)) throw new Error('Требуется GitLab token');
  const caFiles = [process.env.MM_LLM_CA_FILE, process.env.SSL_CERT_FILE, process.env.NODE_EXTRA_CA_CERTS,
    path.join(os.homedir(), '.config/sber-vpn/ru-trusted-ca.pem')].filter(Boolean);
  const extras = caFiles.flatMap((f) => { try { const p = fs.readFileSync(f, 'utf8').trim(); return p ? [p] : []; } catch { return []; } });
  const ca = extras.length ? [...new Set([...tls.rootCertificates, ...extras])] : undefined;
  const agent = new https.Agent({ keepAlive: false, ...(ca ? { ca } : {}) });
  const request = (method, endpoint, body, contentType = 'application/octet-stream') => new Promise((resolve, reject) => {
    const req = https.request(`https://gl.eye.sbdv.ru/api/v4/projects/689/${endpoint}`, {
      method, agent, headers: { 'PRIVATE-TOKEN': token, 'Content-Type': contentType, 'Content-Length': body?.length || 0 },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
      res.on('error', reject);
    });
    req.setTimeout(120000, () => req.destroy(new Error('Таймаут GitLab')));
    req.on('error', reject); req.end(body);
  });
  const base = `packages/generic/mostiq-macos/${latest.version}/`;
  for (const file of files) {
    const status = await request('PUT', base + encodeURIComponent(file), fs.readFileSync(path.join(out, file)));
    if (status < 200 || status >= 300) throw new Error(`Загрузка отклонена (${status})`);
  }
  const release = { name: `Giga MostIQ ${latest.version}`, tag_name: `v${latest.version}`, ref: 'main',
    description: 'Десктопный клиент Mostiq для macOS', assets: { links: files.map((name) => ({ name,
      url: `https://gl.eye.sbdv.ru/api/v4/projects/689/${base}${encodeURIComponent(name)}` })) } };
  let status = await request('POST', 'releases', Buffer.from(JSON.stringify(release)), 'application/json');
  if (status === 409) {
    delete release.tag_name;
    delete release.ref;
    status = await request('PUT', `releases/v${latest.version}`, Buffer.from(JSON.stringify(release)), 'application/json');
  }
  if (status < 200 || status >= 300) throw new Error(`Релиз отклонён (${status})`);
  console.log(`Опубликован v${latest.version}`);
}
