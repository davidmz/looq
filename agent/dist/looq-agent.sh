#!/bin/sh
# Looq agent in POSIX shell (docs/ARCHITECTURE.md §5.6): the built-in metrics of
# docs/BUILTIN_METRICS.md for Linux and FreeBSD (11 included) plus the plugins, pushed
# to the Hub every 10 s. A drop-in for the Go binary: the same flags, graph ids, titles
# and units, so it runs from looq_agent.rc or the systemd unit as /usr/local/bin/looq-agent.
# What it leaves out (buffer, retries, plugin intervals and overrides) is in agent/README.md.
#
# Needs sh, awk, curl and timeout; on Linux also stat -f and readlink, on FreeBSD only the
# base system (sysctl, iostat, geom, netstat, swapinfo, df, mount). FreeBSD's fetch cannot
# POST, so curl comes from pkg there.
#
# LOOQ_ROOT (tests only) moves /proc, /sys, /dev and /etc on Linux to a fake tree.

set -u
export LC_ALL=C # awk prints numbers with a dot and treats names as bytes
PATH=$PATH:/sbin:/usr/sbin:/usr/local/sbin:/usr/local/bin
VERSION=0.2.0-sh
ROOT=${LOOQ_ROOT:-}

usage() {
	echo "usage: looq-agent [--hub URL] [--token-file PATH] [--plugins DIR] [--plugin-timeout SEC] [--no-builtin] [--print]" >&2
	exit 2
}

hub=${LOOQ_HUB:-} token_file= plugins=${LOOQ_PLUGINS:-} timeout=${LOOQ_PLUGIN_TIMEOUT:-5} print= nobuiltin=
while [ $# -gt 0 ]; do
	case $1 in
	--hub) [ $# -ge 2 ] || usage; hub=$2; shift ;;
	--token-file) [ $# -ge 2 ] || usage; token_file=$2; shift ;;
	--plugins) [ $# -ge 2 ] || usage; plugins=$2; shift ;;
	--plugin-timeout) [ $# -ge 2 ] || usage; timeout=$2; shift ;;
	--no-builtin) nobuiltin=1 ;;
	--print) print=1 ;;
	*) usage ;;
	esac
	shift
done

os=$(uname -s)
case $os in
Linux) collect=linux; : "${plugins:=/etc/looq/plugins}" ;;
FreeBSD) collect=freebsd; : "${plugins:=/usr/local/etc/looq/plugins}" ;;
*) echo "looq-agent: $os is not supported" >&2; exit 1 ;;
esac
[ -n "$nobuiltin" ] && collect=: # plugins only; the bare @ts still keeps the host up

# Agent metadata the way the Go agent sends it (GOOS and GOARCH names).
case $(uname -m) in
x86_64) arch=amd64 ;;
aarch64) arch=arm64 ;;
i?86) arch=386 ;;
armv*) arch=arm ;;
*) arch=$(uname -m) ;;
esac
os_version=$(uname -r)
if [ "$os" = Linux ]; then
	pretty=$(sed -n 's/^PRETTY_NAME=//p' "$ROOT/etc/os-release" "$ROOT/usr/lib/os-release" 2>/dev/null | head -n 1 | tr -d "\"'")
	[ -n "$pretty" ] && os_version="$pretty, kernel $os_version"
fi

# tag T cmd...: the command's output with every line prefixed by "T ", for one awk to read.
tag() {
	t=$1
	shift
	"$@" | sed "s/^/$t /"
}

zpools() {
	command -v zpool >/dev/null && timeout "$timeout" zpool list -Hp -o name,size,alloc,free
}

# Graph builders shared by both OSes; the same ids, titles and units as
# agent/internal/builtin/graphs.go. Input lines are "T rest", T says where they came from.
LIB=$(cat <<'EOF'
{ t = $1; $0 = substr($0, length(t) + 2) }

# FNV-1a 32 of s as 8 hex digits, in doubles: awk has no integers or xor.
function fnv(s,   h, i, c, b, x, bit) {
	if (!ORDS) { for (i = 1; i < 256; i++) ORD[sprintf("%c", i)] = i; ORDS = 1 }
	h = 2166136261
	for (i = 1; i <= length(s); i++) {
		c = ORD[substr(s, i, 1)] + 0
		b = h % 256
		x = 0
		for (bit = 1; bit < 256; bit *= 2) if ((int(b / bit) + int(c / bit)) % 2 == 1) x += bit
		h = h - b + x
		h = (h * 403 + (h % 256) * 16777216) % 4294967296 # h * 16777619 mod 2^32, exact
	}
	return sprintf("%04x%04x", int(h / 65536), h % 65536) # %x overflows above 2^31 in mawk
}
# BUILTIN_METRICS §1.1: the id of a system name, unique within set.
function uid(s, set,   i) {
	if (s == "/") i = "root"
	else { i = tolower(s); gsub(/[^a-z0-9]+/, "_", i); gsub(/^_+/, "", i); gsub(/_+$/, "", i) }
	if (i == "" || ((set, i) in USED)) i = "h" fnv(s)
	USED[set, i] = 1
	return i
}
# First 12 hex digits of the md5 of s, the disk id from its persistent identifier.
function md5(s,   cmd, h) {
	if (index(s, "'")) return ""
	cmd = "printf %s '" s "' | " MD5
	cmd | getline h
	close(cmd)
	return substr(h, 1, 12)
}
# A number as the Hub reads it; print would give 1.23457e+12 for big ones.
function num(v,   s) {
	if (v == int(v)) return sprintf("%.0f", v)
	s = sprintf("%.6f", v)
	sub(/0+$/, "", s)
	sub(/\.$/, "", s)
	return s
}
function round(v, d,   p) { p = 10 ^ d; return int(v * p + (v < 0 ? -0.5 : 0.5)) / p }
function pct(part, whole) { return whole == 0 ? "U" : num(round(part / whole * 100, 1)) }
function order(K, n, O,   i, j, x) {
	for (i = 1; i <= n; i++) O[i] = i
	for (i = 2; i <= n; i++) {
		x = O[i]
		for (j = i - 1; j > 0 && (K[O[j]] "") > (K[x] ""); j--) O[j + 1] = O[j]
		O[j + 1] = x
	}
}

function head(id, title, vlabel, category) {
	print "graph " id
	print "title " title
	if (vlabel != "") print "vlabel " vlabel
	print "category " category
}
function gauge(f, v) { print f ".value " v }
function counter(f, v) { print f ".type COUNTER"; print f ".value " v }
function cpuhead() { print "@plugin cpu"; head("cpu", "CPU usage", "%", "system"); print "stack yes"; print "share yes" }
function load(l1, l5, l15) {
	print "@plugin load"
	head("load", "Load average", "", "system")
	gauge("load1", l1); gauge("load5", l5); gauge("load15", l15)
}
function memory(used, avail) {
	print "@plugin memory"
	head("memory", "Memory", "bytes", "system"); print "base 1024"; print "stack yes"
	gauge("used", used); gauge("available", avail)
	head("memory_detail", "Memory details", "bytes", "system"); print "base 1024"; print "stack yes"
}
function swap(used, free) {
	print "@plugin swap"
	head("swap", "Swap", "bytes", "system"); print "base 1024"; print "stack yes"
	gauge("used", num(used)); gauge("free", num(free))
}
function swapio(in_, out) {
	head("swap_io", "Swap activity", "bytes/s", "system"); print "base 1024"
	counter("in", num(in_)); counter("out", num(out))
}
function uptime(sec) {
	print "@plugin uptime"
	head("uptime", "Uptime", "days", "system"); print "interval 60"
	gauge("uptime", num(round(sec / 86400, 2)))
}

# df: mounts first, then pools (zpool list -Hp -o name,size,alloc,free), as the Go agent.
function dfadd(name, label, p, title, used, reserved, free) {
	ND++
	DID[ND] = uid(name, "df"); DL[ND] = label; DP[ND] = p; DT[ND] = title
	DU[ND] = used; DR[ND] = reserved; DF[ND] = free
}
function dfmount(m, total, used, free) { dfadd(m, m, pct(used, used + free), "Disk " m, used, total - used - free, free) }
function dfpools(   i, f) {
	for (i = 1; i <= NZ; i++)
		if (split(ZP[i], f, "\t") == 4) dfadd(f[1], f[1] " (zpool)", pct(f[3], f[2]), "ZFS pool " f[1], f[3], "", f[4])
}
function dfprint(   i) {
	if (!ND) return
	print "@plugin df"
	head("df", "Disk usage", "%", "disk"); print "interval 60"
	for (i = 1; i <= ND; i++) {
		print DID[i] ".label " DL[i]
		gauge(DID[i], DP[i])
		print DID[i] ".warning >90"
		print DID[i] ".critical >95"
	}
	for (i = 1; i <= ND; i++) {
		head("df_" DID[i], DT[i], "bytes", "disk"); print "base 1024"; print "stack yes"; print "interval 60"
		gauge("used", num(DU[i]))
		if (DR[i] != "") gauge("reserved", num(DR[i]))
		gauge("free", num(DF[i]))
	}
}

# Disks: busy is in hundredths of a second, so its rate is percent.
function diskadd(name, ident, shown, read, write, busy) {
	NK++
	KN[NK] = name; KI[NK] = ident; KS[NK] = shown; KR[NK] = read; KW[NK] = write; KB[NK] = busy
}
function diskprint(   O, j, i, id, title, busy) {
	if (!NK) return
	order(KN, NK, O)
	print "@plugin diskio"
	for (j = 1; j <= NK; j++) {
		i = O[j]
		id = KI[i] != "" ? md5(KI[i]) : ""
		title = "Disk I/O " KN[i]
		if (id != "" && !(("disk", id) in USED)) { USED["disk", id] = 1; title = title " (" KS[i] ")" }
		else id = uid(KN[i], "disk")
		head("diskio_" id, title, "bytes/s", "disk"); print "base 1024"
		counter("read", num(KR[i])); counter("write", num(KW[i]))
		busy = busy id ".label " KN[i] "\n" id ".type COUNTER\n" id ".value " num(KB[i]) "\n"
	}
	head("diskbusy", "Disk busy", "%", "disk")
	printf "%s", busy
}

# Interfaces, sorted by name; neterr only on the slow tick.
function ifadd(name, in_, out, ie, oe, id, od) {
	NI++
	IN[NI] = name; II[NI] = in_; IO[NI] = out; IE[NI] = ie; OE[NI] = oe; ID[NI] = id; OD[NI] = od
}
# A bridge named by Docker itself (docker0, br-<12 hex>) that the docker-networks snapshot does not
# know yet waits for it: under its raw name it would leave a graph that goes silent.
function ifwait(name) {
	return HAVEKEY && !(name in NETKEY) && (name == "docker0" || name ~ /^br-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]$/)
}
function netprint(   O, j, i, id) {
	if (!NI) return
	order(IN, NI, O)
	print "@plugin net"
	for (j = 1; j <= NI; j++) {
		i = O[j]
		if (ifwait(IN[i])) continue
		id = IN[i] in NETKEY ? "docker_" md5(NETKEY[IN[i]]) : uid(IN[i], "net")
		head("net_" id, "Network " (IN[i] in NETKEY ? NETKEY[IN[i]] : IN[i]), "bit/s", "network")
		counter("in", num(II[i] * 8)); counter("out", num(IO[i] * 8))
	}
	if (!SLOW) return
	print "@plugin neterr"
	for (j = 1; j <= NI; j++) {
		i = O[j]
		if (ifwait(IN[i])) continue
		id = IN[i] in NETKEY ? "docker_" md5(NETKEY[IN[i]]) : uid(IN[i], "neterr")
		head("neterr_" id, "Network errors " (IN[i] in NETKEY ? NETKEY[IN[i]] : IN[i]), "packets/s", "network"); print "interval 60"
		counter("in_errors", num(IE[i])); counter("out_errors", num(OE[i]))
		counter("in_drops", num(ID[i])); counter("out_drops", num(OD[i]))
	}
}
EOF
)

# Linux: BUILTIN_METRICS §2, the same files and filters as collect_linux.go.
LINUX=$(cat <<'EOF'
function rank(n) {
	if (n ~ /^(wwn-|eui\.|nvme-eui\.)/) return 1
	if (n ~ /^(ata-|nvme-|virtio-|scsi-)/) return 0
	return 2
}
# The identifying part of a by-id link: "ata-Samsung_SSD_870_EVO_1TB_S6PTNX0R123456" -> "S6PTNX0R123456".
function serial(link,   i) {
	i = index(link, "-")
	if (!i) return ""
	link = substr(link, i + 1)
	while ((i = index(link, "_"))) link = substr(link, i + 1)
	return link
}
t == "C" { if ($1 == "cpu") for (i = 2; i <= NF; i++) cpu[i - 2] = $i; else if ($1 ~ /^cpu[0-9]/) ncpu++; next }
t == "A" { l1 = $1; l5 = $2; l15 = $3; next }
t == "M" { k = $1; sub(/:$/, "", k); mem[k] = $2 * ($3 == "kB" ? 1024 : 1); next }
t == "V" { vm[$1] = $2; nvm++; next }
t == "U" { up = $1; next }
t == "D" { if (NF >= 13) ds[$3] = $6 " " $10 " " $13; next }
t == "N" {
	i = index($0, ":")
	if (!i) next
	n = substr($0, 1, i - 1)
	gsub(/[ \t]/, "", n)
	if (split(substr($0, i + 1), f, " ") < 16 || n == "lo" || n ~ /^(veth|vnet|tap|cali)/) next
	ifadd(n, f[1], f[9], f[3], f[11], f[4], f[12])
	next
}
t == "K" { HAVEKEY = 1; if (NF == 2) NETKEY[$1] = $2; next }
t == "B" { blk[++nb] = $1; next }
t == "L" { if (!($2 in best) || rank($1) < rank(best[$2]) || (rank($1) == rank(best[$2]) && $1 < best[$2])) best[$2] = $1; next }
t == "F" { m = $0; sub(/^[^ ]+ [^ ]+ [^ ]+ [^ ]+ /, "", m); dfmount(m, $1 * $4, ($1 - $2) * $4, $3 * $4); next }
t == "Z" { ZP[++NZ] = $0; next }
END {
	if (ncpu) {
		cpuhead()
		# /proc/stat: user nice system idle iowait irq softirq steal; guest is inside user already
		split("system 2 user 0 nice 1 irq 5 softirq 6 iowait 4 steal 7 idle 3", o, " ")
		for (i = 1; i < 16; i += 2) if (o[i + 1] in cpu) counter(o[i], num(cpu[o[i + 1]] / ncpu))
	}
	if (l1 != "") load(num(l1), num(l5), num(l15))
	if ("MemTotal" in mem) {
		if ("MemAvailable" in mem) memory(num(mem["MemTotal"] - mem["MemAvailable"]), num(mem["MemAvailable"]))
		else memory("U", "U") # kernels before 3.14
		cached = mem["Cached"] + mem["SReclaimable"]
		gauge("apps", num(mem["MemTotal"] - mem["MemFree"] - mem["Buffers"] - cached))
		gauge("buffers", num(mem["Buffers"])); gauge("cached", num(cached)); gauge("free", num(mem["MemFree"]))
	}
	if (mem["SwapTotal"] > 0) {
		swap(mem["SwapTotal"] - mem["SwapFree"], mem["SwapFree"])
		if (nvm) swapio(vm["pswpin"] * PAGE, vm["pswpout"] * PAGE)
	}
	if (up != "") uptime(up)
	dfpools()
	dfprint()
	# whole disks; virtual ones are counted on the disks below them. Sectors here are always 512 bytes.
	for (i = 1; i <= nb; i++) {
		d = blk[i]
		if (!(d in ds) || d ~ /^(loop|ram|zram|sr|dm-|md)/) continue
		split(ds[d], s, " ")
		diskadd(d, best[d], serial(best[d]), s[1] * 512, s[2] * 512, s[3] / 10)
	}
	diskprint()
	netprint()
}
EOF
)

# Mount points for df: types that need a device, no squashfs or zfs (pools go apart), no
# bind mounts (a device seen before). Network file systems are nodev, so statfs never hangs.
linux_mounts() {
	awk 'NR == FNR { if (NF == 1) block[$1] = 1; next }
		($3 in block) && $3 != "squashfs" && $3 != "zfs" && !($1 in seen) {
			seen[$1] = 1; m = $2
			gsub(/\\040/, " ", m); gsub(/\\011/, "\t", m); gsub(/\\134/, "\\", m)
			print m
		}' "$ROOT/proc/filesystems" "$ROOT/proc/self/mounts"
}

linux() {
	{
		tag C cat "$ROOT/proc/stat"
		tag A cat "$ROOT/proc/loadavg"
		tag M cat "$ROOT/proc/meminfo"
		tag V cat "$ROOT/proc/vmstat"
		tag D cat "$ROOT/proc/diskstats"
		tag N cat "$ROOT/proc/net/dev"
		if [ -r "$ROOT/var/lib/looq/docker-networks" ]; then
			echo K # the snapshot is there, even when empty
			tag K cat "$ROOT/var/lib/looq/docker-networks"
		fi
		tag B ls "$ROOT/sys/block"
		for l in "$ROOT"/dev/disk/by-id/*; do
			target=$(readlink "$l" 2>/dev/null) && echo "L ${l##*/} ${target##*/}"
		done
		if [ "$1" = 1 ]; then
			tag U cat "$ROOT/proc/uptime"
			linux_mounts | while IFS= read -r m; do
				st=$(stat -f -c '%b %f %a %S' -- "$m" 2>/dev/null) && echo "F $st $m"
			done
			tag Z zpools
		fi
	} | awk -v SLOW="$1" -v PAGE="$(getconf PAGESIZE)" -v MD5=md5sum "$LIB
$LINUX"
}

# FreeBSD: the Go agent reads the same counters through sysctl structs; here the base tools
# print them. swapinfo reads vm.swap_info, iostat kern.devstat.all, geom kern.geom.confxml.
FREEBSD=$(cat <<'EOF'
t == "S" { i = index($0, ": "); if (i) S[substr($0, 1, i - 1)] = substr($0, i + 2); next }
t == "W" { if ($1 != "Device" && $1 != "Total") { swt += $2 * 1024; swu += $3 * 1024 }; next }
# iostat -xI: device r/i w/i kr/i kw/i qlen tsvc_t/i sb/i, totals since boot
t == "I" { if (NF == 8 && $1 != "device" && $1 !~ /^(pass|cd)/) { nio++; ion[nio] = $1; ior[nio] = $4 * 1024; iow[nio] = $5 * 1024; iob[nio] = $8 * 100 }; next }
t == "G" { if ($1 == "Geom" && $2 == "name:") g = $3; else if ($1 == "ident:") { v = $0; sub(/^[ \t]*ident:[ \t]*/, "", v); sub(/[ \t]+$/, "", v); if (v != "" && v != "(null)") gid[g] = v }; next }
# netstat -ibdnW: the address may be empty, so the counters are counted from the end
t == "N" { if ($3 ~ /^<Link/ && $1 !~ /^lo/) { n = $1; sub(/\*$/, "", n); ifadd(n, $(NF-5), $(NF-2), $(NF-7), $(NF-3), $(NF-6), $NF) }; next }
t == "D" {
	if ($1 == "Filesystem") next
	m = $0; sub(/^[^ ]+ +[^ ]+ +[^ ]+ +[^ ]+ +[^ ]+ +/, "", m)
	nd++; dm[nd] = m; dt[nd] = $2 * 1024; du[nd] = $3 * 1024; da[nd] = ($4 > 0 ? $4 : 0) * 1024 # avail < 0 past the root reserve
	next
}
t == "M" { m = $2; gsub(/\\040/, " ", m); fstype[m] = $3; next }
t == "Z" { ZP[++NZ] = $0; next }
END {
	split(S["kern.cp_time"], cp, " ")
	c = S["kern.clockrate"]
	hz = match(c, /stathz = [0-9]+/) ? substr(c, RSTART + 9, RLENGTH - 9) + 0 : 0
	if (!hz && match(c, /hz = [0-9]+/)) hz = substr(c, RSTART + 5, RLENGTH - 5) + 0
	n = S["kern.smp.cpus"] + 0
	if (n && hz && cp[5] != "") {
		div = hz * n / 100
		cpuhead()
		counter("system", num(cp[3] / div)); counter("user", num(cp[1] / div)); counter("nice", num(cp[2] / div))
		counter("irq", num(cp[4] / div)); counter("idle", num(cp[5] / div))
	}
	if ("vm.loadavg" in S) { split(S["vm.loadavg"], la, " "); load(num(la[2]), num(la[3]), num(la[4])) }
	p = S["hw.pagesize"]; v = "vm.stats.vm."
	if (p > 0 && S[v "v_page_count"] > 0) {
		free = S[v "v_free_count"] * p; inactive = S[v "v_inactive_count"] * p; wired = S[v "v_wire_count"] * p
		avail = free + inactive
		arc = "kstat.zfs.misc.arcstats.size" in S
		# ARC above its minimum is given back under pressure, like the page cache (§2.3)
		if (arc && "kstat.zfs.misc.arcstats.c_min" in S) {
			x = S["kstat.zfs.misc.arcstats.size"] - S["kstat.zfs.misc.arcstats.c_min"]
			if (x > 0) avail += x
		}
		memory(num(S[v "v_page_count"] * p - avail), num(avail))
		gauge("active", num(S[v "v_active_count"] * p)); gauge("inactive", num(inactive)); gauge("laundry", num(S[v "v_laundry_count"] * p))
		if (arc) {
			x = wired - S["kstat.zfs.misc.arcstats.size"]
			gauge("wired", num(x > 0 ? x : 0)); gauge("arc", num(S["kstat.zfs.misc.arcstats.size"]))
		} else gauge("wired", num(wired))
		gauge("free", num(free))
	}
	if (swt > 0) {
		swap(swu, swt - swu)
		if ((v "v_swappgsin") in S) swapio(S[v "v_swappgsin"] * p, S[v "v_swappgsout"] * p)
	}
	if (SLOW && match(S["kern.boottime"], /sec = [0-9]+/)) uptime(NOW - substr(S["kern.boottime"], RSTART + 6, RLENGTH - 6))
	for (i = 1; i <= nd; i++)
		if (fstype[dm[i]] !~ /^(devfs|fdescfs|procfs|linprocfs|tmpfs|nullfs|zfs)$/) dfmount(dm[i], dt[i], du[i], da[i])
	dfpools()
	dfprint()
	for (i = 1; i <= nio; i++) diskadd(ion[i], gid[ion[i]], gid[ion[i]], ior[i], iow[i], iob[i])
	diskprint()
	netprint()
}
EOF
)

freebsd() {
	{
		tag S sysctl -i kern.smp.cpus kern.clockrate kern.cp_time vm.loadavg kern.boottime hw.pagesize \
			vm.stats.vm.v_page_count vm.stats.vm.v_free_count vm.stats.vm.v_inactive_count \
			vm.stats.vm.v_active_count vm.stats.vm.v_laundry_count vm.stats.vm.v_wire_count \
			vm.stats.vm.v_swappgsin vm.stats.vm.v_swappgsout \
			kstat.zfs.misc.arcstats.size kstat.zfs.misc.arcstats.c_min
		tag W swapinfo -k
		tag I iostat -xI -d
		tag G geom disk list 2>/dev/null # fails in a jail; the disks then go by name
		tag N netstat -ibdnW
		if [ "$1" = 1 ]; then
			# -l and -t do not mix in FreeBSD df: -l keeps network file systems out (their
			# statfs could hang), mount -p gives the types to drop
			tag D df -kPl
			tag M mount -p
			tag Z zpools
		fi
	} | awk -v SLOW="$1" -v NOW="$(date +%s)" -v MD5="md5 -q" "$LIB
$FREEBSD"
}

# One sample: the built-ins, then each plugin with its own @ts (ARCHITECTURE §4.1, §5.3).
# $1 is 1 when the slow groups (uptime, df, neterr) are due. Sets failed when a plugin fails.
failed=
sample() {
	echo "@version $VERSION"
	echo "@os $(echo "$os" | tr 'A-Z' 'a-z')"
	echo "@os_version $os_version"
	echo "@arch $arch"
	echo "@hostname $(uname -n)"
	echo "@ts $(date +%s)"
	$collect "$1"
	for p in "$plugins"/*; do
		[ -f "$p" ] && [ -x "$p" ] || continue
		name=${p##*/}
		ts=$(date +%s)
		if out=$(timeout "$timeout" "$p" </dev/null); then
			echo "@ts $ts"
			echo "@plugin ${name%.*}"
			printf '%s\n' "$out" | grep -v '^@'
		else
			echo "looq-agent: plugin $name failed (exit $?)" >&2
			failed=1
		fi
	done
}

if [ -n "$print" ]; then
	sample 1
	[ -z "$failed" ]
	exit
fi

[ -n "$hub" ] || { echo "looq-agent: need --hub or LOOQ_HUB" >&2; exit 2; }
command -v curl >/dev/null || { echo "looq-agent: curl not found" >&2; exit 1; }
if [ -n "$token_file" ]; then
	token=$(tr -d ' \t\r\n' <"$token_file") || exit 1
else
	token=$(printf %s "${LOOQ_TOKEN:-}" | tr -d ' \t\r\n')
fi
unset LOOQ_TOKEN # plugins do not get it (§5.3)
[ -n "$token" ] || { echo "looq-agent: need --token-file or LOOQ_TOKEN" >&2; exit 2; }

# The token reaches curl through a private config file: arguments are visible in ps (§5.1).
umask 077
config=$(mktemp) || exit 1
trap 'rm -f "$config"' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
printf 'header = "Authorization: Bearer %s"\n' "$token" >"$config"
umask 022

# ponytail: no buffer or retries, a sample the Hub does not take is lost; the Go agent keeps an hour
tick=0
while :; do
	start=$(date +%s)
	sample $((tick % 6 == 0)) |
		curl -sS -f --max-time 30 -K "$config" -H 'Content-Type: text/plain; charset=utf-8' \
			--data-binary @- -o /dev/null "${hub%/}/api/v1/metrics"
	tick=$((tick + 1))
	left=$((start + 10 - $(date +%s)))
	[ "$left" -gt 0 ] && sleep "$left"
done
