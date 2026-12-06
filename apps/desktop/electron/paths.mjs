import path from 'node:path';

export function resolveAppPaths({ isPackaged, resourcesPath, electronDir }) {
  const rootBase = isPackaged ? resourcesPath : path.resolve(electronDir, '../../..');
  const coreDir = path.join(rootBase, 'packages/mostiq-core');
  const appDir = isPackaged ? path.join(resourcesPath, 'app') : path.join(rootBase, 'apps/desktop');
  return { rootBase, coreDir, coreEntry: path.join(coreDir, 'src/index.js'),
    distIndexHtml: path.join(appDir, 'dist/index.html'), iconPath: path.join(appDir, 'electron/assets/app-icon.png') };
}
