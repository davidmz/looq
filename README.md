<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="graphics/looq-logo-on-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="graphics/looq-logo-on-white.svg">
    <img alt="Looq" src="graphics/looq-logo-on-white.svg" height="48">
  </picture>
</p>

# Looq

**English** · [Русский](README.ru.md)

**Looq** is a self-hosted push monitoring system for servers and home machines.

An agent on each machine collects system metrics and runs plugins, then pushes the data to the Hub over HTTPS. No inbound ports need to be opened on monitored hosts. The Hub stores history in SQLite, draws graphs, evaluates thresholds, and sends alerts.

## Features

- **Zero-config built-in metrics:** CPU, load average, memory, swap, disk space, disk I/O, network traffic and errors, uptime.
- **Simple plugins:** any executable printing metrics to stdout in a plain text format. Packaged plugins include Docker containers, HTTP metrics, APT/APK package updates, and reboot-required tracking.
- **Tabular reports:** in addition to graphs, plugins can emit structured status tables (for example, pending security updates).
- **Thresholds and alerts:** define thresholds in plugins or override them in the Hub UI, with debounce protection, Telegram and email (SMTP) notifications, and per-user mutes.
- **Users and access control:** roles, host groups, and per-host or per-category permissions.
- **Simple deployment:** run the Hub and web UI with Docker Compose on Linux (`amd64`/`arm64`), or use the portable Node.js 24+ bundle (`looq-hub.tar.gz`) on Linux, FreeBSD, macOS, or Windows without Docker; English and Russian UI, light and dark themes.

## Supported Platforms

| Component | Platforms | Notes |
|---|---|---|
| Hub (`server` + `web`) | Linux (`amd64`, `arm64`) with Docker Compose 2.20+; Linux, FreeBSD, macOS, Windows with Node.js 24+ | Docker Compose or portable `looq-hub.tar.gz` bundle; no Docker required for the bundle |
| Go agent (`looq-agent`) | Linux (`amd64`, `arm64`), FreeBSD (`amd64`), Windows (`amd64`) | Static binary; `.deb` packages for Debian/Ubuntu, `.apk` for OpenWrt 25.12+ |
| Shell agent (`looq-agent.sh`) | Linux, FreeBSD | For older or unsupported systems without a Go binary; standard utilities and `curl` only |

## Quick Start

- **Install the Hub and connect hosts:** [docs/INSTALL.md](docs/INSTALL.md)
- **Local development:** `just dev` (starts the Hub, web client, and a local agent in `.dev/`; see [server/README.md](server/README.md), [web/README.md](web/README.md), and [agent/README.md](agent/README.md))

## Documentation

- [Installation and first run](docs/INSTALL.md)
- [Operations: backups, upgrades, retention](docs/OPERATIONS.md)
- [Monitoring, thresholds, and access control](docs/MONITORING.md)
- [Plugins and tabular reports](docs/PLUGINS.md)
- [Hub API and agent protocol](docs/API.md) ([OpenAPI schema](server/openapi.json))
- [Agent: build, run, and debug](agent/README.md)
- [Contributing and checks](CONTRIBUTING.md)

## License and Third-Party Data

- Source code is licensed under the [MIT License](LICENSE).
- IP-to-country lookup uses [DB-IP Country Lite](https://db-ip.com) (CC BY 4.0).
