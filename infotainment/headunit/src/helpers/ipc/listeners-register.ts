import { app, BrowserWindow, ipcMain } from "electron";
import log from "electron-log/main";
import { addThemeEventListeners } from "./theme/theme-listeners";
import { addWindowEventListeners } from "./window/window-listeners";
import { addAppEventListeners } from "./application/app-listeners";
import { registerHardwareListeners } from "./hardware/hardware-listeners";
import { registerFirmwareListeners } from "./firmware/firmware-listeners";
import { startFirmwareServer } from "./firmware/firmware-server";
import { registerUpdaterListeners } from "./updater/updater-listeners";
import { registerNetworkGateListeners, waitForCarNetwork } from "./network-gate";
import { CH } from "@/ipc/channels";
import { registerAdminListeners } from "@/main/admin";
import { closePrompt, openPrompt, startEngineeringMode, unlockAsDriver } from "@/main/engineering-mode";
import { pollNow, registerKartAgentListeners } from "@/main/kart-agent";
import { registerSignalIpc } from "@/main/signal-ipc";
import { startSeroAdapter } from "@/main/adapters/sero";
import { startAgentStream } from "@/main/adapters/kart-agent";
import { installKartMenu } from "@/main/dev/kart-menu";
import { createMapPacks, registerMapPacksListeners } from "@/main/map-packs";
import { handleMapTiles, TileServer } from "@/main/map-tiles-protocol";

export default function registerListeners(mainWindow: BrowserWindow) {
    registerAdminListeners(mainWindow);
    startEngineeringMode();
    ipcMain.handle(CH.admin.unlockAsDriver, () => unlockAsDriver());
    ipcMain.handle(CH.admin.openPrompt, () => openPrompt());
    ipcMain.handle(CH.admin.closePrompt, () => closePrompt());
    addWindowEventListeners(mainWindow);
    addThemeEventListeners();
    addAppEventListeners(mainWindow);
    registerNetworkGateListeners();
    registerHardwareListeners(mainWindow);
    registerFirmwareListeners(mainWindow);
    registerUpdaterListeners(mainWindow);
    registerKartAgentListeners(mainWindow);
    registerSignalIpc(mainWindow);
    // Offline map packs, and their tiles for the Drive page's map; both work without the car network.
    const packs = createMapPacks(() => tiles.reset());
    const tiles = new TileServer(packs);
    handleMapTiles(tiles);
    registerMapPacksListeners(mainWindow, packs);
    // Loopback: kart-agent's stream does not need the car network.
    startAgentStream({
        onKeyTap: (tap) => {
            if (!mainWindow.isDestroyed()) mainWindow.webContents.send(CH.agent.keyTap, tap);
        },
        onDriver: () => void pollNow(),
    });
    if (process.env.HEADUNIT_MOCK && !app.isPackaged) installKartMenu();

    // ponytail: Defer network-bound services until car network interface is available
    waitForCarNetwork(mainWindow).then(() => {
        log.info("[listeners-register] Car network ready, starting network services...");
        startSeroAdapter();
        startFirmwareServer();
    });
}
