#!/bin/sh
# Installs or updates the Looq agent on Debian, Ubuntu, and OpenWrt (25.12+, apk)
# from the Hub that serves this file:
#
#   curl -fsSL https://HUB/agent/install.sh | sudo LOOQ_HUB=https://HUB LOOQ_CODE=... sh
#   # OpenWrt (already root, no sudo):
#   curl -fsSL https://HUB/agent/install.sh | LOOQ_HUB=https://HUB LOOQ_CODE=... sh
#
# LOOQ_HUB      the Hub address; on an update it is read back from /etc/looq/agent.env
# LOOQ_CODE     the one-time code from the web client; swapped for the host token (first install,
#               or to give the host a new token); not needed to update an installed agent
# LOOQ_VERSION  install this version instead of the latest (also a downgrade)
#
# Run again to update: nothing happens when the installed version is already the latest.
set -eu

CONF=${LOOQ_CONF_DIR:-/etc/looq}
INIT=${LOOQ_INIT_SCRIPT:-/etc/init.d/looq-agent}

die() {
    echo "looq: $*" >&2
    exit 1
}

# All in a function and stdin closed: apt-get must not read the rest of the script from the pipe.
main() {
    [ "$(id -u)" = 0 ] || die "run as root (sudo)"
    if command -v dpkg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
        mode=deb
        for c in curl dpkg-query sha256sum; do
            command -v "$c" >/dev/null 2>&1 || die "$c not found: this installer is for Debian, Ubuntu, and OpenWrt (other systems: agent/README.md)"
        done
    elif command -v apk >/dev/null 2>&1; then
        mode=apk
        command -v curl >/dev/null 2>&1 || die "curl not found (on OpenWrt: apk add curl)"
        command -v sha256sum >/dev/null 2>&1 || die "sha256sum not found"
    else
        die "apt-get or apk not found: this installer is for Debian, Ubuntu, and OpenWrt (other systems: agent/README.md)"
    fi

    hub=${LOOQ_HUB:-}
    if [ -z "$hub" ] && [ -r "$CONF/agent.env" ]; then
        hub=$(sed -n 's/^LOOQ_HUB=//p' "$CONF/agent.env" | tail -n 1)
    fi
    [ -n "$hub" ] || die "LOOQ_HUB is not set"
    hub=${hub%/}

    code=${LOOQ_CODE:-}
    case $code in *[!A-Za-z0-9_-]*) die "LOOQ_CODE has unexpected characters" ;; esac
    # Fail before installing anything: a fresh install cannot work without a token.
    [ -n "$code" ] || [ -s "$CONF/token" ] || die "no token yet: set LOOQ_CODE (the command from the web client)"

    latest=${LOOQ_VERSION:-$(curl -fsS "$hub/agent/latest")} || die "cannot reach $hub"
    latest=$(printf %s "$latest" | tr -d '[:space:]')
    # the version goes into a URL and a file name
    case $latest in '' | [!0-9]* | *[!0-9A-Za-z.+~-]*) die "bad version: $latest" ;; esac

    changed=0
    if [ "$mode" = deb ]; then
        have=$(dpkg-query -W -f='${Version}' looq-agent 2>/dev/null || true)
    else
        have=$(apk list --installed --manifest looq-agent 2>/dev/null | awk '$1 == "looq-agent" { print $2; exit }' || true)
    fi
    if [ "$have" = "$latest" ]; then
        echo "looq-agent $have is up to date"
    else
        if [ "$mode" = deb ]; then
            arch=$(dpkg --print-architecture)
            pkg=looq-agent_${latest}_${arch}.deb
        else
            arch=$(apk --print-arch)
            pkg=looq-agent_${latest}_${arch}.apk
        fi
        tmp=$(mktemp -d)
        trap 'rm -rf "$tmp"' EXIT
        curl -fsS -o "$tmp/$pkg" "$hub/agent/$latest/$pkg" || die "no package $pkg on the Hub"
        curl -fsS -o "$tmp/SHA256SUMS" "$hub/agent/$latest/SHA256SUMS" || die "no SHA256SUMS on the Hub"
        (cd "$tmp" && grep -F -- "  $pkg" SHA256SUMS | sha256sum -c -) || die "checksum of $pkg does not match"
        if [ "$mode" = deb ]; then
            # Batch mode: no debconf questions, and needrestart (Ubuntu 22.04+) only lists the services
            # that wait for a restart after earlier upgrades instead of asking in a dialog; restarting
            # the administrator's services is not the business of an agent install.
            DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y --allow-downgrades "$tmp/$pkg"
        else
            apk add --allow-untrusted "$tmp/$pkg"
        fi
        changed=1
    fi

    if [ -n "$code" ]; then
        reply=$(curl -fsS -X POST -H 'content-type: application/json' -d "{\"code\":\"$code\"}" "$hub/api/v1/enroll") ||
            die "the Hub refused the code (used or expired?): make a new command in the web client"
        token=$(printf %s "$reply" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
        [ -n "$token" ] || die "unexpected answer from the Hub"
        mkdir -p "$CONF"
        : >"$CONF/token"
        if [ "$mode" = deb ]; then
            chgrp looq "$CONF/token"
            chmod 0640 "$CONF/token"
        else
            chmod 0600 "$CONF/token"
        fi
        printf '%s\n' "$token" >"$CONF/token"
        printf 'LOOQ_HUB=%s\n' "$hub" >"$CONF/agent.env"
        changed=1
    fi

    if [ "$changed" = 1 ]; then
        if [ "$mode" = deb ]; then
            systemctl enable looq-agent >/dev/null 2>&1 || true
            systemctl restart looq-agent
        else
            "$INIT" enable >/dev/null 2>&1 || true
            "$INIT" restart
        fi
        echo "looq-agent is installed and running"
    fi
}

main </dev/null
