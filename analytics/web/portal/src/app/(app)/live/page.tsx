import type { Metadata } from "next";

import { requireViewer } from "~/server/auth/viewer";

import { KartPicker } from "./kart-picker";

export const metadata: Metadata = { title: "Live" };

export default async function LivePage() {
    await requireViewer();
    return <KartPicker />;
}
