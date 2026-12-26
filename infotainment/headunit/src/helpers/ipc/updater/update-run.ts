import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import log from 'electron-log/main';
import { type UpdateRun, UpdateStep } from '@/data/updater/updater-types';
import { resolveAppRelease } from './updater-github-releases';
import { assertCanInstall, downloadDeb, installDeb } from './updater-manager';

/*
 * One update of the headunit app, from the check to the installed package. Main keeps it, so that the
 * page shows it again after it was left through the sidebar.
 */

let run: UpdateRun | null = null;

/** The update in progress, or the installed one until the app restarts. A failed one is over. */
export const getUpdateRun = (): UpdateRun | null => run;

/** Throws if one is running or installed already. Everything after that is reported through `push`. */
export function startUpdate(tag: string, push: (run: UpdateRun) => void): void {
    if (run) {
        throw new Error(run.step === UpdateStep.Done ? 'Restart the app first' : `${run.tag} is already being installed`);
    }
    log.info(`[updater] Starting update to ${tag}`);

    const enter = (step: UpdateStep, extra: Partial<UpdateRun> = {}) => {
        run = { tag, step, ...extra };
        push(run);
    };
    enter(UpdateStep.Check);
    install(tag, enter).catch((err) => {
        log.error('[updater] Update failed:', err);
        const failed = { tag, step: run?.step ?? UpdateStep.Check, error: err instanceof Error ? err.message : String(err) };
        run = null;
        push(failed);
    });
}

async function install(tag: string, enter: (step: UpdateStep, extra?: Partial<UpdateRun>) => void): Promise<void> {
    const { downloadUrl, assetName } = await resolveAppRelease(tag);
    const debPath = path.join(app.getPath('temp'), 'headunit-update', assetName);
    await assertCanInstall(debPath);

    try {
        enter(UpdateStep.Download);
        fs.rmSync(debPath, { force: true });
        let shown = -1;
        await downloadDeb(downloadUrl, debPath, (downloadedBytes, totalBytes) => {
            if (totalBytes <= 0) return;
            const percent = Math.min(100, Math.floor((downloadedBytes / totalBytes) * 100));
            if (percent === shown) return;
            shown = percent;
            enter(UpdateStep.Download, { percent, downloadedBytes, totalBytes });
        });

        enter(UpdateStep.Install);
        await installDeb(debPath);
    } finally {
        fs.rmSync(debPath, { force: true });
    }
    enter(UpdateStep.Done);
}
