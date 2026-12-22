"use client";

import { TRPCClientError } from "@trpc/client";
import { useEffect } from "react";

import { live } from "~/live/connection";
import { useLive } from "~/live/hooks";
import type { AppRouter } from "~/server/api/root";
import { api } from "~/trpc/react";

const errorCode = (error: unknown) =>
    error instanceof TRPCClientError ? (error as TRPCClientError<AppRouter>).data?.code : undefined;

/** Holds the broker connection while any live page is open. */
export function LiveConnection({ children }: { children: React.ReactNode }) {
    const { client } = api.useUtils();
    const { broker } = useLive();

    useEffect(() => {
        live.open({
            create: () => client.live.createLogin.mutate(),
            renew: async (username) => {
                try {
                    await client.live.renewLogin.mutate({ username });
                    return "renewed";
                } catch (error) {
                    if (errorCode(error) === "NOT_FOUND") return "ended";
                    throw error;
                }
            },
            isSignedOut: (error) => errorCode(error) === "UNAUTHORIZED",
        });
        return () => live.close();
    }, [client]);

    return (
        <>
            {broker === "signed-out" && (
                <p role="alert" className="mb-4">
                    You are signed out, so there is no new data.{" "}
                    <a href="/sign-in" className="underline underline-offset-4">
                        Sign in again
                    </a>
                </p>
            )}
            {children}
        </>
    );
}
