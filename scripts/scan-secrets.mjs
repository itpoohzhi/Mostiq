import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const limit = 2 * 1024 * 1024;
// Имена переменных и документация безопасны; проверяем значения присваиваний.
const patterns = [/(?:glpat-|ghp_|sk-)[A-Za-z0-9_-]{16,}/,
  /(?:MMAUTHTOKEN|MM_SEND_IPC_SECRET)\s*[=:]\s*["']?[A-Za-z0-9_+/-]{16,}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /Authorization:\s*Bearer\s+[A-Za-z0-9_.-]{16,}/i];
const fixtureHashes = new Set([
  '2707ae2b2f52aab7b614d0feefe9dddc5ad7e37962c632ad6063c180c51ac8a1',
  '52c20736f94e006953985a913629b11b4f90d72e219c76d0c19cbd7caa6aaf3b',
  '44eaa3ddb4d2b74745c8c8ead89ca1088593c08d401d64d134deece7f7f9d58f',
  '898f591bfc84509e08babf4e2ce1c4a32eef680e43c449227bccefb334db12de',
  '82a3151dd28fc705fb158bedfdbf0e4db5f9656da1123078e57a3961bd68d73d',
  '79d8c88a6dd87e0c2d64d629dd67203f5eab019c698d4a7e071caaa10f4d6de6',
  '1a6e6a07ec852061b42a2813872ee087da5d4abb3152124b6daf640f301c6988',
  'cac380ec404cf51111c205287e64df795cd3076ba4746b0090ea051272a4e6dc',
  '8b8e4f61cc28e896d2f090c105d1ef0128ef2d85f4a934e4e036b830ccad7bd9',
]);
export function scanBlob(name, bytes) {
  if (bytes.length > limit) return [`${name}:0: oversized blob (>2 MiB)`];
  return bytes.toString('utf8').split('\n').flatMap((line, i) =>
    patterns.some((re) => {
      const match = re.exec(line);
      if (!match) return false;
      const fixture = /(?:^|\/)test(?:s)?\//.test(name) || /\.test\.[cm]?[jt]sx?$/.test(name);
      return !fixture || !fixtureHashes.has(createHash('sha256').update(match[0]).digest('hex'));
    }) ? [`${name}:${i + 1}: secret [REDACTED]`] : []);
}
export function scanRepository({ cwd = process.cwd(), history = false } = {}) {
  const git = (...args) => execFileSync('git', args, { cwd, shell: false, maxBuffer: 128 * 1024 * 1024 });
  const reports = [];
  const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').toString().split('\0').filter(Boolean);
  for (const file of new Set(files)) {
    const full = `${cwd}/${file}`;
    if (fs.existsSync(full) && fs.lstatSync(full).isFile()) reports.push(...scanBlob(file, fs.readFileSync(full)));
  }
  for (const record of git('ls-files', '--stage', '-z').toString().split('\0').filter(Boolean)) {
    const [meta, file] = record.split('\t');
    const [mode, oid] = meta.split(' ');
    if (mode === '160000') continue;
    reports.push(...scanBlob(`staged/${file}`, git('cat-file', 'blob', oid)));
  }
  if (history) {
    for (const record of git('rev-list', '--objects', '--all').toString().trim().split('\n')) {
      const [oid, ...name] = record.split(' ');
      if (git('cat-file', '-t', oid).toString().trim() === 'blob') {
        reports.push(...scanBlob(`history/${name.join(' ') || oid}`, git('cat-file', 'blob', oid)));
      }
    }
  }
  return [...new Set(reports)];
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const reports = scanRepository({ history: process.argv.includes('--history') });
    for (const report of reports) console.error(report);
    if (reports.length) process.exitCode = 1;
    else console.log('Secret scan: clean');
  } catch { console.error('Secret scan: git/read failure'); process.exitCode = 1; }
}
