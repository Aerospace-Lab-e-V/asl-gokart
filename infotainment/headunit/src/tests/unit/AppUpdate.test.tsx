import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import AppUpdatePage from "@/pages/settings/app-update";
import { type UpdateRun, UpdateStep } from "@/data/updater/updater-types";
import { useApp } from "@/stores/app";

const release = (tag: string) => ({
    tag,
    version: tag.slice(1),
    publishedAt: "2026-12-01T00:00:00Z",
    downloadUrl: "https://example.invalid/headunit.deb",
    assetName: "headunit.deb",
    assetSize: 100 * 1024 * 1024,
    isPrerelease: tag.includes("-"),
});

let push: (run: UpdateRun) => void = () => {};
const updater = {
    getReleases: jest.fn(),
    install: jest.fn(),
    getRun: jest.fn(),
    onRun: jest.fn(),
    relaunch: jest.fn(),
};

beforeEach(() => {
    updater.getReleases.mockResolvedValue([release("v0.6.0-alpha.1"), release("v0.5.0"), release("v0.4.39")]);
    updater.install.mockResolvedValue(undefined);
    updater.getRun.mockResolvedValue(null);
    updater.onRun.mockImplementation((cb) => {
        push = cb;
        return () => {};
    });
    Object.assign(window, { api: { updater } });
    localStorage.clear();
    useApp.setState({ version: "0.4.39", updateAvailable: null });
});

const report = (run: Partial<UpdateRun>) => act(() => push({ tag: "v0.5.0", step: UpdateStep.Check, ...run }));
const step = (name: string) => screen.getByText(name).closest("li");

describe("the App update page", () => {
    const open = async () => {
        await act(async () => {
            render(<MemoryRouter><AppUpdatePage /></MemoryRouter>);
        });
    };
    const install = async () => {
        await open();
        fireEvent.click(await screen.findByRole("radio", { name: /v0\.5\.0/ }));
        fireEvent.click(screen.getByRole("button", { name: "Install v0.5.0" }));
        expect(screen.getByLabelText("to").parentElement).toHaveTextContent("v0.4.39v0.5.0");
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Install now" })));
        expect(updater.install).toHaveBeenCalledWith("v0.5.0");
    };

    test("moves on to installing once the download is complete", async () => {
        await install();
        report({ step: UpdateStep.Download, percent: 100, downloadedBytes: 1024, totalBytes: 1024 });
        expect(step("Download from GitHub")).toHaveAttribute("aria-current", "step");
        expect(screen.getByText("100% · 1 KB of 1 KB")).toBeInTheDocument();

        report({ step: UpdateStep.Install });
        expect(step("Install the package")).toHaveAttribute("aria-current", "step");
        expect(screen.queryByText(/100%/)).toBeNull();
        expect(screen.getByRole("button", { name: "Installing…" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();

        report({ step: UpdateStep.Done });
        expect(screen.getByText("Installation complete")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Restart now" })).toBeEnabled();
    });

    test("shows an error at the step that failed and leads back to the releases", async () => {
        await install();
        report({ step: UpdateStep.Install, error: "dpkg: broken archive" });
        expect(step("Install the package")).toHaveTextContent("dpkg: broken archive");
        fireEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(screen.getByRole("radio", { name: /v0\.5\.0/ })).toBeInTheDocument();
    });

    test("shows why main refused to start", async () => {
        updater.install.mockRejectedValue(new Error("Engineering mode is locked"));
        await install();
        expect(screen.getByText("Engineering mode is locked")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    });

    test("returns to an update that is still running", async () => {
        updater.getRun.mockResolvedValue({ tag: "v0.5.0", step: UpdateStep.Install });
        await open();
        expect(step("Install the package")).toHaveAttribute("aria-current", "step");
    });
});
