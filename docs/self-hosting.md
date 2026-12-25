# Self-Hosting Seshat (`seshat-server`)

`seshat-server` is a single lightweight Rust binary (~20–50 MB RAM) backed by SQLite. It serves both:
- the **Local-First Sync API** (HTTP Push/Pull + Live WebSocket) for Desktop & Mobile clients, and
- the **Web UI / Installable PWA** (for browsers, iOS Safari, and mobile quick access).

---

## 1. Quick Start with Docker Compose

```bash
# 1. Create your environment file
cp .env.example .env

# 2. Generate a strong sync token (required — fail-closed without token!)
sed -i "s|change-me-generate-with-openssl-rand-hex-32|$(openssl rand -hex 32)|" .env

# 3. Build and start (or switch `docker-compose.yml` to `image: ghcr.io/perankh27/seshat-server:latest`)
docker compose up -d --build

# 4. Verify health
curl http://localhost:8080/health
```

Open `http://localhost:8080` in your browser and enter your `SESHAT_SYNC_TOKEN` to unlock the Web UI, or enter the URL + token in the Seshat Desktop / Android Sync settings.

> **Security Note:** Always put `seshat-server` behind an HTTPS reverse proxy (such as Caddy, Traefik, or Nginx) before exposing it to the internet.

---

## 2. Reverse Proxy Examples (HTTPS + WebSocket)

### Caddy (automatic HTTPS)
```caddyfile
seshat.example.com {
    reverse_proxy seshat-server:8080
}
```
Caddy automatically proxies WebSocket upgrades (`/api/v1/sync/ws`).

### Nginx
```nginx
server {
    listen 443 ssl http2;
    server_name seshat.example.com;

    # ssl_certificate / ssl_certificate_key ...

    client_max_body_size 25M;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

---

## 3. Environment Variables

| Variable | Required | Default | Description |
| --- | :---: | --- | --- |
| `SESHAT_SYNC_TOKEN` | **Yes** | *(none)* | Shared bearer token. If unset, `/api/v1/*` responds with `503` (fail-closed). |
| `SESHAT_DATA_DIR` | No | `/data` | Directory where `seshat-sync.db` and `seshat-view.db` are stored. |
| `SESHAT_WEB_DIR` | No | `/app/web` | Directory containing the built Web UI / PWA assets. |
| `SESHAT_PORT` / `PORT` | No | `8080` | Listening port (`SESHAT_PORT` takes precedence over `PORT`). |
| `SESHAT_PUBLIC_URL` | No | *(empty)* | Public URL used for deep-links in optional CalDAV calendar/task sync. |
| `RUST_LOG` | No | `info` | Log level (`error`, `warn`, `info`, `debug`). |
| `NEXTCLOUD_*` | No | *(disabled)* | Optional Nextcloud CalDAV integration (see `.env.example`). |

---

## 4. Backups

All server state lives in the `/data` volume (`seshat-sync.db` + `seshat-view.db`).
Because SQLite runs in WAL mode, use SQLite's online `.backup` command (or stop the container briefly) rather than copying raw files mid-write:

```bash
docker exec seshat-server sqlite3 /data/seshat-sync.db ".backup /data/seshat-sync.bak.db"
```
(Or use the provided `deployment/backup.sh` for automated daily compressed `.tar.gz` backups with retention.)

---

## 5. Managed / 1-Click Cloud Options (PaaS)

Because `seshat-server` respects the standard `PORT` environment variable, provides a `/health` endpoint, and only requires a single persistent `/data` volume, it runs cleanly on:
- **PikaPods** (once published to GHCR & PikaPods catalog)
- **Railway / Render / Fly.io** (attach a persistent volume at `/data` and set `SESHAT_SYNC_TOKEN`)
- **Coolify / Portainer / CapRover** (point directly to `docker-compose.yml`)
