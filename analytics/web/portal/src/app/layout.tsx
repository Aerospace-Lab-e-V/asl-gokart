import "~/styles/globals.css";

import type { Metadata } from "next";
import { ThemeProvider } from "next-themes";

import { Toaster } from "~/components/ui/sonner";
import { TRPCReactProvider } from "~/trpc/react";

export const metadata: Metadata = {
    title: { default: "Kart portal", template: "%s · Kart portal" },
    robots: { index: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
    return (
        // next-themes sets the class before React starts.
        <html lang="en" suppressHydrationWarning>
            <body>
                <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
                    <TRPCReactProvider>{children}</TRPCReactProvider>
                    <Toaster />
                </ThemeProvider>
            </body>
        </html>
    );
}
