import { requireViewer } from "~/server/auth/viewer";

import { LiveConnection } from "./live-connection";

export default async function LiveLayout({ children }: { children: React.ReactNode }) {
    await requireViewer();
    return <LiveConnection>{children}</LiveConnection>;
}
