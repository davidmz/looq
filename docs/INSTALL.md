# Installing Looq

**English** · [Русский](INSTALL.ru.md)

The Hub consists of two containers:

- `ghcr.io/davidmz/looq-server` — API, background jobs, and SQLite database;
- `ghcr.io/davidmz/looq-web` — web UI and bundled agent packages (`/agent/`).

By default, the Hub runs **behind an external reverse proxy** on the host (Caddy, nginx, Traefik, etc.) and binds only to `127.0.0.1:3000` (API) and `127.0.0.1:8080` (web). If your server does not have a reverse proxy, add the included `compose.tls.yml` so `looq-web` binds ports 80 and 443 directly and obtains a Let's Encrypt certificate itself.

## Requirements

- A server (`linux/amd64` or `linux/arm64`) with Docker and Docker Compose 2.20 or newer.
- A domain name pointing to the server.
- A reverse proxy on the host (such as Caddy or nginx) — or free ports 80 and 443 for built-in TLS (`compose.tls.yml`).
- Optional: an SMTP server for email and a Telegram bot for notifications.

## 1. Download Deployment Files

You do not need to clone the repository — a ready-to-use `looq-deploy.tar.gz` archive with pinned image tags is attached to every GitHub release:

```bash
sudo mkdir -p /opt/looq && cd /opt/looq
curl -fsSL https://github.com/davidmz/looq/releases/latest/download/looq-deploy.tar.gz | sudo tar -xz
```

The archive contains:

- `docker-compose.yml` — default stack (loopback ports on `127.0.0.1`);
- `compose.tls.yml` — optional override for built-in TLS on ports 80/443;
- `.env.example` — environment variable template;
- `Caddyfile.example` — ready-to-include config for a host-installed Caddy;
- `looq` — helper wrapper for service commands (`docker compose exec -T server looq …`);
- `update.sh` — updates Hub to the latest release (backs up, updates tags, pulls, and restarts);
- `offsite/` — script and systemd units for offsite backups (see [OPERATIONS.md](OPERATIONS.md#offsite-backups)).

## 2. Configure `.env` and Start the Hub

1. Create `.env` from the template:

   ```bash
   cp .env.example .env
   ```

2. Fill in the required settings in `.env`:
   - `LOOQ_PUBLIC_URL` — public URL of the Hub (e.g. `https://looq.example.com`);
   - `LOOQ_SECRET_KEY` — installation key used to encrypt secrets in the database (required; the server will not start without it):

     ```bash
     openssl rand -base64 32
     ```

     Store this key alongside your backups: without it, the Telegram bot token has to be re-entered.
   - `LOOQ_SERVER_PORT` and `LOOQ_WEB_PORT` — only if `3000` or `8080` on `127.0.0.1` are already in use.
   - `LOOQ_SMTP_URL` and `LOOQ_MAIL_FROM` — mail settings (optional; without mail, emails and password resets are disabled and invites are shared as links).

   All parameters with descriptions and defaults are listed in [`server/src/config.ts`](../server/src/config.ts).

3. Create the host backup directory. The server runs as `uid 1000` inside the container and will not start if this directory is missing:

   ```bash
   sudo install -d -o 1000 -g 1000 -m 0750 /srv/looq/backups
   ```

4. Start the stack:

   ```bash
   docker compose up -d --wait
   ```

## 3. Configure the Reverse Proxy

### Host Caddy

Copy `Caddyfile.example` into your Caddy config directory (or include it via `import` in `/etc/caddy/Caddyfile`), replace `looq.example.com` with your domain (and update ports if you changed them in `.env`), then reload Caddy:

```bash
sudo cp /opt/looq/Caddyfile.example /etc/caddy/conf.d/looq.caddy
sudo systemctl reload caddy
```

### Other Reverse Proxies (nginx, Traefik, HAProxy)

Configure HTTPS for your domain with the same routing:

- `/api/*` → `http://127.0.0.1:3000` (directly to `server`, not through `web`):
  - forward the real client IP in `X-Forwarded-For` (`LOOQ_TRUST_PROXY=1` is enabled in the container);
  - allow request bodies at least as large as `LOOQ_MAX_BODY` (1 MiB by default; in nginx, `client_max_body_size 2m;`).
- everything else (`/`) → `http://127.0.0.1:8080` (`web` serves the UI and bundled agent packages under `/agent/*`).

> Port `3000` is bound to `127.0.0.1` only. Do not expose it directly to the network, or anyone could spoof `X-Forwarded-For`.

### Alternative: Built-in TLS (No External Proxy)

If your server has no reverse proxy and ports 80 and 443 are free:

1. Uncomment `LOOQ_SITE` in `.env` and set it to your domain (`LOOQ_SITE=looq.example.com`).
2. Start the stack with the `compose.tls.yml` override:

   ```bash
   docker compose -f docker-compose.yml -f compose.tls.yml up -d --wait
   ```

To avoid passing both `-f` flags on every command, add this line to `.env`:

```text
COMPOSE_FILE=docker-compose.yml:compose.tls.yml
```

## 4. Create the First Administrator and Verify

1. While no users exist, the server logs a one-time invite link on every startup:

   ```bash
   docker compose logs server | grep "first administrator"
   ```

   Open the link in your browser to set the email, name, and password. You can also generate an admin invite for a specific email:

   ```bash
   ./looq create-admin you@example.com
   ```

2. Verify that the Hub responds through your domain:

   ```bash
   curl -s https://looq.example.com/api/v1/healthz
   ```

   Expected response: `{"status":"ok","version":…,"apiVersion":"1"}`.

The `./looq` script is shorthand for `docker compose exec -T server looq …`. Run it without arguments to list all service commands (`host`, `create-admin`, `backup`, `restore`).

## 5. Connect the First Agent

Agent packages (`.deb` for `amd64`/`arm64`, OpenWrt `.apk` for `x86_64`/`aarch64_generic`, Windows and FreeBSD binaries, `SHA256SUMS`, and install scripts) are bundled inside the `looq-web` image and served under `/agent/`.

1. In the web UI, go to **Hosts → Add host** (or run `./looq host add <name>`).
2. Copy the install command for the target OS:
   - **Debian / Ubuntu:** `curl … | sudo … sh` — installs the `.deb` package, exchanges the one-time code (valid for 10 minutes) for a token, and starts the `looq-agent` service. Running it again without a code upgrades the agent to the latest version.
   - **OpenWrt 25.12+ (`apk`):** `curl -fsSL 'https://HUB/agent/install.sh' | LOOQ_HUB='https://HUB' LOOQ_CODE='…' sh` (requires `curl`: `apk add curl`; already root, no `sudo`) — installs the `.apk` package, configures the `procd` service and `/lib/upgrade/keep.d/looq-agent`, and starts the agent. Running `curl -fsSL 'https://HUB/agent/install.sh' | sh` upgrades it.
   - **Windows (elevated PowerShell):** `$env:LOOQ_HUB='…'; $env:LOOQ_CODE='…'; irm '…/agent/install.ps1' | iex` — downloads `looq-agent-windows-amd64.exe`, verifies `SHA256SUMS`, exchanges the code for a token, and installs the Windows service.
   - **FreeBSD, other Linux distributions, or manual setup:** binaries are available in [GitHub Releases](https://github.com/davidmz/looq/releases); see [agent/README.md](../agent/README.md).
3. Within 10–20 seconds, the host appears on the home page with its first graphs.

### Plugins from the `.deb` / `.apk` Packages

The agent only runs files placed in `/etc/looq/plugins/`. Packaged plugins live in `/usr/share/looq/plugins-available/` and are enabled with a symlink:

```bash
sudo ln -s /usr/share/looq/plugins-available/<name> /etc/looq/plugins/<name>
```

A fresh `.deb` install enables `apt_updates`, `reboot_required`, and `docker`; a fresh OpenWrt `.apk` install enables `apk_updates`. Package upgrades never modify `/etc/looq/plugins/`: disabled plugins stay disabled, and newly added plugins are enabled manually. The agent rescans the directory every 10 seconds, so no restart is needed.

## Building Images from Source

To build images locally without GHCR (requires Docker and [just](https://just.systems)):

```bash
just build
```

To push locally built images to a server without a registry, use `just deploy <ssh-host>` or `docker save` / `docker load`.

## Next Steps

- **Maintenance, local and offsite backups, upgrades:** [OPERATIONS.md](OPERATIONS.md)
- **Custom plugins, tabular reports, and packaged plugins:** [PLUGINS.md](PLUGINS.md)
