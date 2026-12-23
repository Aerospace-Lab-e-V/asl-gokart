import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

// Next.js puts small inline scripts into every page, hence 'unsafe-inline'.
const contentSecurityPolicy = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // Map tiles of the live view.
    "img-src 'self' data: https://tile.openstreetmap.org",
    // mqtt.js keeps its connection alive from a worker, because timers of background tabs are slow.
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
].join("; ");

const config: NextConfig = {
    output: "standalone",
    poweredByHeader: false,
    // Other lockfiles further up the repository are not ours.
    outputFileTracingRoot: import.meta.dirname,
    // Local development only: in production, Caddy leads this path to the broker.
    rewrites: async () =>
        process.env.DEV_BROKER_URL
            ? [{ source: "/pit-wall/mqtt", destination: process.env.DEV_BROKER_URL }]
            : [],
    headers: async () => [
        {
            source: "/:path*",
            headers: [
                { key: "Content-Security-Policy", value: contentSecurityPolicy },
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "Referrer-Policy", value: "same-origin" },
            ],
        },
    ],
};

export default config;
