#!/bin/sh
# Builds an OpenWrt 25.12+ APK v3 package from a pre-built Linux binary using `apk mkpkg`
# (apk-tools v3). Run from agent/:
#
#   sh dist/build-apk.sh <version> <apk-arch> <binary-path> <output-apk>
#
# Example:
#   sh dist/build-apk.sh 0.4.6 x86_64 dist/build/looq-agent-linux dist/build/release/0.4.6/looq-agent_0.4.6_x86_64.apk
set -eu

[ $# -eq 4 ] || {
	echo "usage: $0 <version> <apk-arch> <binary-path> <output-apk>" >&2
	exit 2
}

ver=$1
arch=$2
bin=$3
out=$4
apk_tool=${APK_TOOL:-apk}

[ -f "$bin" ] || { echo "build-apk: binary not found: $bin" >&2; exit 1; }
command -v "$apk_tool" >/dev/null 2>&1 || { echo "build-apk: $apk_tool not found" >&2; exit 1; }

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

mkdir -p \
	"$stage/usr/sbin" \
	"$stage/etc/init.d" \
	"$stage/lib/upgrade/keep.d" \
	"$stage/usr/share/looq/plugins-available"

cp "$bin" "$stage/usr/sbin/looq-agent"
chmod 0755 "$stage/usr/sbin/looq-agent"

cp dist/apk/looq-agent.init "$stage/etc/init.d/looq-agent"
chmod 0755 "$stage/etc/init.d/looq-agent"

cp dist/apk/keep.d "$stage/lib/upgrade/keep.d/looq-agent"
chmod 0644 "$stage/lib/upgrade/keep.d/looq-agent"

cp dist/plugins/apk_updates "$stage/usr/share/looq/plugins-available/apk_updates"
chmod 0755 "$stage/usr/share/looq/plugins-available/apk_updates"

cp dist/plugins/http "$stage/usr/share/looq/plugins-available/http"
chmod 0755 "$stage/usr/share/looq/plugins-available/http"

mkdir -p "$(dirname "$out")"

"$apk_tool" mkpkg \
	--info "name:looq-agent" \
	--info "version:$ver" \
	--info "arch:$arch" \
	--info "description:Looq agent, pushes system metrics and plugin output to the Looq Hub." \
	--info "license:MIT" \
	--info "depends:ca-bundle" \
	--script "post-install:dist/apk/post-install" \
	--script "post-upgrade:dist/apk/post-upgrade" \
	--script "pre-deinstall:dist/apk/pre-deinstall" \
	--files "$stage" \
	--output "$out"
