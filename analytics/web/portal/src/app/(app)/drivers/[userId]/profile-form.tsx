"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { squareJpeg } from "~/lib/square-jpeg";
import { api } from "~/trpc/react";

/** What drivers change themselves; the real name comes from the lab account. */
export function ProfileForm({
    nickname: saved,
    hasPicture,
}: {
    nickname: string | null;
    hasPicture: boolean;
}) {
    const router = useRouter();
    const file = useRef<HTMLInputElement>(null);
    const [nickname, setNickname] = useState(saved ?? "");
    const [reading, setReading] = useState(false);
    const options = {
        onSuccess: () => router.refresh(),
        onError: (error: { message: string; data?: { code: string } | null }) =>
            toast.error(
                error.data?.code === "BAD_REQUEST"
                    ? error.message
                    : "That didn't work. Please try again."
            ),
    };
    const saveNickname = api.profile.setNickname.useMutation(options);
    const setPicture = api.profile.setPicture.useMutation(options);
    const removePicture = api.profile.removePicture.useMutation(options);
    const busy = reading || setPicture.isPending || removePicture.isPending;

    const upload = async (picked: File) => {
        setReading(true);
        try {
            setPicture.mutate({ jpeg: await squareJpeg(picked) });
        } catch {
            toast.error("Your browser can't open this picture. Try a JPEG or PNG file.");
        } finally {
            setReading(false);
        }
    };

    return (
        <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
            <form
                className="space-y-2"
                onSubmit={(event) => {
                    event.preventDefault();
                    saveNickname.mutate({ nickname });
                }}
            >
                <Label htmlFor="nickname">Nickname</Label>
                <div className="flex gap-2">
                    <Input
                        id="nickname"
                        value={nickname}
                        onChange={(event) => setNickname(event.target.value)}
                        maxLength={30}
                        placeholder="None"
                    />
                    <Button
                        type="submit"
                        variant="outline"
                        disabled={saveNickname.isPending || nickname.trim() === (saved ?? "")}
                    >
                        Save
                    </Button>
                </div>
            </form>
            <div className="flex gap-2">
                <input
                    ref={file}
                    type="file"
                    accept="image/*"
                    aria-label="Picture"
                    className="hidden"
                    onChange={(event) => {
                        const picked = event.target.files?.[0];
                        // So that picking the same file again counts as a change.
                        event.target.value = "";
                        if (picked) void upload(picked);
                    }}
                />
                <Button variant="outline" disabled={busy} onClick={() => file.current?.click()}>
                    {hasPicture ? "Change picture" : "Add a picture"}
                </Button>
                {hasPicture && (
                    <Button variant="ghost" disabled={busy} onClick={() => removePicture.mutate()}>
                        Remove picture
                    </Button>
                )}
            </div>
        </div>
    );
}
