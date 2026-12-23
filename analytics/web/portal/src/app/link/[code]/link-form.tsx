"use client";

import Link from "next/link";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";
import { api } from "~/trpc/react";

interface Props {
    code: string;
    kartId: string;
    viewer: { id: string; name: string };
    /** Whom an admin can choose instead; empty for everyone else. */
    others: { id: string; name: string; email: string }[];
}

export function LinkForm({ code, kartId, viewer, others }: Props) {
    const [userId, setUserId] = useState(viewer.id);
    const [name, setName] = useState("My key");
    const link = api.keys.link.useMutation();
    const owner = others.find((user) => user.id === userId);

    if (link.isSuccess) {
        return (
            <div role="status" className="space-y-2">
                <h1 className="text-2xl font-semibold">Key linked</h1>
                <p>
                    Tap it on {kartId} again to sign {owner ? `${owner.name} ` : ""}in.
                </p>
                <p className="text-muted-foreground">
                    {owner ? (
                        <Link
                            href={`/admin/users/${owner.id}`}
                            className="underline underline-offset-4"
                        >
                            {owner.name}&apos;s keys
                        </Link>
                    ) : (
                        <Link href="/keys" className="underline underline-offset-4">
                            Your keys
                        </Link>
                    )}
                </p>
            </div>
        );
    }

    return (
        <form
            className="space-y-6"
            onSubmit={(event) => {
                event.preventDefault();
                link.mutate({ code, userId, name });
            }}
        >
            <div className="space-y-2">
                <h1 className="text-2xl font-semibold">
                    Link this key to {owner?.name ?? "your account"}?
                </h1>
                <p>
                    It was tapped on <strong>{kartId}</strong>, whose screen shows{" "}
                    <strong className="font-mono">{code}</strong>.
                </p>
                <p className="text-muted-foreground">
                    Only continue if you are standing at that kart with the key. Whoever has it
                    drives under {owner ? "this" : "your"} name from now on.
                </p>
            </div>
            {others.length > 0 && (
                <div className="space-y-2">
                    <Label htmlFor="owner">Account</Label>
                    <Select value={userId} onValueChange={setUserId}>
                        <SelectTrigger id="owner" className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value={viewer.id}>{viewer.name} (you)</SelectItem>
                            {others.map((user) => (
                                <SelectItem key={user.id} value={user.id}>
                                    {user.name} ({user.email})
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            )}
            <div className="space-y-2">
                <Label htmlFor="name">Name of the key</Label>
                <Input
                    id="name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    required
                    maxLength={40}
                />
            </div>
            {link.error && (
                <p role="alert" className="text-destructive">
                    {link.error.data?.code === "BAD_REQUEST"
                        ? link.error.message
                        : "That didn't work. Please try again."}
                </p>
            )}
            <Button type="submit" size="lg" className="w-full" disabled={link.isPending}>
                Link key
            </Button>
        </form>
    );
}
