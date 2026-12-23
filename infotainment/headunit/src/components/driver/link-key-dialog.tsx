import React, { useEffect, useMemo } from "react";
import { encode } from "uqr";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAgent } from "@/stores/agent";
import { setDismissedLinkCode, useSession } from "@/stores/session";
import { useSignals } from "@/stores/signals";

/** From this speed (km/h) the dialog makes room for the Drive page; same limit as main's standstill.ts. */
const MOVING_KMH = 0.5;

/** Always dark on white, in both themes: phones read inverted codes unreliably. */
const QrCode = ({ text }: { text: string }) => {
    const { size, path } = useMemo(() => {
        // The four empty modules around the code are part of the standard.
        const { size, data } = encode(text, { ecc: "M", border: 4 });
        const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ""))).join("");
        return { size, path };
    }, [text]);
    return (
        <svg viewBox={`0 0 ${size} ${size}`} className="size-72 shrink-0 rounded-md bg-white" shapeRendering="crispEdges" role="img" aria-label="QR code">
            <path d={path} fill="black" />
        </svg>
    );
};

/** Shown after a tap with a key that belongs to nobody yet; its owner links it with their phone. */
export const LinkKeyDialog = () => {
    const link = useAgent((state) => state.status?.driver?.link ?? null);
    const dismissed = useSession((state) => state.dismissedLinkCode);
    const moving = useSignals(({ "drive.speed": speed }) => !!speed && !speed.stale && Math.abs(speed.value) >= MOVING_KMH);
    const code = link?.code ?? null;

    useEffect(() => {
        if (moving && code) setDismissedLinkCode(code);
    }, [moving, code]);

    if (!link || link.code === dismissed || moving) return null;
    const { host } = new URL(link.url);
    return (
        <Dialog open onOpenChange={(open) => !open && setDismissedLinkCode(link.code)}>
            <DialogContent className="max-w-3xl">
                <div className="flex items-center gap-8">
                    <QrCode text={link.url} />
                    <div className="flex min-w-0 flex-col gap-5">
                        <DialogHeader>
                            <DialogTitle className="text-2xl">New key</DialogTitle>
                            <DialogDescription className="text-lg">Scan the code with your phone to link this key to your lab account. Then tap it again.</DialogDescription>
                        </DialogHeader>
                        <div>
                            <p className="text-muted-foreground text-lg">Or enter it at {host}/link</p>
                            <p className="font-mono text-4xl font-semibold tracking-widest">{link.code}</p>
                        </div>
                        <Button variant="outline" className="h-14 text-lg" onClick={() => setDismissedLinkCode(link.code)}>
                            Close
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
};
