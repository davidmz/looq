# Monitoring, Thresholds, and Access Control

**English** · [Русский](MONITORING.ru.md)

This page describes the metrics collected out of the box, how the Hub computes states and sends notifications, and how host groups and permissions work.

## Built-in Metrics by OS

The agent collects system metrics without any configuration or plugins.

| Graph | Category | Linux | FreeBSD | Windows | Fields |
|---|---|---|---|---|---|
| `cpu` | `system` | ✓ | ✓ | ✓ | `user`, `nice`, `system`, `irq`, `softirq`, `iowait`, `steal`, `idle` (OS-dependent) |
| `load` | `system` | ✓ | ✓ | — | `load1`, `load5`, `load15` |
| `memory` | `system` | ✓ | ✓ | ✓ | `used`, `available` |
| `memory_detail` | `system` | ✓ | ✓ | — | Linux: `apps`, `buffers`, `cached`, `free`; FreeBSD: `active`, `inactive`, `laundry`, `wired`, `arc`, `free` |
| `commit` | `system` | — | — | ✓ | `used`, `limit` |
| `swap` | `system` | ✓ | ✓ | ✓ | `used`, `free` |
| `swap_io` | `system` | ✓ | ✓ | — | `in`, `out` |
| `uptime` | `system` | ✓ | ✓ | ✓ | `uptime` |
| `df` | `disk` | ✓ | ✓ | ✓ | one field per mount point and ZFS pool |
| `df_<mount>` | `disk` | ✓ | ✓ | ✓ | `used`, `reserved`, `free` |
| `df_<pool>` | `disk` | ✓ | ✓ | — | `used`, `free` |
| `diskio_<dev>` | `disk` | ✓ | ✓ | ✓ | `read`, `write` |
| `diskbusy` | `disk` | ✓ | ✓ | ✓ | one field per device |
| `net_<if>` | `network` | ✓ | ✓ | ✓ | `in`, `out` |
| `neterr_<if>` | `network` | ✓ | ✓ | ✓ | `in_errors`, `out_errors`, `in_drops`, `out_drops` |

**OS differences:**

- Windows does not report `load`, `memory_detail` (it reports `commit` instead), or `swap_io`. In `cpu`, `nice`, `irq`, `softirq`, `iowait`, and `steal` are omitted — the stack still sums to 100%.
- FreeBSD and Windows omit `iowait`, `steal`, and `softirq` in `cpu`.
- `memory_detail` uses each OS's own memory categories, so Linux and FreeBSD have different fields.
- A plugin emitting a matching `graph <id>` (for example, `memory` or `net_eth0`) replaces the built-in graph on that host.

## States and Thresholds

### Series and Host States

- **Series:** `ok` (no threshold triggered), `warning`, `critical`, or `unknown` (value is `U` or the series went silent).
- **Host:** `up` or `down` — reflects connectivity only. A host becomes `down` if no packets arrive for `LOOQ_HOST_DOWN_SEC` (120 s). While a host is `down`, individual series alerts are suppressed.
- **UI status color:** hosts, categories, and graphs reflect the worst active state (`down`, then the worst state across series and tabular reports).

### Thresholds and Debounce

- Thresholds are declared by plugins (see [PLUGINS.md](PLUGINS.md#thresholds)) and can be overridden by an administrator in the Hub UI. Overrides survive plugin updates and can be reset to plugin defaults at any time.
- For `COUNTER` fields, thresholds are evaluated against the computed per-second rate.
- **Debounce:** a new series state is committed only after it holds for at least `LOOQ_ALERT_DELAY_SEC` (30 s) and is confirmed by a sample. Recovery to `ok` follows the same rule. Exception: manual threshold edits in the UI re-evaluate immediately.
- **Late data** flushed from an agent buffer is stored in history without triggering alerts — thresholds are only evaluated on the latest sample.

### Silent, Stale, and Hidden Graphs

- If a host is reachable but a series stops reporting for more than `max(3 × interval, 60 s)`, the series transitions to `unknown`. Series with thresholds send a notification.
- If a graph stays silent for more than `LOOQ_STALE_DAYS` (7 days), it is hidden from views and state calculations while keeping its history. Graphs can also be "forgotten" manually until the next packet arrives.
- An administrator can **hide** a graph permanently (for example, a temporary disk or `docker0`): data continues to be stored, but the graph is hidden from users and excluded from states and alerts.

## Notifications and Mutes

- **Events:** state changes on series with thresholds (including recovery to `ok` and downgrade `critical → warning`), overall status changes on tabular reports, and host `down` / `up` transitions.
- **Channels:** Telegram and email (SMTP). Channel setup is covered in [OPERATIONS.md](OPERATIONS.md#email-and-telegram).
- **User preferences:** each user chooses their channels and minimum severity (`warning` or `critical`) in their profile. By default, users receive alerts for all hosts they can access.
- **Reminders:** while `critical` persists, the Hub can repeat notifications every `LOOQ_REMIND_HOURS` (default `0` — disabled).
- **Personal mutes:** a user can mute a host or individual series for themselves for an hour, a day, or until cancelled. States continue to update and other users still receive alerts. If the issue persists when a mute expires, a single summary alert is sent.

## Users, Groups, and Access Control

Users join via administrator invite; there is no public registration.

| Action | Administrator | User |
|---|---|---|
| View hosts, graphs, and reports | all | permitted only |
| Configure own notifications and mutes | all hosts | permitted only |
| Add hosts, manage tokens, archive, and trash | yes | no |
| Invite users, manage roles and permissions | yes | no |
| Override thresholds, hide and forget graphs | yes | no |
| Backups, system journal, Telegram bot setup | yes | no |

- **Host access:** granted either for the whole host (`*`, including future categories) or for specific categories (`system`, `disk`, `software`, …).
- **Host groups:** single-level groups (e.g. `prod`, `office`). Access to a group grants full access to all hosts in that group, including hosts added later.
- **Isolation:** host and category statuses, event feeds, and notifications are computed strictly within the user's permissions. Inaccessible objects return `404`.

## Host Lifecycle: Archive and Trash

- **Archive:** the host is hidden from the main list, its states are not evaluated, and no alerts are sent. If the agent is still running, the Hub keeps accepting packets so history stays continuous. Archived hosts can be restored in one click with the same token.
- **Delete (trash):** the agent token is revoked immediately and the host moves to the trash. Within `LOOQ_TRASH_DAYS` (7 days), an administrator can restore it; after that, a background job purges its history, graphs, events, and permissions.
