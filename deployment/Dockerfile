# Stage 1: Build Seshat Web UI (React + TypeScript + TipTap)
FROM docker.io/library/node:22-slim AS web-builder

WORKDIR /web
RUN corepack enable && corepack prepare pnpm@11.20.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY docs/USER_GUIDE.md docs/USER_GUIDE.de.md ./docs/
COPY src ./src

RUN pnpm install --frozen-lockfile && pnpm build

# Stage 2: Build seshat-server (shares seshat-core, zero GTK/WebKit deps)
FROM docker.io/library/rust:1-slim-bookworm AS rust-builder

WORKDIR /build

COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY src-tauri ./src-tauri

RUN cargo build --release --locked -p seshat-server

# Stage 3: Minimal runtime image serving both Web UI (/) and Sync/Web API (/api/v1/*)
FROM docker.io/library/debian:bookworm-slim AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl openssh-client tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data /app/web

COPY --from=rust-builder /build/target/release/seshat-server /usr/local/bin/seshat-server
COPY --from=web-builder /web/dist /app/web

LABEL org.opencontainers.image.title="Seshat Sync Server" \
      org.opencontainers.image.description="Local-first bitemporal knowledge, notes, and time-series sync server + PWA" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"

ENV SESHAT_DATA_DIR=/data
ENV SESHAT_WEB_DIR=/app/web
ENV SESHAT_PORT=8080
ENV RUST_LOG=info

VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${SESHAT_PORT:-${PORT:-8080}}/health" || exit 1

ENTRYPOINT ["/usr/local/bin/seshat-server"]
