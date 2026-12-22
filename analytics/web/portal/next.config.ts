import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

// Next.js puts small inline scripts into every page, hence 'unsafe-inline'.
const contentSecurityPolicy = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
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
