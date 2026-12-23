import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { normalizeCode } from "~/lib/link-code";
import { requireViewer } from "~/server/auth/viewer";

export const metadata: Metadata = { title: "Link a key" };

/** For those who type the code instead of scanning it. */
export default async function EnterCodePage() {
    await requireViewer(undefined, "/link");

    async function open(form: FormData) {
        "use server";
        const code = normalizeCode(String(form.get("code") ?? ""));
        redirect(code ? `/link/${code}` : "/link");
    }

    return (
        <>
            <div className="space-y-2">
                <h1 className="text-2xl font-semibold">Link a key</h1>
                <p className="text-muted-foreground">
                    Tap your key on the kart. If it isn&apos;t linked yet, the screen shows a code.
                </p>
            </div>
            <form action={open} className="space-y-4">
                <div className="space-y-2">
                    <Label htmlFor="code">Code</Label>
                    <Input
                        id="code"
                        name="code"
                        required
                        maxLength={16}
                        autoComplete="off"
                        autoCapitalize="characters"
                        placeholder="ABCD-EFGH"
                        className="font-mono uppercase"
                    />
                </div>
                <Button type="submit" size="lg" className="w-full">
                    Continue
                </Button>
            </form>
        </>
    );
}
