# Looq Plugins

**English** · [Русский](PLUGINS.ru.md)

A plugin is any executable file (shell script, Python, Go, etc.). The agent runs it on schedule and pushes its `stdout` to the Hub. A single run can emit one or more graphs (`graph`), tabular reports (`report`), or both.

## Quick Examples

### Graph

A minimal `queue_depth` plugin (creates graph `queue_depth` with series `queue_depth.jobs`):

```sh
#!/bin/sh
echo "title Job queue"
echo "vlabel jobs"
echo "category app"
echo "interval 60"
echo "jobs.label Queued"
echo "jobs.value 14"
echo "jobs.warning >50"
echo "jobs.critical >100"
```

### Tabular Report

A report sends a table representing current object states. Cells in `cols` and `row` lines are tab-separated (TSV):

```sh
#!/bin/sh
printf 'report package_updates\n'
printf 'title Package updates\n'
printf 'category software\n'
printf 'interval 3600\n'
printf 'cols Package\tInstalled\tAvailable\tSTATUS\n'
printf 'row nginx\t1.26.1\t1.26.2\tOK\n'
printf 'row curl\t8.10.0\t8.10.1\tWARN\n'
```

## Installing and Debugging

- Place an executable file (`chmod +x`) in the agent's plugins directory: `/etc/looq/plugins/` on Linux (Debian/Ubuntu, OpenWrt).
- The agent rescans the directory every 10 seconds; no service restart is required.
- The agent and plugins run as the unprivileged `looq` user on Debian/Ubuntu (`root` on OpenWrt, a service account on Windows); the plugins directory is owned by `root`. The `LOOQ_TOKEN` environment variable is not passed to plugins.
- Plugin output is limited to 1 MiB, and the default timeout is 5 s (`--plugin-timeout`). Lines starting with `@` are stripped by the agent.
- On Windows, the interpreter is chosen by file extension: `.ps1` → PowerShell, `.cmd`/`.bat` → `cmd /c`, `.exe` → direct execution.
- Test plugins locally without sending to a Hub (prints the exact payload to stdout; no Hub URL or token needed):

  ```bash
  looq-agent --print --plugins /path/to/plugins
  ```

- To inspect delivery and parser warnings, run `go run ./cmd/fakehub -token secret` (see [agent/README.md](../agent/README.md)).

## Graph Format (`graph`)

### General Rules

- Line format: `<key> <value>`. The value is the rest of the line (may contain spaces).
- Empty lines and lines starting with `#` are ignored.
- Keys without a dot apply to the graph; keys with a dot (`<field>.<attr>`) apply to a series (line) on the graph.
- Graph, field, and category IDs must match `[a-z0-9_]+`.
- Unknown keys are skipped with a warning.

### Graph Keys

| Key | Value | Default |
|---|---|---|
| `graph <id>` | Starts a new graph (required when emitting multiple graphs) | plugin filename |
| `title` | Graph title | graph ID |
| `vlabel` | Vertical axis label | empty |
| `category` | UI section (`system`, `disk`, `network`, …) | `other` |
| `interval` | Plugin run interval in seconds | agent tick (10 s) |
| `base` | `1000` (k, M, G) or `1024` (Ki, Mi, Gi) | `1000` |
| `stack` | `yes` — draw fields as a stacked area chart | lines |
| `share` | `yes` — Hub stores each field as a percentage of the sum (`v / Σv × 100`) | raw values |

If a plugin emits `graph <id>` matching a built-in metric (for example, `memory`), it replaces that built-in graph on the host.

### Field Attributes

| Key | Value | Default |
|---|---|---|
| `<f>.value` | Current value (required); `U` means no data | — |
| `<f>.label` | Legend label | field ID |
| `<f>.type` | `GAUGE` (value as-is) or `COUNTER` (monotonic counter; Hub computes per-second rate) | `GAUGE` |
| `<f>.warning` | Warning condition (repeatable — combined with OR) | none |
| `<f>.critical` | Critical condition (repeatable — combined with OR) | none |
| `<f>.max` | Upper bound: a number (`temp.max 100`) or another field ID in the same graph (`used.max limit`) | sum of fields when `stack yes`; none otherwise |

- The stable series identifier is `<graph>.<field>`: labels and titles can be changed without losing history.
- For `COUNTER` fields, no point is stored on a counter reset or a gap longer than two intervals.
- Unparseable numbers are treated as `U` (unknown), never as `0`.

### Thresholds

```text
used.warning >80%
used.critical >=90%
free.warning <20Gi
temp.critical <5
temp.critical >80
```

- Operators: `>`, `>=`, `<`, `<=`.
- Suffix `%` — fraction of `<f>.max` in the same sample.
- Unit prefixes: `k`, `M`, `G`, `T` (powers of 1000) and `Ki`, `Mi`, `Gi`, `Ti` (powers of 1024); case-sensitive.
- Plugin thresholds act as defaults; an administrator can override them in the Hub UI.

## Tabular Report Format (`report`)

- `report <id>` starts a report block (ID is unique within the plugin).
- Supports `title`, `category`, and `interval` attributes.
- Requires one `cols <col1>\t<col2>…` line followed by zero or more `row <val1>\t<val2>…` lines.
- A column named exactly `STATUS` (at any position) sets the row status: `OK`, `WARN`, or `CRIT` (empty → `OK`). The `STATUS` column itself is hidden in the UI and shown as a colored dot and row highlight.
- The overall report status is the worst across all rows (`OK < WARN < CRIT`). An empty table (`cols` with no `row`) has status `OK` and clears the previous snapshot.
- On a failed or skipped run, the Hub keeps the previous snapshot. If more than `max(3 × interval, 60 s)` elapses since the last successful check, the snapshot is marked as stale.
- Overall report status changes trigger notifications under the standard access and delivery rules.

## Limits

| Limit | Value |
|---|---|
| Fields per graph | 100 |
| Graph / field ID length | 100 characters |
| `category` / `vlabel` / `label` / `title` length | 32 / 50 / 100 / 200 characters |
| Threshold conditions per level per field | 10 |
| Report columns and rows | 10 columns, 50 rows |
| Report column header and cell length | 200 characters |

## Packaged Plugins in `.deb` / `.apk`

The `.deb` and OpenWrt `.apk` packages install plugins into `/usr/share/looq/plugins-available/`. Enable one by symlinking into `/etc/looq/plugins/`:

```bash
sudo ln -s /usr/share/looq/plugins-available/<name> /etc/looq/plugins/<name>
```

| Plugin | Enabled by default | Description |
|---|---|---|
| `apt_updates` | yes (`.deb`) | Reads local APT indexes (`apt-cache policy`) hourly and emits the `package_updates` report (`software` category). Security updates appear first with `WARN` status. |
| `apk_updates` | yes (`.apk`) | Runs `apk version -l '<' --cache-max-age 360` hourly on OpenWrt 25.12+ / Alpine and emits the `package_updates` report (`software` category). |
| `reboot_required` | yes (`.deb`) | Checks `/run/reboot-required` every minute and emits the `reboot_required` report (`WARN` when a reboot is needed). |
| `docker` | yes (`.deb`) | Collects per-container `docker_cpu` and `docker_memory` on Linux with cgroup v2 without Docker socket permissions (container and network names are refreshed every minute by `looq-docker-names.timer`). |
| `http` | no | Fetches plugin output from a URL via `curl -K`. Symlink it under your chosen name (e.g. `shop`) and put the config in `/etc/looq/http/<name>.curl` (`0640`, group `looq`; `0600` on OpenWrt). |

Example `http` plugin config (`/etc/looq/http/shop.curl`):

```text
url = "https://shop.example.com/looq"
header = "Authorization: Bearer <secret>"
```

The endpoint should respond within 4 seconds (default plugin timeout is 5 s). Lines starting with `@` are stripped by the agent.
