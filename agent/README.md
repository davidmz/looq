# Looq agent

Runs the built-in collectors and the plugins every 10 seconds and pushes their
text output to the Hub. See [docs/PLUGINS.md](../docs/PLUGINS.md) (plugin format),
[docs/API.md](../docs/API.md) (agent protocol), and
[docs/MONITORING.md](../docs/MONITORING.md) (built-in graphs).

Status: Linux, FreeBSD 12+ (64-bit, checked on 12.3 and 14.5) and Windows
(checked on Windows 11 without admin rights; the service itself is only unit-tested).

## Layout

| Path | What |
|---|---|
| `cmd/looq-agent` | Flags, the 10 s tick, building a sample from built-ins and plugins; `service_windows.go` runs it as a Windows service |
| `cmd/fakehub` | A stand-in Hub that prints what it receives |
| `internal/proto` | Plugin text format and request body |
| `internal/plugins` | Plugin runner: parallel runs, timeout, `interval`, graph ids for overrides; `proc_<os>.go` start plugins and kill them with what they started |
| `internal/builtin` | Built-in metrics: `collect_<goos>.go` per OS, shared graph builders in `graphs.go`. FreeBSD and Windows decoding is in `freebsd.go` and `windows.go` without a build tag, so their fixture tests run anywhere; `collect_freebsd.go` and `collect_windows.go` only wire in the system calls |
| `internal/sender` | One-hour buffer, batches, HTTP client, responses per §4.2 |
| `dist/looq-agent.service` | systemd unit |
| `dist/nfpm.yaml`, `dist/deb/` | The `.deb` (`just build-agent`): binary, unit, `postinst`/`prerm`/`postrm`, the docker plugin and its names timer |
| `dist/build-apk.sh`, `dist/apk/` | OpenWrt 25.12+ `.apk` v3 package (`x86_64`, `aarch64_generic`) built via `apk mkpkg`: binary, `procd` init script, `sysupgrade` `keep.d`, `apk_updates` and `http` plugins |
| `dist/plugins/docker` | Optional plugin shipped in the `.deb`: CPU and memory per Docker container from cgroup v2. `dist/deb/looq-docker-names` (root, `looq-docker-names.timer`) writes the container names it needs; docs/INSTALL.md, "Docker containers"; tested by `dist/docker.test.mjs` and `dist/deb.test.mjs` |
| `dist/plugins/cryptsvc.ps1` | Windows plugin: handles open by the CryptSvc service process; copy into `%ProgramData%\Looq\plugins`; tested by `dist/cryptsvc.test.mjs` |
| `dist/install.sh` | The one-command install and update for Debian-family Linux and OpenWrt 25.12+ (`apk`), served by the Hub at `/agent/install.sh`; its test is `node --test agent/dist/` |
| `dist/install.ps1` | The same for Windows (`irm … | iex`), served at `/agent/install.ps1`; tested by `dist/install-windows.test.mjs` (Windows only) |
| `VERSION` | The agent version for `just build-agent` and `just release-agent` |
| `dist/looq_agent.rc` | FreeBSD rc.d script (install steps at its top) |
| `dist/looq-agent.sh` | The agent in POSIX shell for older or unsupported systems without the Go binary ("Shell agent" below); tested by `dist/looq-agent-sh.test.mjs` |
| `dist/install-windows.ps1`, `dist/uninstall-windows.ps1` | Windows service install and removal |

One dependency, `golang.org/x/sys` (FreeBSD sysctl and getfsstat, Windows APIs and service).

### Adding an OS

Write `internal/builtin/collect_<goos>.go` with `Groups` and `OSVersion` (see
`collect_linux.go`, or `freebsd.go` + `collect_freebsd.go` for the testable
split), narrow the build tag of `collect_other.go`, and add `command`,
`procTree` and `executable` in `internal/plugins/proc_<os>.go`.

## Build

Go 1.26 or newer.

```bash
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=0.2.1" -o looq-agent ./cmd/looq-agent
```

```bash
GOOS=freebsd GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=0.2.1" -o dist/build/looq-agent-freebsd-amd64 ./cmd/looq-agent
```

```bash
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=0.2.1" -o dist/build/looq-agent-windows-amd64.exe ./cmd/looq-agent
```

FreeBSD: 12 and newer, 64-bit (amd64, arm64); older versions can use the shell
agent below. Disk statistics decode `struct devstat` version 6 in its 64-bit
layout only.

Windows: 10 / Server 2016 and newer (Go's minimum).

## Debian, Ubuntu, and OpenWrt: one command

The web client's "Add host" window shows the command. It runs `install.sh` from the Hub, which
detects `apt-get` or `apk`, installs the `.deb` or OpenWrt `.apk` (checked against `SHA256SUMS`),
swaps the one-time code for the host token (`POST /api/v1/enroll`), writes `/etc/looq/token` and
`agent.env`, and restarts the service (`systemd` or `procd`). On OpenWrt, run without `sudo`
(`curl` is required). Run again without a code, it updates the package when `/agent/latest` names
another version. Release: `just release-agent` (docs/INSTALL.md). Windows has the same with
`install.ps1` (an elevated PowerShell; the exe and `SHA256SUMS` come from the Hub). Other systems
use the manual steps above.

## Updating FreeBSD

FreeBSD has no installer: `just build-agent` also builds `looq-agent-freebsd-amd64` into
`dist/build/release/<version>/` (and `just release-agent` puts it on the Hub, so
`fetch https://HUB/agent/<version>/looq-agent-freebsd-amd64` works on the machine). Copy it over
and restart; the token and `rc.conf` stay as they are:

```bash
install -m 0755 looq-agent-freebsd-amd64 /usr/local/bin/looq-agent
service looq_agent restart
```

## Shell agent

`dist/looq-agent.sh` stands in for the binary on older or unsupported systems where Go does not
run. It has the same flags and the same built-in graphs for Linux and FreeBSD: ids, titles and
units match the Go agent, and on the Go agent's Linux fixtures the output is its golden file byte
for byte. It needs `sh`, `awk`, `curl` and `timeout`; FreeBSD's `fetch` cannot POST, so `curl`
comes from pkg. Install it in place of the binary and follow the steps at the top of
`looq_agent.rc`:

```bash
pkg install curl
fetch -o /usr/local/bin/looq-agent https://HUB/agent/looq-agent.sh
chmod 0755 /usr/local/bin/looq-agent
```

Check it with `looq-agent --print`. Compared with the Go agent:

- No buffer or retries: a sample the Hub does not take is lost.
- Plugins run one after another on every tick: `interval` and replacing a built-in graph are not
  supported, and a timeout kills the plugin but not what it started.
- FreeBSD reads the base tools instead of sysctl structs: load has the two decimals `sysctl`
  prints, disk busy time the 0.1 s of `iostat -xI`. Disks go by their GEOM ident (`geom disk list`).
- The token reaches `curl` through a private config file, never the command line.

## Run

```bash
LOOQ_TOKEN=... ./looq-agent --hub https://looq.example.com
```

| Flag | Environment | Default |
|---|---|---|
| `--hub URL` | `LOOQ_HUB` | required |
| `--token-file PATH` | `LOOQ_TOKEN` (the token itself) | required |
| `--plugins DIR` | `LOOQ_PLUGINS` | `/etc/looq/plugins`, FreeBSD `/usr/local/etc/looq/plugins`, Windows `%ProgramData%\Looq\plugins` |
| `--plugin-timeout SEC` | `LOOQ_PLUGIN_TIMEOUT` | 5 |
| `--no-builtin` | — | off: built-ins are sent |

`--no-builtin` sends only plugin output: a second agent for a host of
non-machine metrics (sales, stock counts) on a machine that already has one.
A tick with no plugin due goes out as a bare `@ts`, so the host stays up.

Flags win over the environment. The token is never a flag, since arguments are
visible in `ps`; plugins do not get `LOOQ_TOKEN` in their environment.
Logs go to stderr (the journal under systemd, syslog under the FreeBSD rc.d
script, the Application event log under the Windows service). Installation as
a service is at the top of `dist/looq-agent.service`, `dist/looq_agent.rc`
and `dist/install-windows.ps1`.

Trying it without a Hub:

```bash
go run ./cmd/fakehub -token secret
```

```bash
LOOQ_TOKEN=secret go run ./cmd/looq-agent --hub http://127.0.0.1:8080 --plugins ./plugins
```

`fakehub -status 503` or a wrong token show the retry behaviour.

### Debug mode

```bash
looq-agent --print --plugins ./plugins
```

Collects the built-ins once, runs every plugin once (whatever its `interval`),
writes to stdout exactly the body that would be posted to the Hub, and exits.
It needs no hub or token and uses no network. Plugin problems go to stderr, and
the exit code is 1 if any plugin timed out, exited non-zero or wrote too much.
Built-in graphs replaced by plugins are left out, as in normal runs. To watch
values change, use `watch looq-agent --print`.

### Windows service

From an elevated PowerShell, next to `build\looq-agent-windows-amd64.exe`:

```powershell
.\install-windows.ps1 -Hub https://looq.example.com
```

It copies the agent to `%ProgramFiles%\Looq`, asks for the token if
`%ProgramData%\Looq\token` is missing, and creates the service `looq-agent`
running as the virtual account `NT SERVICE\looq-agent`. That account has no
password and normal-user rights, plus Performance Monitor Users for plugins
that use `Get-Counter`. `%ProgramData%\Looq` is made writable by Administrators
and SYSTEM only. The service restarts after a failure and logs to the
Application event log. `.\uninstall-windows.ps1` removes it, keeping the token
and plugins unless `-RemoveData` is given.

## Behaviour worth knowing

- Plugins shipped in the `.deb` and OpenWrt `.apk` packages live in `/usr/share/looq/plugins-available/`
  and run only when linked into `/etc/looq/plugins` (`ln -s`). Upgrades never touch that directory, so
  a plugin an administrator removed stays off and a new one stays off until it is linked; a first `.deb`
  install links `apt_updates`, `reboot_required` and `docker`, and a first `.apk` install links
  `apk_updates` (docs/INSTALL.md).
- Ticks fall on multiples of 10 s. Built-ins are read at the tick, plugins run in
  parallel at the same time; a plugin runs again `interval` seconds after its
  last run (the shortest declared `interval` across its graphs and reports, at least 10 s).
- A plugin can emit graphs and [tabular reports](../docs/PLUGINS.md) in the same run.
- A plugin's `@plugin` name is its file name without the extension. Lines
  starting with `@` in plugin output are removed and CRLF becomes LF. Files
  starting with `.` or ending with `~` are ignored, non-executable ones are
  skipped with a log line.
- On Windows the interpreter comes from the extension: `.ps1` runs with
  `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File`,
  `.cmd`/`.bat` with `cmd /c`, `.exe` directly; other files are skipped. Each
  plugin runs in a job object, so a timeout kills everything it started.
  Windows PowerShell writes output in the console code page, so keep plugin
  output ASCII.
- A plugin graph with a built-in id replaces the built-in graph. The agent keeps
  the graph ids of each plugin's last successful run, so a failing run does not
  bring the built-in back for one sample.
- Built-in groups are `cpu`, `load`, `memory`, `swap`, `diskio`, `net` every 10 s
  and `uptime`, `df`, `neterr` every 60 s (`neterr_*` graphs have a group of
  their own for that). Windows has no `load` and adds `commit` to `memory`.
- Responses other than those in §4.2 (404 and the like) are retried with the
  network backoff rather than dropped.

## Test

```bash
go vet ./...
go test ./...
```

Linux collector tests use the fake `/proc` tree in `internal/builtin/testdata/linux`
(the test adds `/sys/block` and `/dev/disk/by-id` links itself) and compare with
`testdata/linux.golden`. Shell plugin tests need Unix; Windows plugin and
service tests need Windows. FreeBSD and Windows collector tests feed
hand-built system data (sysctl bytes such as `struct devstat`, `DISK_PERFORMANCE`,
interface rows) and compare with `testdata/freebsd.golden` and
`testdata/windows.golden` on every OS. Also check that the other builds compile:

```bash
GOOS=freebsd GOARCH=amd64 go vet ./...
```

```bash
GOOS=windows GOARCH=amd64 go vet ./...
```

The shell agent and the other `dist/` scripts are tested with `node --test agent/dist/` (Git's
`sh` on Windows): fake commands first on `PATH`, the Go agent's Linux fixtures, and outputs of
real FreeBSD machines.

From Windows with WSL, run the Linux test binaries there through `-exec`:

```bash
GOOS=linux go test -exec "bash wslexec.sh" ./...
```

where `wslexec.sh` is

```sh
#!/bin/sh
exec wsl.exe -e sh -c 'b=$(wslpath "$1"); shift; exec "$b" "$@"' sh "$(cygpath -w "$1")" "${@:2}"
```
