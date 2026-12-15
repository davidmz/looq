#!/bin/sh
# Update Looq Hub to the latest GitHub release (or a given version) and restart Docker Compose:
#   ./update.sh           # latest release from GitHub
#   ./update.sh 0.4.2     # specific version
set -eu

cd "$(dirname "$0")"

[ -f docker-compose.yml ] || { echo "docker-compose.yml not found in $(pwd)" >&2; exit 1; }

repo="${LOOQ_REPO:-davidmz/looq}"

if [ $# -ge 1 ]; then
  ver="${1#v}"
else
  url=$(curl -fsS -o /dev/null -w '%{redirect_url}' "https://github.com/${repo}/releases/latest")
  ver="${url##*/}"
  ver="${ver#v}"
fi

case "$ver" in
  [0-9]*) ;;
  *) echo "Invalid version: '$ver'" >&2; exit 1 ;;
esac
case "$ver" in
  *[!0-9A-Za-z.-]*) echo "Invalid version: '$ver'" >&2; exit 1 ;;
esac

current=$(sed -n 's|^[[:space:]]*image:[[:space:]]*.*looq-server:\([^[:space:]]*\).*|\1|p' docker-compose.yml | head -n 1)
if [ "$current" = "$ver" ]; then
  echo "Already on $ver"
  exit 0
fi

echo "Updating Looq Hub: ${current:-unknown} -> $ver"

docker compose exec -T server looq backup

tmp=$(mktemp ./docker-compose.yml.XXXXXX)
bak=$(mktemp ./docker-compose.yml.bak.XXXXXX)
trap 'rm -f "$tmp" "$bak"' EXIT

cp docker-compose.yml "$bak"
sed \
  -e "s|^\([[:space:]]*image:[[:space:]]*.*looq-server:\)[^[:space:]]*|\1${ver}|" \
  -e "s|^\([[:space:]]*image:[[:space:]]*.*looq-web:\)[^[:space:]]*|\1${ver}|" \
  docker-compose.yml > "$tmp"
mv "$tmp" docker-compose.yml

if ! docker compose pull; then
  mv "$bak" docker-compose.yml
  exit 1
fi
rm -f "$bak"

docker compose up -d --wait
echo "Updated to $ver"
