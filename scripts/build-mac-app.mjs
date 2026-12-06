import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const outIndex = args.indexOf('--out-dir');
if (outIndex >= 0 && !args[outIndex + 1]) throw new Error('Требуется --out-dir <dir>');
const out = path.resolve(root, outIndex >= 0 ? args[outIndex + 1] : 'dist-mac');
const run = (file, argv) => execFileSync(file, argv, { cwd: root, shell: false, stdio: 'inherit' });
if (process.platform !== 'darwin') throw new Error('Сборка требует macOS');
if (!args.includes('--skip-ui-build')) run('npm', ['--prefix', 'apps/desktop', 'run', 'build']);
if (!fs.existsSync(path.join(root, 'apps/desktop/dist/index.html'))) throw new Error('Сначала соберите UI');
let electronPackage;
try { electronPackage = createRequire(import.meta.url).resolve('electron/package.json'); }
catch { electronPackage = createRequire(path.join(root, 'apps/desktop/package.json')).resolve('electron/package.json'); }
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version;
fs.mkdirSync(out, { recursive: true });
const appPath = path.join(out, 'Giga MostIQ.app');
if (fs.existsSync(appPath)) fs.rmSync(appPath, { recursive: true });
run('ditto', [path.join(path.dirname(electronPackage), 'dist/Electron.app'), appPath]);
const contents = path.join(appPath, 'Contents');
const resources = path.join(contents, 'Resources');
fs.rmSync(path.join(resources, 'default_app.asar'), { force: true });
for (const [source, dest] of [
  ['apps/desktop/dist', 'app/dist'], ['apps/desktop/electron', 'app/electron'],
  ['apps/desktop/package.json', 'app/package.json'], ['packages/mostiq-core', 'packages/mostiq-core'],
]) run('ditto', [path.join(root, source), path.join(resources, dest)]);
// Версия упакованного приложения совпадает с манифестом релиза.
const appManifest = path.join(resources, 'app/package.json');
const manifest = JSON.parse(fs.readFileSync(appManifest));
manifest.version = version;
fs.writeFileSync(appManifest, JSON.stringify(manifest, null, 2));
const iconTemp = fs.mkdtempSync(path.join(out, 'icons-'));
const iconset = path.join(iconTemp, 'AppIcon.iconset');
fs.mkdirSync(iconset);
try {
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) run('sips', ['-z', String(size * scale), String(size * scale),
      path.join(root, 'apps/desktop/electron/assets/app-icon.png'), '--out',
      path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)]);
  }
  run('iconutil', ['-c', 'icns', iconset, '-o', path.join(resources, 'AppIcon.icns')]);
} finally { fs.rmSync(iconTemp, { recursive: true, force: true }); }
fs.renameSync(path.join(contents, 'MacOS/Electron'), path.join(contents, 'MacOS/Giga MostIQ'));
for (const [key, value] of Object.entries({ CFBundleName: 'Giga MostIQ', CFBundleDisplayName: 'Giga MostIQ',
  CFBundleExecutable: 'Giga MostIQ', CFBundleIdentifier: 'ru.sberdevices.giga-mostiq',
  CFBundleShortVersionString: version, CFBundleVersion: version, CFBundleIconFile: 'AppIcon.icns' })) {
  run('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, path.join(contents, 'Info.plist')]);
}
run('codesign', ['--force', '--deep', '--sign', '-', appPath]);
run('codesign', ['--verify', '--deep', '--strict', appPath]);
const file = `Giga-MostIQ-${version}-${process.arch}.zip`;
const zipPath = path.join(out, file);
fs.rmSync(zipPath, { force: true });
run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, zipPath]);
const sha256 = createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
fs.writeFileSync(`${zipPath}.sha256`, `${sha256}  ${file}\n`);
fs.writeFileSync(path.join(out, 'latest.json'), JSON.stringify({ version, file, sha256,
  url: `https://gl.eye.sbdv.ru/api/v4/projects/689/packages/generic/mostiq-macos/${version}/${file}`,
  built_at: new Date().toISOString(), platform: 'darwin', arch: process.arch }, null, 2));
console.log(`Собрано: ${zipPath}`);
