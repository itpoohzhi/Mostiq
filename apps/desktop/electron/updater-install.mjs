import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

export async function validateUpdateApp(appPath, version) {
  const plist = path.join(appPath, 'Contents/Info.plist');
  const read = async (key) => (await exec('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], { shell: false })).stdout.trim();
  if (await read('CFBundleIdentifier') !== 'ru.sberdevices.giga-mostiq'
    || await read('CFBundleShortVersionString') !== version) throw new Error('Неверная идентичность обновления');
  await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { shell: false });
  await exec('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', appPath], { shell: false });
}

// Все пути передаются позиционными аргументами, без подстановки в shell-код.
const installer = `
parent_pid="$1"; target="$2"; replacement="$3"; health="$4"
while kill -0 "$parent_pid" 2>/dev/null; do sleep 1; done
backup="$target.prev"
[ ! -e "$backup" ] || exit 1
mv "$target" "$backup" || exit 1
if ! mv "$replacement" "$target"; then mv "$backup" "$target"; open -a "$target"; exit 1; fi
rm -f "$health"
if open -a "$target"; then
  count=0
  while [ "$count" -lt 60 ]; do
    if [ -f "$health" ]; then rm -rf "$backup"; exit 0; fi
    sleep 1; count=$((count + 1))
  done
fi
# Процесс без сигнала готовности останавливается перед откатом.
pids=$(ps -ax -o pid=,command= | NEEDLE="$target/Contents/MacOS/Giga MostIQ" awk '
  { pid=$1; sub(/^[[:space:]]*[0-9]+[[:space:]]+/, ""); n=ENVIRON["NEEDLE"];
    if ($0 == n || index($0, n " ") == 1) print pid }
')
if [ -n "$pids" ]; then
  kill $pids 2>/dev/null || true
  w=0
  while [ "$w" -lt 10 ]; do
    alive=0
    for p in $pids; do kill -0 "$p" 2>/dev/null && alive=1; done
    [ "$alive" -eq 0 ] && break
    sleep 0.2 2>/dev/null || sleep 1
    w=$((w + 1))
  done
  kill -9 $pids 2>/dev/null || true
fi
mv "$target" "$replacement.failed" && mv "$backup" "$target"
open -a "$target"
`;
export function buildInstallCommand({ parentPid, target, replacement, healthPath }) {
  return {
    command: '/bin/sh',
    args: ['-c', installer, 'mostiq-update', String(parentPid), target, replacement, healthPath],
  };
}
export async function installUpdate({ app, shell, zipPath, newAppPath, healthPath }) {
  const target = path.resolve(app.getPath('exe'), '../../..');
  try {
    if (!app.isPackaged || !target.endsWith('.app')) throw new Error('Режим разработки');
    fs.accessSync(path.dirname(target), fs.constants.W_OK);
    fs.accessSync(target, fs.constants.W_OK);
    if (fs.existsSync(`${target}.prev`)) throw new Error('Сохранена предыдущая версия');
    // Перенос в целевой каталог заранее обеспечивает rename на том же томе.
    const staged = `${target}.update-${process.pid}`;
    await exec('/usr/bin/ditto', [newAppPath, staged], { shell: false });
    const { command, args } = buildInstallCommand({ parentPid: process.pid, target, replacement: staged, healthPath });
    const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    child.unref(); app.quit();
    return { ok: true, fallbackFinder: false };
  } catch {
    shell.showItemInFolder(zipPath);
    return { ok: true, fallbackFinder: true };
  }
}
