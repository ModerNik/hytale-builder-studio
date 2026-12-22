# Getting started

> Install Hytale Builder Studio, run first-run setup, and create your first build.

## Requirements

| Need                                       | Why                                                                                        | Required     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------ | ------------ |
| Windows 10/11 x64                          | The installer and the managed build engine are Windows x64                                 | Yes          |
| A workspace folder                         | Where your builds, references and reviews are kept                                         | Yes          |
| Hytale (`Assets.zip`, release/pre-release) | Block catalog, textures and `.blockymodel` geometry for the 3D view and previews           | For textures |
| An export destination                      | World `prefabs/`, Asset Pack `Server/Prefabs/`, or custom folder (`.prefab.json` / `.lpf`) | For export   |
| Claude, Codex, Antigravity or Ollama       | An AI assistant that drafts and revises builds                                             | No           |

## Install

1. Download `hytale-builder-studio-<version>-setup.exe` from the newest release on
   [GitHub Releases](https://github.com/ModerNik/hytale-builder-studio/releases).
2. Run it. It installs per user into `%LOCALAPPDATA%\Programs\hytale-builder-studio`, with no admin prompt, and
   adds a Start menu entry and a desktop shortcut named **Hytale Builder Studio**.
3. The installer is not code-signed, so Windows SmartScreen warns once: choose **More info → Run anyway**.

## First-run setup

The setup guide opens on first launch. Folder defaults need no changes, tools prepare automatically,
and AI can be skipped. Tools and Hytale assets must be ready before setup finishes.
Run it again any time from **Settings → General → Setup guide**.
Your builds and settings are kept.

| Step            | What you do                                                                                                                                                       | Where to change it later      |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| 1. Welcome      | Overview                                                                                                                                                          | —                             |
| 2. Workspace    | Keep `%APPDATA%\hytale-builder-studio\workspace` or choose another folder. Assets, tool storage and cache have defaults too. You can also import existing builds. | Settings → General / Advanced |
| 3. Build tools  | Wait for automatic checks and preparation of Engine, Git, a preview browser and local build history                                                               | Settings → Build tools        |
| 4. Hytale       | Check detected `Assets.zip`, patchline (`release` / `pre-release`), optional mod Asset Packs, and default export destination.                                     | Settings → Hytale             |
| 5. AI assistant | Pick Claude, Codex, Antigravity or Ollama and connect it                                                                                                          | Settings → AI assistant       |
| 6. Ready        | Required checks must pass before opening the app; AI can be added later                                                                                           | —                             |

### Build tools

| Tool            | Does                                   | Notes                                                                                                                 |
| --------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Build engine    | Generates and checks builds            | Included in the installer or downloaded for the app's exact version, checksum-verified, then tested before activation |
| Preview browser | Renders preview images and site pages  | An installed Microsoft Edge is used first; otherwise a headless Chromium is downloaded into managed storage           |
| Git             | Keeps a history of every build version | An installed Git is used first; otherwise a portable MinGit is installed                                              |

A failed or canceled install keeps the tools that already worked. See
[Settings reference → Build tools](settings.md#build-tools) for repair and rollback.

### Hytale

- **Hytale installation & patchline**: auto-detected from your Hytale install (`release` or
  `pre-release`). Hytale Builder Studio extracts a slim local render pack (~17 MB) from your own
  `Assets.zip`. No Hytale assets ship with the app.
- **Extra Asset Packs**: optional mod Asset Pack folders or ZIPs layered on top of vanilla assets.
- **Export destination**: choose a **World Save** (`<World>/prefabs/<Build>/`, immediately visible in
  Hytale's Creative Paste Tool `E`), a **Custom Asset Pack** (`<Mods>/<Pack>/Server/Prefabs/<Build>/`),
  or a **Custom folder**.

### AI assistant

Select **Install** if a CLI is missing. Studio uses Windows Package Manager (WinGet) and checks again after installation.

- **Claude** uses the account signed in to Claude Code when you choose **Use Claude Code account**. You can also choose separately billed API access with **Use API key**.
- **Antigravity** uses **Sign in with Google** through Antigravity CLI.
- **Codex** signs in with **Sign in with ChatGPT**, which opens your browser.
- **Ollama** uses a server you already run and a model you already installed. Hytale Builder Studio never
  downloads models.

Details: [AI assistant](ai-assistant.md).

## Your first build

1. In the **Gallery**, choose **New build** and enter a project name (for example `Stone Bridge` or
   `Harbor Lighthouse #2`). Spaces, numbers, Unicode and symbols up to 100 characters are supported.
   This needs the build engine and Git.
2. The engine creates its starter scaffold in `builds/<slug>/` (with the display name saved in
   `project.json`) and the build opens.
3. Press **Ctrl Enter** (or **⋯ → Generate draft**) to build a draft and see it in 3D.
4. Open the AI assistant with **Ctrl J** and describe what you want, or edit `builds/<slug>/build.py`
   yourself. Hytale Builder Studio picks up file changes automatically.
5. When a version looks right, use **Review** to compare and give feedback, and **Export** to
   build it in full and save it to your Hytale world, Asset Pack or folder.

Next: [Building and viewing](building.md).

## Updates

Installed copies check for a new release shortly after launch, download it in the background, then show
**Restart to update** (a toast, and **Settings → General → Updates**). If you don't restart, the update
installs the next time you quit. **Check now** checks on demand. Development runs never check.

Until 1.0.0, releases are marked as pre-releases on GitHub, and 0.x installs update from them.
