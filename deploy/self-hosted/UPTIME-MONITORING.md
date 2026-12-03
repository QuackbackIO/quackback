# Uptime monitoring

Status page monitors check your URLs on a schedule (HTTP(S) and Keyword monitors), wait for pings from your jobs (Heartbeat monitors), or take alerts from another monitoring tool (Inbound alert monitors). This guide covers what a self-hosted install needs for them. The roles and lease behaviour are also summarised in [Uptime checks](README.md#uptime-checks).

## Which process checks

Checks run in the **prober**. One process at a time holds the prober's lease in the database; the others wait and take over if it stops.

| Setting                 | Runs the prober                                  |
| ----------------------- | ------------------------------------------------ |
| `QUACKBACK_ROLE=all`    | Yes (the default, single container)              |
| `QUACKBACK_ROLE=prober` | Yes, and nothing else (no job loops or sweepers) |
| `QUACKBACK_ROLE=worker` | Only with `QUACKBACK_PROBER=on`                  |
| `QUACKBACK_ROLE=web`    | Never                                            |

`QUACKBACK_PROBER` is `auto` (the default: follow the role), `on` (also run it on a `worker`) or `off` (never run it in this process, whatever the role).

A `prober` process sends no alerts itself. Keep a `worker` (or `all`) process running: it delivers alerts, runs the escalation sweep that posts incidents nobody acted on, and checks for missed heartbeats.

## Environment variables

| Variable                            | Default                                            | What it does                                                                                         |
| ----------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `QUACKBACK_PROBER_SOURCE`           | `builtin`                                          | The source (location) this prober checks for. Leave it unset with one prober.                        |
| `QUACKBACK_MONITOR_EGRESS_IPS`      | none                                               | Comma-separated addresses or CIDRs checks leave from, published at `GET /api/v1/status/monitor-ips`. |
| `QUACKBACK_MONITOR_PRIVATE_CIDRS`   | `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7` | Private ranges checks may reach. Set it empty (or `none`) to allow none.                             |
| `QUACKBACK_MONITOR_CANARY_URLS`     | none (off)                                         | Three or more URLs for the circuit breaker's canaries, separated by commas or spaces.                |
| `QUACKBACK_MONITOR_CANARY_INTERVAL` | `30`                                               | Seconds between canary rounds, at least 10.                                                          |
| `QUACKBACK_MONITOR_ABUSE_CONTACT`   | `BASE_URL`                                         | The contact named in the checks' User-Agent.                                                         |
| `QUACKBACK_MONITOR_MAX_IN_FLIGHT`   | `100`                                              | Checks running at once in one process.                                                               |
| `QUACKBACK_MONITOR_MAX_PER_TARGET`  | `2`                                                | Checks running at once against one host or address.                                                  |
| `QUACKBACK_MONITOR_MAX_LOOKUPS`     | `2`                                                | Host name lookups running at once in one process. A check that waits past its deadline is not Down.  |
| `QUACKBACK_MONITOR_FLUSH_MINUTES`   | `15`                                               | How often check counts are saved (10 to 60). State changes are saved at once.                        |

### Private targets

Whatever `QUACKBACK_MONITOR_PRIVATE_CIDRS` says, checks never reach loopback, unspecified, link-local (which holds the instance metadata address `169.254.169.254`) or other instance metadata addresses, multicast and reserved space, IPv6 forms that tunnel an IPv4 address, or the addresses of the server's own network interfaces. Every resolved address and every redirect hop is checked. In pooled mode the default list is empty.

By default a self-hosted install lets checks reach the RFC 1918 ranges and `fc00::/7`, so you can monitor internal services. That also means anyone who holds `status_page.manage` can point a check (and Test now) at any host on those networks and read its status code, timing and a short excerpt of its answer. If the people who manage your status page should not reach your internal network, set `QUACKBACK_MONITOR_PRIVATE_CIDRS=none`, or list only the ranges they may check, such as `10.20.0.0/16`.

## Egress addresses

Checks leave from the prober process, so a target sees the prober's outbound address. Give the prober a stable outbound address, list it in `QUACKBACK_MONITOR_EGRESS_IPS`, and allow it through the firewalls of the sites you monitor. A firewall that blocks the prober is the most common false Down.

The fresh check that guards an unattended post (below) also runs on the prober, from the same address, never from the web or worker process.

## Posting without a person

A monitor on Confirm first posts its incident at its posting time if nobody acted; one on Post automatically posts as soon as Down is confirmed. Before either, the escalation sweep (on a `worker` or `all` process) runs the unattended post guard, which includes one fresh check of the target:

- When the sweep runs in the process that holds the prober's lease, it checks at once.
- Otherwise it writes a request on the monitor's source row in the database. The prober reads open requests every 3 seconds, runs the check and writes the answer.
- With no answer in time (the check, its retries at the monitor's timeout and a little slack: about 45 seconds at the default 10 second timeout), nothing is posted, the team gets "Could not verify, not posted", and the sweep tries again the next minute. This also happens when the prober is stopped or cannot reach the database.

If the fresh check passes, nothing is posted. Maintenance running on the monitor also holds the post until it ends.

Post and Post as past incident from the REST API (an API key) or an AI assistant (MCP) are unattended posts too: they go through the same guard, and a post it holds back is refused with code `BLOCKED` and the reason (such as `never_up` or `check_passed`). The request still stands: unless the reason holds until a person acts, the sweep tries it again each minute and it posts by itself once the guard passes. Only a person posting from the admin skips the guard. Post as past incident with no person takes only a measured recovery: a downtime that ended because the monitor came back Up, on the check it still has, of a monitor that had been Up before it went down.

## The circuit breaker and canaries

When many sites fail at once, the likelier cause is the prober's own network. The breaker then stops marking monitors Down (recoveries are still recorded) and checks each held monitor again once it closes. It opens when:

- more than 30% of the distinct hosts checked in the last minute newly failed, with at least 20 hosts checked; or
- a majority of the canaries failed their latest check.

A small install never reaches 20 hosts, so set `QUACKBACK_MONITOR_CANARY_URLS` to at least three URLs on unrelated providers that should always be up. With fewer than three usable URLs, canaries stay off and the process logs an error. Leave it unset if the server has no outbound internet access. The breaker's state is stored on the source row, so every prober process sees it.

## Heartbeat monitors

Your job calls the monitor's ping URL (`BASE_URL/api/v1/status/heartbeat/<token>`), so the `web` (or `all`) service must be reachable from the job at the address in `BASE_URL`. While no `web` or `all` process is accepting pings, a missed heartbeat is not marked Down.

The URL takes `POST`, `HEAD` or `GET`. Prefer `POST` or `HEAD`: a chat app or email client that previews a pasted link fetches it with `GET`, and that fetch records a ping. A sender that guesses tokens is refused with `429` after a few unknown ones; a job pinging its own URL is never held back by that.

## Inbound alert monitors

An Inbound alert monitor takes its Up and Down from another monitoring tool. The tool sends a `POST` with a JSON body to the monitor's webhook URL (`BASE_URL/api/v1/status/inbound/<token>`), so, as for heartbeats, the `web` (or `all`) service must be reachable from it at the address in `BASE_URL`. The URL is shown once, when the monitor is created; New webhook URL on the monitor page issues another and retires the old one at once.

The monitor's field mapping says how to read an alert:

- **State field**: where the state is, as a dotted path (`status`, `data.state`, `checks.0.state`) or a JSON Pointer (`/data/state`).
- **Down when it is** and **Up when it is**: the values meaning Down and Up, compared without regard to case. JSON `true`, `false` and numbers match their text, so a boolean field maps with `false` and `true`. An alert whose state is in neither list is answered `202` and ignored.
- **Message field** (optional): its text becomes the incident's root cause, capped at 300 characters.
- **Alert id field** (optional): a delivery with the same alert id and state as the last one is a repeat. It refreshes when the alert was last seen and changes nothing else.

Three payload shapes are built in (`{"status": "down" | "up"}`, `{"state": "alerting" | "ok"}` and `{"is_up": false | true}`); pick one and edit the fields if your tool's payload differs.

**Signing** is optional, but without it anyone who has the webhook URL can send alerts, and the form says so. With **Require a signature** on, every alert must carry an HMAC-SHA256 of the raw request body under the shared secret, as hex (optionally prefixed `sha256=`), in the header you name; anything else is answered `401`. With **Require a signed timestamp** on as well, every alert also carries its send time in Unix seconds in the timestamp header you name, and the signature covers `<timestamp>.<body>`; an alert sent more than 5 minutes from now is answered `401`, so an old alert sent again does nothing.

What the endpoint answers: `200` recorded (with `state` and `duplicate`), `202` ignored, `400` not JSON, `401` signature missing or wrong, `404` no monitor has this token, `413` body over 64 KiB, `429` too many alerts for this token, or too many guessed tokens from this sender (send it again after `Retry-After` seconds), `503` could not be stored (send it again). Each token may send a burst of 10 alerts, then one every 3 seconds, counted in each `web` process. Only the mapped message and a redacted excerpt of the body (at most 1 KiB, values under keys such as `token`, `secret` or `password` removed) are stored with a Down; the token never appears in logs.

A Down opens a Not posted incident like any other monitor. Since there is nothing to check again, the unattended post guard (above) posts it only while the tool is still alerting: no Up has arrived since the Down, and the last Down alert is no older than the monitor's **Post only within** window (30 minutes by default, 5 minutes to a day). Tools that repeat an alert while it is open keep it fresh; past the window, nothing posts by itself, the team is told, and the sweep tries again each minute, so the next Down alert lets it post. Keep the monitor's escalation window shorter than that window: a tool that alerts only once would otherwise never post by itself under Confirm first. As for heartbeats, nothing posts while no `web` process is accepting alerts, and a monitor that has never been Up since it was set up waits for a person.

## Importing monitors

**Import** on the Monitors page (or `POST /api/v1/status/monitors/import`) takes a CSV or JSON file with these columns: `name` (required), `type` (`manual`, `http`, `keyword`, `port` or `dns`; empty is `http` with a URL and `manual` without), `url` (the URL, `host:port` for a port check, or the name for DNS), `interval` (seconds), `keyword`, `group` (created when missing), `public_name` and `visibility` (`everyone` or `hidden`). JSON is a list of objects, or `{"monitors": [...]}`. Download template gives a CSV with one row of each type.

Choosing a file checks every row as New monitor would and shows what is wrong by row, along with the plan's limits for the whole file. Nothing is created until every row is right. A name already in use is refused, so importing the same file twice creates nothing the second time. Heartbeat and Inbound alert monitors are made from New monitor, which shows their URL. At most 200 monitors go in one file.

## Pooled deployments

A pooled (multi-workspace) deployment keeps the prober's state in the registry database (`QUACKBACK_CONTROL_DATABASE_URL`) instead of each workspace's database:

- `cp_monitor_sources`: one row per source, with its shard count and the stored circuit breaker.
- `cp_monitor_prober_shards`: one lease per source and shard.
- `cp_monitor_epochs`: one counter per source, so a new owner of a shard always has a higher epoch. Never reset it.
- `cp_workspace_monitoring`: one row per workspace that has monitors, which probers read every 15 seconds to find their workspaces and notice edits.

These tables are created by the registry database's own migrations, not by this app's. A pooled prober checks for them at start; while any is missing it logs an error and checks nothing until the migration has run and the process restarts.

Fresh check requests and answers live on each workspace's own `status_monitor_source_state` rows, so they need nothing in the registry database.
