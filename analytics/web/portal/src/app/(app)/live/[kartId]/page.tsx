import { requireViewer } from "~/server/auth/viewer";

import { PresetView } from "./preset-view";

export default async function OverviewPage() {
    await requireViewer();
    return <PresetView id="overview" />;
}
