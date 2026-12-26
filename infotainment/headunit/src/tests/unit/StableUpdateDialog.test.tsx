import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { StableUpdateDialog } from "@/components/settings/stable-update-dialog";
import { openAsDriver } from "@/services/admin";
import { useApp } from "@/stores/app";
import { useSession } from "@/stores/session";
import { useSignals } from "@/stores/signals";

const release = (tag: string) => ({ tag, isPrerelease: tag.includes("-") });
const updater = { getReleases: jest.fn() };
const unlockAsDriver = jest.fn();

beforeEach(() => {
    updater.getReleases.mockResolvedValue([release("v0.6.0-alpha.1"), release("v0.5.0"), release("v0.4.39")]);
    unlockAsDriver.mockResolvedValue(true);
    Object.assign(window, { api: { updater, admin: { unlockAsDriver } } });
    useApp.setState({ version: "0.4.39", updateAvailable: null });
    useSession.setState({ adminMode: true, stableUpdateOffer: null });
    useSignals.setState({}, true);
});

describe("the popup about a new stable version", () => {
    const openEngineeringMode = async () => {
        render(<MemoryRouter><StableUpdateDialog /></MemoryRouter>);
        await act(() => openAsDriver());
    };

    test("comes each time an engineer opens engineering mode, until it is installed", async () => {
        await openEngineeringMode();
        // Not the newer alpha.
        expect(screen.getByRole("dialog")).toHaveTextContent("v0.5.0 can be installed. This headunit runs v0.4.39.");
        fireEvent.click(screen.getByRole("button", { name: "Later" }));
        expect(screen.queryByRole("dialog")).toBeNull();

        await act(() => openAsDriver());
        fireEvent.click(screen.getByRole("button", { name: "Update" }));
        expect(screen.queryByRole("dialog")).toBeNull();

        useApp.setState({ version: "0.5.0" });
        await act(() => openAsDriver());
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    test("does not come offline, or when engineering mode stays locked", async () => {
        updater.getReleases.mockRejectedValue(new Error("offline"));
        await openEngineeringMode();
        expect(screen.queryByRole("dialog")).toBeNull();

        updater.getReleases.mockResolvedValue([release("v0.5.0")]);
        unlockAsDriver.mockResolvedValue(false);
        await act(() => openAsDriver());
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    test("goes away when the kart drives off", async () => {
        await openEngineeringMode();
        act(() => useSignals.setState({ "drive.speed": { value: 12, ts: 1, stale: false } }));
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(useSession.getState().stableUpdateOffer).toBeNull();
    });
});
