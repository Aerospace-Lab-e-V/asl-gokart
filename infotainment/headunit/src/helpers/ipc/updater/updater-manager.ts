import * as fs from 'fs';
import * as path from 'path';
import { pipeline } from 'stream/promises';
import { ChildProcess, execFile, spawn } from 'child_process';
import log from 'electron-log/main';
import { httpsGet } from '@/main/https-get';

/** `total` is 0 when the server does not say it. */
export async function downloadDeb(
    downloadUrl: string,
    destPath: string,
    onProgress: (downloaded: number, total: number) => void,
): Promise<void> {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const res = await httpsGet(downloadUrl, 120_000);

    const total = parseInt(res.headers['content-length'] ?? '0', 10);
    let downloaded = 0;
    res.on('data', (chunk: Buffer) => {
        downloaded += chunk.length;
        onProgress(downloaded, total);
    });

    try {
        await pipeline(res, fs.createWriteStream(destPath));
    } catch (err) {
        fs.rmSync(destPath, { force: true });
        throw err;
    }
    log.info(`[updater-manager] Download complete: ${destPath}`);
}

/** Runs sudo without ever asking for a password, which nobody could enter on the kart. */
function sudo(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile('sudo', ['-n', ...args], (error, stdout, stderr) => {
            if (error) reject(new Error(stderr.trim() || error.message));
            else resolve(stdout);
        });
    });
}

/**
 * Throws unless sudo allows installing `debPath`. Asks about the exact command, since the kart's
 * sudoers rule allows nothing else (README, "Updater").
 */
export async function assertCanInstall(debPath: string): Promise<void> {
    try {
        await sudo(['-l', 'dpkg', '-i', debPath]);
    } catch (err) {
        log.error('[updater-manager] sudo check failed:', err);
        throw new Error(
            `The headunit may not install packages without a password. Set up sudo as described in its README. (${err instanceof Error ? err.message : err})`
        );
    }
}

export async function installDeb(debPath: string): Promise<void> {
    log.info(`[updater-manager] Running: sudo -n dpkg -i ${debPath}`);
    const stdout = await sudo(['dpkg', '-i', debPath]);
    log.info(`[updater-manager] dpkg succeeded:\n${stdout}`);
}

/**
 * Starts argv once this process has exited. Not app.relaunch(): Electron spawns its relauncher
 * helper without allow_new_privs, so Chromium sets PR_SET_NO_NEW_PRIVS on it and the relaunched
 * app inherits it, which makes the next update's `sudo dpkg -i` fail. The shell waits for EOF on
 * stdin, which comes when this process exits.
 *
 * Node's spawn keeps every fd that lacks FD_CLOEXEC, and sero-node's sockets lack it. The shell
 * closes all fds above stderr before exec, or the new app would hold the old SO_REUSEPORT sockets
 * on the sero port and the kernel would hand some ZCs' events to sockets nobody reads. Bash, not
 * sh: dash can't redirect fds above 9.
 */
export const RELAUNCH_SCRIPT =
    'cat >/dev/null; for fd in /proc/$$/fd/*; do fd=${fd##*/}; [ "$fd" -gt 2 ] && eval "exec $fd<&-"; done; exec "$@" </dev/null';

export function relaunchAfterExit(argv: string[]): ChildProcess {
    const child = spawn('/bin/bash', ['-c', RELAUNCH_SCRIPT, 'relaunch', ...argv], {
        detached: true,
        stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.unref();
    return child;
}
