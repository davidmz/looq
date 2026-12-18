# Operating Looq Hub

**English** · [Русский](OPERATIONS.ru.md)

This guide covers day-to-day maintenance of an installed Hub: upgrades, local and offsite backups, restore, data retention, email and Telegram setup, and running a second agent on the same machine.

## Upgrades and Rollback

The quickest way to upgrade is with `update.sh` next to `docker-compose.yml`:

```bash
./update.sh           # update to the latest GitHub release
./update.sh 0.4.2     # or pin a specific version
```

It runs a backup, updates the `looq-server` and `looq-web` tags in `docker-compose.yml`, pulls the new images (restoring `docker-compose.yml` if the pull fails), and restarts the stack with `docker compose up -d --wait`. If you use `compose.tls.yml`, set `COMPOSE_FILE=docker-compose.yml:compose.tls.yml` in `.env` so `update.sh` picks it up automatically.

Or manually:

1. Create a backup before upgrading:

   ```bash
   ./looq backup
   ```

2. Update the `ghcr.io/davidmz/looq-server` and `ghcr.io/davidmz/looq-web` tags in `docker-compose.yml`, pull the images, and restart the stack:

   ```bash
   docker compose pull
   docker compose up -d --wait
   ```

   *(If you use built-in TLS without `COMPOSE_FILE` in `.env`, pass `-f docker-compose.yml -f compose.tls.yml`.)*

Database migrations run automatically on startup. If an open browser tab is older than the server's major API version, the UI prompts to reload the page.

**Agent versioning.** The agent is versioned independently from the Hub (`agent/VERSION`). Upgrading the Hub does not require upgrading agents on monitored hosts unless a release also bumps the agent version — when it does, the Hub UI flags hosts running an older agent.

**Rollback.** Previous images remain in local Docker (`docker image ls ghcr.io/davidmz/looq-server`). Restore the old tags in `docker-compose.yml` and run `docker compose up -d`. Migrations are forward-only: if the newer release included a database migration, restore the pre-upgrade backup before starting the older image.

**Standalone Node.js bundle.** Run commands as the `looq` service user from `/opt/looq` so `.env` is found and the database and backups remain owned by `looq`. Create a backup, stop the service, remove the old web assets and migrations, unpack the new bundle, then start the service again. Removing `web/` and `migrations/` first prevents stale hashed assets or removed migration files; `.env`, `agent/`, and `LOOQ_DATA_DIR` are left intact:

```bash
cd /opt/looq
sudo -u looq node looq-hub.mjs backup
sudo systemctl stop looq
sudo rm -rf /opt/looq/web /opt/looq/migrations
curl -fsSL https://github.com/davidmz/looq/releases/latest/download/looq-hub.tar.gz | sudo tar -xz --no-same-owner --strip-components=1 -C /opt/looq
sudo systemctl start looq
```

## Backups

The server creates an automatic backup once a day (`LOOQ_MAINTENANCE_HOUR`, default `03:00` UTC) and keeps the last `LOOQ_BACKUP_KEEP` (7) automatic backups. Manual backups are never rotated. Every backup is verified immediately after creation.

Backups live on the host in `/srv/looq/backups` (outside the `looq-data` volume). Each backup is a directory containing a gzip-compressed `hub.db.gz`, `manifest.json`, and the verification result (older uncompressed `hub.db` copies can still be verified and restored).

```bash
./looq backup         # create a backup now (while the server is running)
./looq backup list    # list backups
./looq backup verify  # re-verify the latest backup
```

Administrators can also run these actions in the web UI under **System → Backups**.

> Backups contain password hashes and the encrypted Telegram bot token; protect `/srv/looq/backups` with the same care as the database. Store `LOOQ_SECRET_KEY` from `.env` separately alongside your backups.

### Offsite Backups

To survive losing the server, you can back up `/srv/looq` and `.env` daily to an encrypted `restic` repository on Backblaze B2 or any S3-compatible storage. Ready-to-use files are included in `looq-deploy.tar.gz` (`/opt/looq/offsite/`, or [`deploy/offsite/`](../deploy/offsite/) in the repo):

- `offsite-backup.sh` — creates a `restic` snapshot, forgets snapshots older than 30 days, runs `restic prune` and `restic check` on Sundays, and optionally pings `HC_URL` (healthchecks.io).
- `offsite-backup.service` and `offsite-backup.timer` — runs daily at `05:00` UTC (two hours after the Hub's nightly backup).
- `offsite-backup.env.example` — template for `/etc/looq/offsite-backup.env` (includes an S3 example as an alternative to B2).

Setup for Backblaze B2:

1. Create a private bucket (e.g. `looq-offsite`) and set Lifecycle Settings to keep prior versions for 30 days.
2. Create an application key without `deleteFiles` via `b2 CLI`, so deleted snapshots remain recoverable even if the server is compromised:

   ```bash
   b2 key create --bucket looq-offsite looq-offsite listBuckets,listFiles,readFiles,writeFiles
   ```

3. Install `restic` 0.15+, copy `offsite-backup.env.example` to `/etc/looq/offsite-backup.env` (`chmod 600`), and fill it in. Keep the repository password and B2 key off the server as well.
4. Install the script and systemd units as `root` (from `/opt/looq`):

   ```bash
   install -m 0755 offsite/offsite-backup.sh /usr/local/bin/looq-offsite-backup
   cp offsite/offsite-backup.service /etc/systemd/system/looq-offsite-backup.service
   cp offsite/offsite-backup.timer /etc/systemd/system/looq-offsite-backup.timer
   systemctl daemon-reload
   set -a && . /etc/looq/offsite-backup.env && set +a && restic init
   systemctl start looq-offsite-backup && journalctl -u looq-offsite-backup -n 30
   systemctl enable --now looq-offsite-backup.timer
   ```

**Restoring from restic on a new server:**

```bash
set -a && . /etc/looq/offsite-backup.env && set +a
restic restore latest --target /
```

Then place `docker-compose.yml` and `looq` next to `.env`, pull the images, and restore the backup as described below.

## Restoring from a Backup

Restore runs while the server container is stopped. The command verifies the backup first and leaves the database untouched if verification fails; the current database is moved aside to `/data/pre-restore-<id>/`.

```bash
docker compose stop server
docker compose run --rm --no-deps server looq restore <id>
docker compose start server
```

For a standalone Node.js installation, stop the service, run `cd /opt/looq && sudo -u looq node looq-hub.mjs restore <id>`, then start the service again.

When migrating to a new server:

1. Install Looq with the same `LOOQ_SECRET_KEY`.
2. Stop the server and copy the backup directory owned by `1000:1000`:

   ```bash
   docker compose stop server
   sudo cp -r ./backups/<id> /srv/looq/backups/
   sudo chown -R 1000:1000 /srv/looq/backups/<id>
   docker compose run --rm --no-deps server looq restore <id>
   docker compose start server
   ```

A backup made by a newer server version cannot be restored by an older one — upgrade the image first. Once you verify everything is intact, remove the old data directory:

```bash
docker compose run --rm --no-deps --entrypoint sh server -c "rm -rf /data/pre-restore-*"
```

## Retention, Rollups, and Database Maintenance

Metrics are stored in SQLite and automatically rolled up along the chain `raw samples → 5 minutes → 1 hour → 1 day`:

| Level | Variable | Default | Graph range |
|---|---|---|---|
| Raw samples (`samples`) | `LOOQ_RETAIN_RAW_HOURS` | 24 h | up to 3 h |
| 5 minutes (`rollup_5m`) | `LOOQ_RETAIN_5M_DAYS` | 30 days | up to 3.5 days |
| 1 hour (`rollup_1h`) | `LOOQ_RETAIN_1H_DAYS` | 365 days (1 year) | up to 6 weeks |
| 1 day (`rollup_1d`) | `LOOQ_RETAIN_1D_DAYS` | 0 (forever) | over 6 weeks |

- On longer ranges, rollups end at the last closed interval, so the most recent minutes (or hours on a yearly graph) appear once that interval closes.
- Every `LOOQ_VACUUM_DAYS` (30) days at night, the server runs `VACUUM` (if enough free disk space is available). During `VACUUM`, metric ingestion and write requests return `503`; agents buffer up to an hour of samples and send them once maintenance finishes.
- For 10 hosts × 20 series, the steady-state database is around 650 MB (~4.5 GB including 7 backups).

## Email and Telegram

- **Email (SMTP):** configured in `.env` via `LOOQ_SMTP_URL` and `LOOQ_MAIL_FROM`. Used for notifications, invites, and password resets. Without SMTP, invite links are shared manually.
- **Telegram:** the administrator enters the bot token in the web UI (**System → Telegram**). The token is stored encrypted in the database using `LOOQ_SECRET_KEY`. If the server cannot reach `api.telegram.org` directly, set `LOOQ_TELEGRAM_PROXY` in `.env`.

## Running a Second Agent on the Same Machine

Business or application metrics can be placed on a separate "host" in the UI. Create it via **Add host**, but **do not** run the install script (it would overwrite the primary agent's token). Instead, run a second instance with its own token, plugin directory, and `--no-builtin`:

```bash
sudo install -d -m 0755 /etc/looq/app-plugins
sudo install -m 0640 -g looq /dev/null /etc/looq/app.token   # paste the token here
systemctl cat looq-agent | sed \
  -e 's/^Description=.*/Description=Looq agent (app)/' \
  -e 's|--token-file [^ ]*|--token-file /etc/looq/app.token --plugins /etc/looq/app-plugins --no-builtin|' \
  | sudo tee /etc/systemd/system/looq-agent-app.service
sudo systemctl enable --now looq-agent-app
```

After upgrading the `.deb` package, restart the extra service manually (`sudo systemctl restart looq-agent-app`).
