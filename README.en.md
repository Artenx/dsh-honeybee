# DSH-HoneyBee (DSHB)

<p align="center">
  <img src="assets/dshb-logo.jpg" alt="DSHB" width="80" />
</p>

<p align="center">
  <a href="README.md">简体中文</a> | <a href="README.en.md">English</a>
</p>

<p align="center">
  <strong>A cloud-native agent workbench built on deepseek-harness — start turning your ideas into reality, anywhere.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-green?style=flat-square" alt="MIT" /></a>
  <a href="https://github.com/topics/dsh-plugin"><img src="https://img.shields.io/badge/topic-dsh--plugin-amber?style=flat-square" alt="dsh-plugin" /></a>
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/upstream-dsh%400.3.0--rc.2-blue?style=flat-square" alt="upstream dsh 0.3.0-rc.2" /></a>
  <img src="https://img.shields.io/badge/status-developing-orange?style=flat-square" alt="status" />
</p>

A single web entry drives execution environments across multiple cloud hosts or Docker containers. The agent loop, LLM calls, sessions, and persistence stay centralized in the management side, while file, command, and terminal operations are transparently dispatched to local or remote nodes. Delivered as plugins with no changes to upstream source. Adapted for mobile browsers so operations are always at hand.

> Desktop note: the DSH desktop app boots the `web` profile internally, so dsh-honeybee installs directly from the desktop **Plugins** page. The WebServer still binds `127.0.0.1`, and the auth gate admits loopback requests, so the desktop client needs no login. The Authentication settings entry appears only in the browser-based Web app.

---

## Features

- **Multi-node execution**: local host, local Docker, remote SSH, and remote Docker execution nodes — all connections initiated by the management side
- **Container lifecycle management**: creating a Docker node with an image auto-provisions a container, with pull-up / restart / stop controls
- **On-demand artifact download**: click a produced file on a container or remote workspace to stream it straight from the node — no write-back needed
- **Credential custody**: SSH passwords and private keys centrally managed by the management side
- **Node management UI**: node CRUD, connection tests, directory-tree workspace creation, with built-in mobile-screen adaptation
- **Workspace project instructions**: view and edit each workspace's instructions from its actions menu; instructions propagate to other devices through sync
- **Multi-device bidirectional sync**: work nodes, workspaces, and sessions sync automatically between DSH instances that have this plugin installed (every-5-minute schedule, stoppable at any time). Remote session updates transfer as event-tail deltas, and large attachments use a disk-level streaming channel
- **Single-admin authentication**: login page + session cookies to lock down the exposed network entry

## Installation

### Prerequisites

- Node.js `^24.22.3 || >=26.13.1` (required by DSH 0.3.0)
- pnpm >= 11
- A runnable DSH environment
- Docker Engine pre-installed on the target host if using Docker nodes

### Install from npm (recommended)

```sh
dsh plugin --profile web add @artenx/dshb
```

Restart the corresponding DSH Web profile after installation.

Desktop users: open the DSH desktop app → **Settings → Plugins → More**, search for `@artenx/dshb`, and install. **Restart the desktop client once after installing or upgrading** so the plugin's server and UI halves take effect together.

### One-command source deploy

```sh
curl -fsSL https://raw.githubusercontent.com/Artenx/dsh-honeybee/main/scripts/bootstrap.sh | bash
```

The script detects `dsh` (uses it when present and otherwise runs the pinned version), clones the repository, builds it, and installs the single `@artenx/dshb` plugin. Start the corresponding DSH Web profile when done.

Useful overrides: `DSH_HOME` (default `~/.dsh`), `PROFILE` (default `web`):

```sh
DSH_HOME="$HOME/.dsh-prod" PROFILE=prod \
  curl -fsSL https://raw.githubusercontent.com/Artenx/dsh-honeybee/main/scripts/bootstrap.sh | bash
```

### Install from source

```sh
pnpm install
pnpm build
# Install into the web profile
./scripts/install.sh
dsh --profile web
```

## Usage

1. Start `dsh web` (browser) and complete first login, or open the DSH desktop app and use it directly (desktop loopback requests are admitted automatically)
2. Go to **Settings → Work Nodes** and add a node (SSH or Docker); you can "Test Connection" first
3. Click "Add Workspace" in the session area, choose an online node, and pick a remote directory from the tree
4. Read/write files and run commands on the workspace from the session — operations are routed to the node automatically
5. Produced files under a container or remote workspace download on demand when clicked
6. Multi-device: install this plugin on another device's DSH and add a sync peer (SSH pointing at this machine) — work nodes, workspaces, and sessions sync bidirectionally; remote session updates transfer incrementally

## Sync

- **Add a sync peer**: Settings → Sync Peers → New; fill in the peer's SSH details and remote web port, then "Test SSH Handshake". The peer's DSH home, profile, and web port can be auto-discovered over SSH
- **Automatic sync**: set the schedule to "Every 5 minutes" and work nodes, workspaces, and sessions sync bidirectionally on schedule; a running sync can be stopped at any time
- **Sync scope**: remote session updates transfer as event-tail deltas; large attachments stream through a disk-level channel outside the sync memory budget
- **Session archives**: before a sync overwrites a local version, unsynced local edits are archived automatically and can be restored from the archive list

## Documentation

- [Requirements](docs/spec/requirements.md)
- [Design](docs/spec/design.md)
- [Task list](docs/spec/tasklist.md)

## License

[MIT](LICENSE)
