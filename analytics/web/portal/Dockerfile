# Build context: analytics/ (needs schema/ for code generation)
#   docker build -f web/portal/Dockerfile .
# Ignore rules: Dockerfile.dockerignore next to this file (the shared .dockerignore
# excludes web/ for the Rust images).

FROM oven/bun:1.5.0-alpine AS build
WORKDIR /src/web/portal
COPY web/portal/package.json web/portal/bun.lock ./
RUN bun install --frozen-lockfile
COPY schema /src/schema
COPY web/portal ./
# Configuration is read and checked when the container starts.
RUN SKIP_ENV_VALIDATION=1 NEXT_TELEMETRY_DISABLED=1 bun run build
# The commands as single files, so the image needs neither Bun nor node_modules for them.
RUN bun build scripts/migrate.ts scripts/make-admin.ts --target node --outdir dist-scripts --entry-naming '[name].mjs'
# The worker (src/worker) runs from the same image: `node worker.mjs`.
RUN bun build src/worker/main.ts --target node --outfile dist-scripts/worker.mjs

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /src/web/portal/.next/standalone ./
COPY --from=build /src/web/portal/.next/static ./.next/static
COPY --from=build /src/web/portal/dist-scripts ./
COPY --from=build /src/web/portal/drizzle ./drizzle
# Shown to admins in the portal. Last, so that a new version doesn't invalidate the layers above.
ARG APP_VERSION=
ARG APP_COMMIT=
ENV APP_VERSION=$APP_VERSION APP_COMMIT=$APP_COMMIT
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["sh", "-c", "node migrate.mjs && exec node server.js"]
