import { create } from "zustand";
import type { DriveStyleId } from "@/pages/drive/styles";

interface SessionState {
    /** Engineering mode. Mirror of main's state; main enforces it on privileged IPC. Written by `services/bridge.ts`. */
    adminMode: boolean;
    /** Look of the Drive page; back to classic on every start. */
    driveStyle: DriveStyleId;
    /** The drive style picker is shown; opened from the navbar, shown by the Drive page. */
    driveStylePickerOpen: boolean;
    /** The sign-in (`since_us`) of an engineer who is asked whether to open engineering mode. */
    engineeringOffer: number | null;
    /** Code of the "link this key" dialog that was closed; the next tap shows it again. */
    dismissedLinkCode: string | null;
}

/** UI state of this run. Lost on restart. */
export const useSession = create<SessionState>(() => ({
    adminMode: false,
    driveStyle: "classic",
    driveStylePickerOpen: false,
    engineeringOffer: null,
    dismissedLinkCode: null,
}));

export const setDriveStyle = (driveStyle: DriveStyleId) => useSession.setState({ driveStyle });
export const setDismissedLinkCode = (dismissedLinkCode: string | null) => useSession.setState({ dismissedLinkCode });
export const setEngineeringOffer = (engineeringOffer: number | null) => useSession.setState({ engineeringOffer });
export const setDriveStylePickerOpen = (driveStylePickerOpen: boolean) => useSession.setState({ driveStylePickerOpen });
