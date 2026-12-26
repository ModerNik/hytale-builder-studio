# Settings reference

> Every Settings section, and every key in `settings.json` with its default.

Settings save automatically. A dot next to a section in the Settings rail means something there
still needs setup.

First-run setup creates the workspace, assets, exports, runtime and cache folders automatically.
Keep the defaults and continue, or customize them. Only the AI step can be skipped; tools, textures
and writable export storage must pass their checks before setup finishes. Existing settings and builds
are preserved when setup is run again.

## General

| Item             | Does                                                                                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Theme            | **Dark** (default), **Light**, or **System** to follow Windows' app mode                                                                                                               |
| Interface size   | Zoom the whole UI from 67% to 200% (`Ctrl −` / `Ctrl +` / `Ctrl 0`)                                                                                                                    |
| Workspace folder | **Open folder** in Explorer, or **Change…**. Changing it requires jobs, reviews and assistant sessions to be finished (see [Workspace and files](workspace.md#changing-the-workspace)) |
| Import builds    | Copy builds from another folder (see [Workspace and files](workspace.md#importing-builds-from-another-folder))                                                                         |
| Updates          | Current version and update state; **Check now** or **Restart to update**                                                                                                               |
| Licenses         | Open **Licenses and notices** (`THIRD_PARTY_NOTICES.txt`)                                                                                                                              |
| Setup guide      | **Run setup again**. Builds and settings are kept                                                                                                                                      |

## Keyboard shortcuts

Every command with its keys, grouped by area. Search by command, scope or key, or show only the
**Customized** or conflicting ones.

- Record new keys for a command, clear them, or reset that command; **Reset all** restores every default.
- Two commands conflict when they share keys and can be active at the same time. The app marks the
  conflict and leaves you to change one of them.

The defaults are listed in [Building and viewing](building.md#keyboard-shortcuts).

## Hytale

Leave a field empty to use what Hytale Builder Studio detects automatically, shown in gray.

| Field              | Default when empty                                                          | Needed for                                      |
| ------------------ | --------------------------------------------------------------------------- | ----------------------------------------------- |
| Hytale install     | Auto-detected Hytale home (`patchline.json`, `install/`, `Saves/`, `Mods/`) | Block catalog, textures, worlds & mods          |
| Patchline          | `release` (or `pre-release` when installed)                                 | Default target for new projects                 |
| `Assets.zip`       | Detected from `<hytaleHome>/install/<patchline>/package/game/latest/`       | Slim cached render pack & native item icons     |
| Extra Asset Packs  | None                                                                        | Optional layered mod Asset Pack ZIPs or folders |
| Export destination | World `prefabs/`, Asset Pack `Server/Prefabs/`, or custom folder            | **Export**                                      |

## Linter

Toggle the linter on or off and enable or disable each lint rule individually. Turning the linter off
skips automatic checks in the workspace and hides the lint suggestions in **Export**. Suggestions
never block an export; invalid blocks always do, because the engine can't build them. Turning off
**Dark areas** also skips the dark-cell light flood fill during checks.

## Providers

The provider for new threads and variants (Claude, Codex, Antigravity or Ollama), each one's
installation and sign-in status, Ollama's server address and model, and **Variants drafted at once**
(2–6, default 3). Changing Ollama's address or model reloads the window, clears the variants'
transcripts and ends background work. See [Providers](ai-assistant.md).

## External agents

The MCP server address and copyable setup snippets for Claude Code, Codex CLI and Claude Desktop. See
[External agents](external-agents.md).

## Build tools

Tools Hytale Builder Studio installs and manages in its own folder.

| Tool            | Does                                   | Actions                                      |
| --------------- | -------------------------------------- | -------------------------------------------- |
| Build engine    | Generates and checks builds            | **Install**, **Repair**, **Roll back**       |
| Preview browser | Renders preview images and site pages  | **Install** (Edge is used when installed)    |
| Git             | Keeps a history of every build version | **Install** (an installed Git is used first) |

- **Install** and **Repair** use included archives or download the engine for the app's exact version,
  check its SHA-256 and length, extract it into a new folder, and test its imports and the engine
  bridge before switching to it. A failed or canceled install keeps the working version.
- **Repair** always creates a new folder; older versions are kept.
- **Roll back** checks and reactivates the previous build engine version. The app version stays the same.
- Setup preserves an existing Git identity and fills missing values locally with
  `Hytale Builder Studio User <user@hytale-builder-studio.invalid>`. The identity form intentionally changes the
  workspace's name and email; global Git configuration is never changed.
- **Initialize workspace Git** retries repository setup after Git is installed.

## Advanced

- **Documentation**: opens these pages inside the app, like the book icon in the title bar.
- **Diagnostics**: every requirement checked again, with **Copy report** for support.
- **Custom program and folder locations**: manual overrides. Only change them if you were asked to;
  an empty field uses the detected location shown in gray. Changing the Codex or Git Bash program
  reloads the window, clears the variants' transcripts and ends background work.

| Field                | Default when empty                                                      |
| -------------------- | ----------------------------------------------------------------------- |
| Claude Code program  | Detected `claude.exe` (usually `~/.local/bin/claude.exe`)               |
| Codex program        | Found on PATH                                                           |
| Git Bash program     | Found automatically                                                     |
| Python runtime       | `<active build tools>/python.exe`                                       |
| Build tools folder   | `%APPDATA%\hytale-builder-studio\runtime`                               |
| Active build tools   | Filled in when tools are installed (`<build tools folder>/current`)     |
| Cache folder         | `%APPDATA%\hytale-builder-studio\cache`: packs, renders, export staging |
| Assets folder        | `<workspace>/assets`                                                    |
| App resources folder | Bundled with the app (`<app resources>/engine/`)                        |

Set **Build tools folder** before installing tools to keep them somewhere else.

## settings.json

Stored at `%APPDATA%\hytale-builder-studio\settings.json`. Relative paths resolve against the workspace.
Older settings files are migrated automatically and backed up to `settings.json.v1.bak`.

| Key               | Type                                                      | Default                                 | Meaning                                                                           |
| ----------------- | --------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------- |
| `version`         | `2`                                                       | `2`                                     | Schema version                                                                    |
| `workspace`       | path                                                      | `""`                                    | The workspace folder                                                              |
| `setup`           | object                                                    | `{ step: "welcome", completed: false }` | First-run setup progress                                                          |
| `saves`           | path                                                      | `""`                                    | Optional Hytale `Saves/` folder override                                          |
| `resources`       | path                                                      | `""` (bundled)                          | Engine resources: workflow, catalogs, renderer assets                             |
| `runtime`         | path                                                      | `""`                                    | Active build tools folder                                                         |
| `runtimeHome`     | path                                                      | `""` (`<userData>/runtime`)             | Where managed tool versions are kept                                              |
| `previousRuntime` | path                                                      | `""`                                    | Previous build engine folder, for **Roll back**                                   |
| `browser`         | path                                                      | `""`                                    | Managed preview browser folder                                                    |
| `git`             | path                                                      | `""`                                    | Managed Git; an installed Git takes precedence                                    |
| `cache`           | path                                                      | `""` (`<userData>/cache`)               | Slim render packs, temporary renders and export staging                           |
| `assets`          | path                                                      | `""` (`<workspace>/assets`)             | Prefab library                                                                    |
| `importSource`    | path                                                      | `""`                                    | An older checkout offered as an import suggestion; never activated automatically  |
| `python`          | path                                                      | `""` (`<runtime>/python.exe`)           | Python interpreter with the `hyb` engine installed                                |
| `hytaleHome`      | path                                                      | `""` (detected)                         | Hytale installation root                                                          |
| `patchline`       | `"release"` \| `"pre-release"`                            | `"release"`                             | Default Hytale patchline for new projects                                         |
| `assetsZip`       | path                                                      | `""` (detected)                         | Optional override for `Assets.zip`                                                |
| `extraPacks`      | `string[]`                                                | `[]`                                    | Optional layered mod Asset Pack ZIPs or folders                                   |
| `pack`            | path                                                      | `""`                                    | Optional override for the cached slim render pack ZIP                             |
| `exportMode`      | `"world"` \| `"asset-pack"` \| `"folder"`                 | `"folder"`                              | Default export destination                                                        |
| `exportWorld`     | path                                                      | `""`                                    | Selected World Save folder when `exportMode === "world"`                          |
| `exportAssetPack` | string                                                    | `""`                                    | Selected Asset Pack name when `exportMode === "asset-pack"`                       |
| `exportModsDir`   | path                                                      | `""` (detected)                         | Optional `Mods/` folder override when `exportMode === "asset-pack"`               |
| `prefabs`         | path                                                      | `""`                                    | Custom export folder when `exportMode === "folder"` (`HYB_PREFABS`)               |
| `claude`          | path                                                      | `""` (detected)                         | `claude.exe`                                                                      |
| `provider`        | `"claude"` \| `"codex"` \| `"antigravity"` \| `"ollama"`  | `"claude"`                              | Provider for new threads                                                          |
| `codex`           | path                                                      | `""` (detected)                         | `codex.exe`                                                                       |
| `gitBash`         | path                                                      | `""` (detected)                         | Git Bash, needed by Claude Code on Windows                                        |
| `ollamaEndpoint`  | URL                                                       | `"http://127.0.0.1:11434"`              | Ollama server                                                                     |
| `ollamaModel`     | string                                                    | `""`                                    | An installed Ollama model                                                         |
| `agentAllow`      | `{ [build]: string[] }`                                   | `{}`                                    | Per-build **Always** permission rules, `Tool` or `Tool(prefix)`                   |
| `variantCap`      | 2–6                                                       | `3`                                     | Variant sessions at once for each build                                           |
| `appearance`      | `{ theme: "dark" \| "light" \| "system", scale: 0.67–2 }` | `{ theme: "dark", scale: 1 }`           | Color theme (`system` follows the OS) and UI zoom scale                           |
| `linter`          | `{ enabled: boolean, rules: Record<LintRule, boolean> }`  | `{ enabled: true, rules: { ... } }`     | Master linter switch and per-rule toggles (7 Hytale rules, all `true` by default) |
| `shortcuts`       | `{ [command]: keys \| null }`                             | `{}`                                    | Changed keyboard shortcuts by command ID; `null` means no keys                    |

The schema is `SettingsSchema` in `src/shared/api.ts`.
