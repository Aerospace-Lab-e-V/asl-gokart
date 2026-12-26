import { app, BrowserWindow, ipcMain } from 'electron';
import log from 'electron-log/main';
import { CH } from '@/ipc/channels';
import { requireAdmin } from '@/main/admin';
import { getUpdateRun, startUpdate } from './update-run';
import { fetchAppReleases } from './updater-github-releases';
import { relaunchAfterExit } from './updater-manager';

export function registerUpdaterListeners(mainWindow: BrowserWindow): void {
    ipcMain.handle(CH.updater.getReleases, async () => {
        return fetchAppReleases();
    });

    ipcMain.handle(
        CH.updater.install,
        requireAdmin(async (_event, tag: string) => {
            startUpdate(tag, (run) => {
                if (!mainWindow.isDestroyed()) mainWindow.webContents.send(CH.updater.run, run);
            });
        })
    );

    ipcMain.handle(CH.updater.getRun, async () => getUpdateRun());

    ipcMain.handle(
        CH.updater.relaunch,
        requireAdmin(() => {
            log.info('[updater] Relaunching app after update');
            relaunchAfterExit([process.execPath, ...process.argv.slice(1)]);
            app.quit();
        })
    );
}
