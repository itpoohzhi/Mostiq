export interface CustomMenuItem {
  id: string;
  label: string;
  url: string;
}

export interface CustomMenuGroup {
  id: string;
  label: string;
  items: CustomMenuItem[];
}

export interface CustomMenusConfig {
  version: 1;
  menus: CustomMenuGroup[];
}

export interface CustomMenusResult {
  ok: boolean;
  config?: CustomMenusConfig;
  exists?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export interface UpdateState {
  status: string;
  version?: string;
  manual?: boolean;
  percent?: number;
  canAutoInstall?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export interface MostiqDesktopBridge {
  onOpenCustomMenus?(fn: () => void): () => void;
  checkUpdate(options?: { manual?: boolean }): Promise<UpdateState>;
  downloadUpdate(): Promise<UpdateState>;
  installUpdate(): Promise<{ ok: boolean; fallbackFinder?: boolean }>;
  setGitlabToken(payload: { token: string } | { fromGlab: true }): Promise<UpdateState>;
  getCustomMenus?(): Promise<CustomMenusResult>;
  saveCustomMenus?(config: CustomMenusConfig): Promise<CustomMenusResult>;
  onUpdateStatus(fn: (state: UpdateState) => void): () => void;
  onUpdateProgress(fn: (state: UpdateState) => void): () => void;
  onUpdateReady(fn: (state: UpdateState) => void): () => void;
}

declare global {
  interface Window {
    mostiqDesktop?: MostiqDesktopBridge;
  }
}
