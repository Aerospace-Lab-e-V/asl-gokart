import { app, BrowserWindow, nativeTheme } from "electron";
import log from "electron-log/main";
import registerListeners from "./helpers/ipc/listeners-register";
import path from "path";
import { stopSeroAdapter } from "./main/adapters/sero";
import { stopAgentStream } from "./main/adapters/kart-agent";
import { stopKartAgent } from "./main/kart-agent";
import { registerMapTilesScheme } from "./main/map-tiles-protocol";
import { enableTouchEmulation } from "./main/touch-emulation";
import { getFullscreenOnStartup, getDevToolsEnabled, getTheme } from "./helpers/ipc/application/system-config";

// Initialize electron-log before anything else
log.initialize();
log.transports.console.level = "info";
log.transports.file.level = "info";

// Before ready: the Drive page's map loads offline map tiles from maptiles://.
registerMapTilesScheme();

function createWindow() {
    const preload = path.join(__dirname, "preload.js");
    const isFullscreen = getFullscreenOnStartup();
    // Read once: DevTools can only be opened in a window created with them enabled.
    const devToolsEnabled = getDevToolsEnabled();
    // The saved theme drives prefers-color-scheme, so the window and the boot splash in index.html
    // paint in it before the renderer has loaded. Plain black/white, the splash fades from it to --background.
    nativeTheme.themeSource = getTheme();
    const mainWindow = new BrowserWindow({
        width: 1024,
        height: 600,
        fullscreen: isFullscreen,
        backgroundColor: nativeTheme.shouldUseDarkColors ? "#000000" : "#ffffff",
        webPreferences: {
            devTools: devToolsEnabled,
            contextIsolation: true,
            nodeIntegration: false,
            nodeIntegrationInSubFrames: false,
            sandbox: true,
            webSecurity: true,
            preload: preload,
        },
        titleBarStyle: "default",
        autoHideMenuBar: true,
    });
    registerListeners(mainWindow);
    if (app.isPackaged && process.platform === "linux") {
        enableTouchEmulation(mainWindow.webContents);
    }

    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
        mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
    } else {
        mainWindow.loadFile(
            path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`)
        );
    }
    if (devToolsEnabled) {
        mainWindow.webContents.openDevTools();
    }
}

// One headunit per kart. A second instance (e.g. a double tap on the desktop icon) binds the sero port as
// well, and SO_REUSEPORT then gives it some ZCs' events. It shows the running window and quits instead.
if (!app.requestSingleInstanceLock()) {
    log.info("[main] Headunit already running, quitting this instance");
    app.quit();
} else {
    app.on("second-instance", () => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!win) return;
        if (win.isMinimized()) win.restore();
        win.focus();
    });
    app.whenReady().then(createWindow);
}

app.on("before-quit", () => {
    stopSeroAdapter();
    stopAgentStream();
    stopKartAgent();
});

//osX only
app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
        app.quit();
    }
});

app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    }
});
//osX only ends
