import { dialog, Menu } from "electron";
import { KART_AGENT_URL } from "@/main/kart-agent-client";
import { mockDriver } from "@/main/adapters/mock";

/** The drivers are made up in analytics/crates/kart-agent/examples/dev-portal.rs. */
const KEYS = [
    { label: "Tap Ada's key (driver)", uid: "04ADA000000001" },
    { label: "Tap Emil's key (engineer)", uid: "04E31100000002" },
    { label: "Tap Dora's key (deactivated)", uid: "04D08A00000003" },
    { label: "Tap an unknown key (gets linked)", uid: "04C0FFEE000004" },
];

async function tap(uid: string): Promise<void> {
    let problem: string;
    try {
        const res = await fetch(`${KART_AGENT_URL}/v1/driver/simulated-key`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ uid }),
        });
        if (res.ok) return;
        problem = res.status === 404 ? "The running kart-agent was started without --simulated-keys." : `kart-agent answered HTTP ${res.status}.`;
    } catch {
        problem = "kart-agent is not running (yet). The terminal says why.";
    }
    void dialog.showMessageBox({ type: "warning", message: "No key tapped", detail: problem });
}

/** What a person at the kart would do, for development with the simulated kart. Alt shows the menu bar. */
export function installKartMenu(): void {
    Menu.setApplicationMenu(
        Menu.buildFromTemplate([
            {
                label: "Kart",
                submenu: [
                    {
                        label: "Park (drivers only change at standstill)",
                        type: "checkbox",
                        checked: mockDriver.parked,
                        accelerator: "CmdOrCtrl+P",
                        click: (item) => (mockDriver.parked = item.checked),
                    },
                    { type: "separator" },
                    ...KEYS.map(({ label, uid }, i) => ({
                        label,
                        accelerator: `CmdOrCtrl+${i + 1}`,
                        click: () => void tap(uid),
                    })),
                    { type: "separator" },
                    { role: "quit" },
                ],
            },
            { role: "editMenu" },
            { role: "viewMenu" },
        ])
    );
}
