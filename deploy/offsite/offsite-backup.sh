#!/bin/sh
# Off-site backup of Looq into a restic repository on Backblaze B2 (docs/INSTALL.md, "Off-site backups"):
# the backups the server makes in /srv/looq and the .env with LOOQ_SECRET_KEY. The server is not stopped:
# only finished copies are taken. Run by offsite-backup.timer, settings in /etc/looq/offsite-backup.env.
# Snapshots are kept 30 days; on Sundays restic frees space and checks the repository.
set -eu

hc() { [ -z "${HC_URL:-}" ] || curl -fsS -m 10 --retry 3 -o /dev/null "$HC_URL$1" || true; }
trap 'hc /fail' EXIT
hc /start

restic backup /srv/looq "${LOOQ_DIR:-/opt/looq}/.env"
restic forget --keep-within 30d

if [ "$(date +%u)" = 7 ]; then
  restic prune
  restic check
fi

trap - EXIT
hc ""
