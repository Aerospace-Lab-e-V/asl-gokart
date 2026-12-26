import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { ChevronLeft, Download, Loader2, RefreshCw, RotateCcw } from "lucide-react";
import { Subpage } from "@/components/shared/subpage";
import { Button } from "@/components/ui/button";
import { SettingsSection, SettingsSwitchRow } from "@/components/settings/settings-list";
import { ConfirmStep, ReleaseList, SuccessStep, UpdateSteps } from "@/components/settings/app-update-steps";
import { type AppRelease, type UpdateRun, UpdateStep } from "@/data/updater/updater-types";
import { updater } from "@/services/updater";
import { useApp } from "@/stores/app";
import { getShowPrereleases, setShowPrereleases, visibleReleases } from "@/lib/releases";
import log from "@/lib/logger";

const BUTTON = "h-14 px-8 text-lg";

const AppUpdatePage = () => {
    const navigate = useNavigate();

    const currentVersion = useApp((state) => state.version);
    const [releases, setReleases] = useState<AppRelease[] | null>(null);
    const [releasesError, setReleasesError] = useState<string | null>(null);
    const [selectedRelease, setSelectedRelease] = useState<AppRelease | null>(null);

    const [confirming, setConfirming] = useState(false);
    /** As main reports it. Null until an update is started. */
    const [run, setRun] = useState<UpdateRun | null>(null);
    const [showPre, setShowPre] = useState(() => getShowPrereleases(currentVersion));

    const done = run?.step === UpdateStep.Done;
    const isBusy = !!run && !done && !run.error;

    useEffect(() => {
        const load = async () => {
            try {
                setReleases(await updater.getReleases());
            } catch (err) {
                log.error("[AppUpdatePage] Failed to load:", err);
                setReleasesError(err instanceof Error ? err.message : "Failed to fetch releases");
            }
        };
        load();

        const off = updater.onRun(setRun);
        // Back on the page while an update runs or waits for the restart, e.g. after leaving via the sidebar.
        updater
            .getRun()
            .then((current) => setRun((pushed) => pushed ?? current))
            .catch((err) => log.error("[AppUpdatePage] Failed to load the running update:", err));
        return off;
    }, []);

    const handleInstall = async () => {
        if (!selectedRelease) return;
        const { tag } = selectedRelease;
        try {
            await updater.install(tag);
        } catch (err) {
            // It did not start, e.g. because engineering mode has ended.
            log.error("[AppUpdatePage] Update not started:", err);
            setRun({ tag, step: UpdateStep.Check, error: err instanceof Error ? err.message : "The update did not start" });
        }
    };

    const relaunch = () =>
        updater.relaunch().catch((err) => {
            log.error("[AppUpdatePage] Relaunch failed:", err);
            toast.error(`Restart failed: ${err instanceof Error ? err.message : err}`);
        });

    const toggleShowPre = (show: boolean) => {
        setShowPrereleases(show);
        setShowPre(show);
        if (!show && selectedRelease?.isPrerelease) setSelectedRelease(null);
    };

    const backToList = () => {
        setConfirming(false);
        setRun(null);
    };

    const body = () => {
        if (run) return done ? <SuccessStep tag={run.tag} /> : <UpdateSteps run={run} />;
        if (confirming && selectedRelease) return <ConfirmStep release={selectedRelease} currentVersion={currentVersion} />;
        return (
            <>
                <SettingsSection title="Channel">
                    <SettingsSwitchRow
                        id="show-prereleases"
                        title="Show pre-releases"
                        description="Alpha, beta and release candidate builds for testing"
                        checked={showPre}
                        onCheckedChange={toggleShowPre}
                    />
                </SettingsSection>
                <ReleaseList
                    releases={releases && visibleReleases(releases, currentVersion, showPre)}
                    error={releasesError}
                    currentVersion={currentVersion}
                    selected={selectedRelease}
                    onSelect={setSelectedRelease}
                />
            </>
        );
    };

    const footer = () => {
        if (run?.error) {
            return (
                <Button variant="outline" className={BUTTON} onClick={backToList}>
                    <RotateCcw className="mr-2 h-5 w-5" />
                    Try again
                </Button>
            );
        }
        if (done) {
            return (
                <>
                    <Button variant="outline" className={BUTTON} onClick={() => navigate("/settings")}>
                        Later
                    </Button>
                    <Button className={BUTTON} onClick={relaunch}>
                        <RefreshCw className="mr-2 h-5 w-5" />
                        Restart now
                    </Button>
                </>
            );
        }
        if (run) {
            return (
                <Button className={BUTTON} disabled>
                    <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                    {run.step === UpdateStep.Install ? "Installing…" : "Updating…"}
                </Button>
            );
        }
        if (confirming) {
            return (
                <>
                    <Button variant="ghost" className={`mr-auto ${BUTTON}`} onClick={backToList}>
                        <ChevronLeft className="mr-1 h-6 w-6" />
                        Releases
                    </Button>
                    <Button className={BUTTON} onClick={handleInstall}>
                        <Download className="mr-2 h-5 w-5" />
                        Install now
                    </Button>
                </>
            );
        }
        return (
            <Button className={BUTTON} disabled={!selectedRelease} onClick={() => setConfirming(true)}>
                <Download className="mr-2 h-5 w-5" />
                {selectedRelease ? `Install ${selectedRelease.tag}` : "Select a release"}
            </Button>
        );
    };

    return (
        <Subpage
            title="App update"
            description={currentVersion && <>Installed: <span className="font-mono">v{currentVersion}</span></>}
            backTo="/settings"
            backDisabled={isBusy}
            footer={footer()}
        >
            {body()}
        </Subpage>
    );
};

export default AppUpdatePage;
