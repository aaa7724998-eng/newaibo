import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface UpdateInfo {
  current: string;
  /** Empty when the release could not be reached. */
  latest: string;
  available: boolean;
  sizeMb: number;
}

export type InstallStatus = 'installing' | 'needs-permission' | 'busy' | 'failed';

export interface AiboUpdateNativePlugin {
  check(): Promise<UpdateInfo>;
  install(): Promise<{ status: InstallStatus }>;
  addListener(event: 'progress', cb: (p: { percent: number }) => void): Promise<PluginListenerHandle>;
}

export interface Updater {
  /** Null on the web, where the page updates itself. */
  check(): Promise<UpdateInfo | null>;
  install(onPercent: (percent: number) => void): Promise<InstallStatus>;
}

export function createUpdater(isNative: boolean, plugin?: AiboUpdateNativePlugin): Updater {
  const native = isNative ? (plugin ?? registerPlugin<AiboUpdateNativePlugin>('AiboUpdate')) : null;
  return {
    async check() {
      try {
        return native ? await native.check() : null;
      } catch {
        return null;
      }
    },
    async install(onPercent) {
      if (!native) return 'failed';
      let listener: PluginListenerHandle | null = null;
      try {
        listener = await native.addListener('progress', (p) => onPercent(p.percent));
        return (await native.install()).status;
      } catch {
        return 'failed';
      } finally {
        void listener?.remove();
      }
    },
  };
}

export function describeUpdate(info: UpdateInfo | null): string {
  if (!info?.latest) return `${info?.current ? `目前是 v${info.current}。` : ''}現在查不到新版本，連上網路後再試一次。`;
  return info.available
    ? `有新版本 v${info.latest}（約 ${info.sizeMb} MB），目前是 v${info.current}。`
    : `已經是最新的 v${info.current}。`;
}

export const INSTALL_MESSAGES: Record<InstallStatus, string> = {
  installing: '下載好了，在跳出來的視窗按「更新」。記憶都會留著。',
  'needs-permission': '請先在剛打開的畫面允許 Aibo 安裝應用程式，回來再按一次更新。',
  busy: '已經在下載了，等一下就好。',
  failed: '這次沒有更新成功，請確認網路後再試一次。',
};
