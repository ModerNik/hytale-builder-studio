<p align="center">
  <img src=".github/assets/hero.png" alt="Hytale Builder Studio: design Hytale builds with code and AI" width="100%">
</p>

<p align="center">
  <a href="https://github.com/ModerNik/hytale-builder-studio/releases"><img src="https://img.shields.io/badge/Download_for_Windows-x64_installer-2563eb?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows"></a>
  <a href="src/renderer/src/pages/docs/content/README.md"><img src="https://img.shields.io/badge/Documentation-Read_the_docs-334155?style=for-the-badge&logo=readthedocs&logoColor=white" alt="Read the docs"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0--only-0f766e?style=for-the-badge" alt="License: AGPL-3.0-only"></a>
</p>

<p align="center">
  <b>Hytale Builder Studio</b> is a Windows desktop workstation for designing Hytale builds with code and AI.<br>
  Describe a build, inspect and edit it in 3D, mark what to change, and export a ready-to-paste Hytale prefab.
</p>

<p align="center">
  <a href="#how-it-works">How it works</a> ·
  <a href="#features">Features</a> ·
  <a href="#get-started">Get started</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="#development">Development</a> ·
  <a href="#contributing">Contributing</a> ·
  <a href="#license">License</a>
</p>

---

## How it works

<p align="center">
  <img src=".github/assets/workflow.png" alt="Brief, Draft, Edit, Review, Export, then the next iteration goes back to Draft" width="100%">
</p>

Every build is a small Python script executed by a dedicated build engine. Because the geometry lives in code, builds stay exact, editable, and repeatable: change a roof pitch, wall height, or material palette and regenerate in seconds.

You can write and edit the script yourself, collaborate with an AI assistant directly inside the app, or connect an external agent over MCP. Hytale Builder Studio is where you inspect every version in 3D, make hand edits, compare drafts, record feedback, and export safely to your game.

---

## Features

### 🧱 Live 3D view and hand editor

Inspect every version in a live Three.js 3D viewport rendered with your own Hytale assets and `.blockymodel` geometry, complete with an interactive axis gizmo, a vertical Y-level clip slider to see inside, and preview render sheets. Switch to the **Editor** panel to modify blocks directly by hand — place, erase, pick, brush, paint, fill, stamp shapes, sculpt terrain, transform selections, measure with the ruler, and undo or redo every edit. Compare any two versions side by side or highlight added, removed, and changed blocks in 3D. Open **Render Studio** (`Ctrl+Shift+E`) to craft showcase renders with lighting presets, aspect framing, multi-angle sheets and up to 4K export.

### 🤖 Built-in AI assistant (optional)

Work with **Claude** (Claude Code account), **Codex** (ChatGPT sign-in), **Antigravity** (Google sign-in), or a local **Ollama** model in a docked side panel. The assistant edits build scripts, runs drafts, and displays results directly in the transcript. Setup detects installed CLIs and offers installation with WinGet. Permission modes, parallel variants and rewind support vary by provider. AI is completely optional — every other feature works without it.

### 📌 Visual reviews

Compare up to four versions side by side, pick a favorite, approve finished parts so later drafts preserve them, and drop numbered pins directly on blocks or preview sheets with notes. Saving a review writes structured feedback (`round_N.json` + `DESIGN.md` gist) and sends it straight back to the assistant.

### 🔀 Parallel variants

Explore 2 to 6 directions simultaneously from a single brief or review. Each lane runs in isolation on its own script copy, and you can send every finished variant into one Review to pick the winner.

### 🗺️ Fit builds to your world

Pick a Hytale world save in **Location** to explore it in an interactive 3D world map (**3D**, **Iso**, or **2D**). Scout a terrain footprint before drafting or preview your latest prefab draft directly on the terrain with position handles, ground snap, and 90° rotation, then save `terrain.npz`, `site.json`, and `ORIGIN = (x, y, z)` in `build.py` with one click. Hytale Builder Studio only reads world saves and never writes to them.

### 🧩 Parts, checks, and materials

Browse builds by named parts, color-code or isolate parts in 3D, send selected parts to the assistant with their exact coordinates and code lines, run optional structural lint checks with per-rule and 3D highlight toggles (invalid blocks, missing support, dark areas, broken or overlapping multi-blocks, hitbox gaps and clips), and inspect full material counts.

### 🎨 Reference board and Labs

Keep a per-build reference board (paste screenshots, drop images, save links and notes, filter by type, zoom images in a lightbox, and attach them to chat prompts) and read each build's **Design Log** as a scannable journal of its status, brief, decisions, reviews and exports. Use **Labs** (`Ctrl+K`, then "Labs") to explore block palettes, color gradients with shade checks, kit catalogs, and prefab libraries.

### 🚀 One-click automatic export

**Export** (`Ctrl+7`, the last build tab) does everything from one button: verifies your setup and destination folder, runs enabled lint rules as non-blocking suggestions, builds and verifies the Hytale prefab (`.prefab.json` or `.lpf`), saves it to your prefabs folder or Asset Pack, updates `DESIGN.md`, and commits `builds/<name>` locally.

### 📜 Plain files, Git history, and external agents (MCP)

There is no proprietary database and no vendor lock-in: builds are plain files in a workspace folder you choose, with local Git history for every build. Want to use **Claude Code**, **Codex CLI**, or **Claude Desktop** outside the app (including with a Claude subscription)? Hytale Builder Studio exposes a loopback-only MCP server at `http://127.0.0.1:7342/mcp` so external agents can view builds and open reviews directly inside the app.

---

## Get started

### Install

1. Download the latest Windows installer (`hytale-builder-studio-<version>-setup.exe`) from [GitHub Releases](https://github.com/ModerNik/hytale-builder-studio/releases).
2. Run the installer. It installs per user into `%LOCALAPPDATA%\Programs\hytale-builder-studio` (no administrator rights required).
   > **Note:** Releases are not code-signed yet, so Windows SmartScreen may show a one-time prompt: select **More info → Run anyway**.
3. Follow the first-run setup guide to choose your workspace, prepare the managed build tools, detect your Hytale installation, and optionally connect an AI assistant.
4. Click **New build** and press `Ctrl+Enter` to generate your first draft.

Installed copies check for new releases automatically and update in the background.

### Requirements

| Requirement       | Details                                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OS**            | Windows 10 or 11 (x64)                                                                                                                                          |
| **Hytale**        | Local Hytale installation (`Assets.zip`) for block assets and textures, plus Hytale Creative Paste Tool (`E`) to paste exported prefabs                         |
| **AI (optional)** | A Claude Code account, a ChatGPT account, an eligible Google account, a local Ollama server, or an external MCP client (Claude Code, Codex CLI, Claude Desktop) |

---

## Documentation

Full documentation lives in [`src/renderer/src/pages/docs/content/`](src/renderer/src/pages/docs/content/README.md) and is also built into the app: the book icon in the title bar.

| Guide                                                                                     | Covers                                                                                  |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [Getting started](src/renderer/src/pages/docs/content/getting-started.md)                 | Installation, first-run setup, build tools, updates                                     |
| [Workspace and files](src/renderer/src/pages/docs/content/workspace.md)                   | Workspace layout, build files, `DESIGN.md`, Git history, importing builds               |
| [Building and viewing](src/renderer/src/pages/docs/content/building.md)                   | Gallery, 3D viewer, hand editor, Compare/Diff, Parts, Checks, keyboard shortcuts        |
| [Review, design log and export](src/renderer/src/pages/docs/content/review-and-export.md) | Visual reviews, block pins, Design log, automatic 1-button Export                       |
| [Planning tools](src/renderer/src/pages/docs/content/planning-tools.md)                   | Build location (site picker), References board, parallel Variants, Labs                 |
| [Providers](src/renderer/src/pages/docs/content/ai-assistant.md)                          | Claude, Codex, Antigravity, Ollama, permissions, sessions, slash commands, studio tools |
| [External agents (MCP)](src/renderer/src/pages/docs/content/external-agents.md)           | Loopback MCP server setup for Claude Code, Codex CLI, and Claude Desktop                |
| [Settings reference](src/renderer/src/pages/docs/content/settings.md)                     | Every Settings section, custom shortcuts, and `settings.json` key with its default      |

---

## Development

### Prerequisites

- **Node.js 24+** and **npm**
- **Windows 10/11 x64** (for running the Electron app and packaging)
- **Python 3.14+** (only required when assembling a verified engine runtime archive)

### Running and testing locally

You can work on the Electron shell, 3D viewer, hand editor, UI kit, docs, and unit tests directly from this repository without engine source access:

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run dev
```

| Command                      | Description                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------ |
| `npm run dev`                | Start Electron + Vite dev server with hot reload (includes the `/kit` UI view) |
| `npm run typecheck`          | Run `typecheck:node` (main/preload) and `typecheck:web` (renderer)             |
| `npm run lint`               | Run ESLint (including Feature-Sliced Design layer and design-system checks)    |
| `npm test`                   | Run the Vitest unit test suite (`*.test.ts`)                                   |
| `npm run format`             | Format the repository with Prettier                                            |
| `npm run build`              | Typecheck and compile main, preload, and renderer bundles                      |
| `npm run build:renderer-lib` | Build the standalone Three.js renderer ES module (`out/hy-renderer/`)          |

To run against an isolated Electron profile without modifying your real profile, point `BS_USER_DATA` at a throwaway folder under `out/` and delete it afterwards. In development (including linked git worktrees), an empty `BS_USER_DATA` profile automatically inherits your local `%APPDATA%\hytale-builder-studio\settings.json` and `.env*` overrides so engine and Hytale paths work immediately. **It opens your real workspace too:** set `BS_WORKSPACE` to a separate copy, and the export folders such as `BS_PREFABS`, before you change or export builds:

```powershell
$env:BS_USER_DATA = 'out/test-profile'; npx electron-vite dev -- --remote-debugging-port=9223
```

Add `$env:BS_CLEAN_PROFILE = '1'` when you want a completely unconfigured first-run profile. To override specific paths or settings across all worktrees (such as pointing `BS_WORKSPACE` at a separate dev workspace), copy [`.env.example`](.env.example) to `.env` (gitignored) in the primary checkout. Development `.env*` files are loaded only when running unpackaged (`npm run dev` / `npm start`) and never in packaged releases or unit tests.

### Assembling a runtime and packaging (maintainers)

Official installers pair this application with a pinned, checksum-verified Windows x64 engine distribution (`runtime/engine.json`):

```bash
python scripts/build-runtime.py --engine-archive <verified-archive.zip>
npm run prepare:delivery
npm run build:win
```

In **Settings → Advanced**, set **Python runtime** to `out/runtime/engine/runtime/python.exe` (or set `BS_ENGINE_PYTHON` in your environment to enable engine-backed tests).

Releases ship from `main`: merge the release pull request from `development` (a merge commit titled `release <version>`), then push an annotated `v<version>` tag on that commit. `.github/workflows/release.yml` builds the installer, runs the tests and the runtime acceptance check, and uploads everything to a draft GitHub release. The workflow needs the `BS_ENGINE_TOKEN` secret, a token that can read the private engine releases.

Publish each draft by hand as a full release marked latest. Bump the version with `npm version <patch|minor|major>` in the release pull request.

---

## Project structure

```text
├── docs/
│   └── DESIGN.md                  # UI design system, tokens, and component specifications
├── legal/                         # AGPL section 7 terms/permissions, licensing map, shadcn MIT notice
├── runtime/                       # Pinned engine & portable Git source manifests
├── scripts/                       # Runtime assembly, license auditing, and packaging checks
└── src/
    ├── main/                      # Electron main process (IPC, workspace, engine bridge, agents, MCP, updater)
    ├── preload/                   # Context-isolated preload bridge
    ├── shared/                    # Shared Zod schemas, IPC types, Hytale patchlines and rotation math
    └── renderer/src/              # React 19 + Tailwind CSS v4 UI (Feature-Sliced Design)
        ├── app/                   # Shell, router, global styles & theme tokens (main.css)
        ├── pages/                 # Route screens (gallery, workspace, review, ship, settings, docs, dev /kit)
        ├── widgets/               # Composite blocks (workbench-shell, activity-center, block-editor, version-compare)
        ├── features/              # Cross-page actions (agent-chat, block-tools, render-studio, shortcuts, prefab/project import)
        ├── entities/              # Domain models & Three.js viewer
        └── shared/                # UI kit primitives, IPC client, domain-free utilities
```

---

## Contributing & Security

- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for development guidelines, Feature-Sliced Design rules, UI kit workflow ([docs/DESIGN.md](docs/DESIGN.md)), and commit/PR conventions.
- **Security:** See [SECURITY.md](SECURITY.md) for reporting vulnerabilities and details on local sandboxing and credential handling.

---

## Related

- **[Builder Studio](https://github.com/ModerNik/builder-studio):** the original app this one is based on, for Minecraft builds.
- **BS Engine:** Separately licensed proprietary build engine (source is private), distributed only in compiled form through official Hytale Builder Studio releases.

---

## License

Hytale Builder Studio's application and renderer source code is licensed under **AGPL-3.0-only**, with the integration permission in [legal/ADDITIONAL_PERMISSIONS.md](legal/ADDITIONAL_PERMISSIONS.md) and the attribution and naming terms in [legal/ADDITIONAL_TERMS.md](legal/ADDITIONAL_TERMS.md). See [LICENSE](LICENSE), [NOTICE](NOTICE), and the [component license map](legal/licensing.md) for full details.

- **Copyleft:** Anyone who distributes a modified version must publish its complete Corresponding Source under AGPL-3.0-only, use a different name and icon, clearly note that it was changed, and credit `"Based on Builder Studio by ModerNik"`.
- **BS Engine:** Separately proprietary and licensed only as part of official Hytale Builder Studio releases; this repository grants no engine redistribution or integration rights. Forks may implement the documented engine contract or obtain separate permission.
- **3D Renderer & Assets:** The 3D viewer is Hytale Builder Studio's own Three.js renderer built on permissively licensed dependencies. Hytale assets and textures are never bundled — they are extracted locally from your own Hytale installation.

> **NOT AN OFFICIAL HYTALE PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH HYPIXEL STUDIOS.**
