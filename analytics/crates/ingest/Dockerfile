# Build context: analytics/ (needs schema/ and db/migrations/)
#   docker build -f crates/ingest/Dockerfile .

FROM rust:1.100-slim-trixie AS build
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/src/target,sharing=locked \
    cargo build --release --locked -p ingest \
    && cp target/release/ingest /usr/local/bin/ingest

FROM debian:trixie-slim
COPY --from=build /usr/local/bin/ingest /usr/local/bin/ingest
# Shown to admins in the portal. Last, so that a new version doesn't invalidate the layers above.
ARG APP_VERSION=
ARG APP_COMMIT=
ENV APP_VERSION=$APP_VERSION APP_COMMIT=$APP_COMMIT
USER nobody
ENTRYPOINT ["ingest"]
