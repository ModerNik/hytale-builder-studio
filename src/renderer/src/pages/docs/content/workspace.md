# Workspace and files

> Where Hytale Builder Studio keeps your builds, what each file is for, and how Git history works.

## Files are the source of truth

Hytale Builder Studio has no database. Everything it shows comes from plain files in your workspace, and a
file watcher refreshes the app when they change. That means you, the in-app assistant, and an
external agent such as Claude Code in its own terminal can all work on the same build at once
(**companion mode**): the app watches the files while the agent edits them.

App settings are separate, in `%APPDATA%\hytale-builder-studio\settings.json` (see
[Settings reference](settings.md)).

## Workspace layout

```
<workspace>/
  .git/                       created by Hytale Builder Studio when Git is available
  assets/                     prefab library (Labs → Prefabs); not tracked by Git
  builds/
    <name>/                   one build
    _examples/<name>/         folders starting with _ group more builds one level down
    _archive/<name>/          deleted builds (sources and DESIGN.md kept)
```

A folder under `builds/` counts as a build when it contains `build.py` or `DESIGN.md`. The Gallery
sorts builds by their newest version or preview.

## A build's files

```
builds/<name>/
  build.py                    the generator script the engine runs
  DESIGN.md                   brief, status, review log and results (see below)
  project.json                display name shown in the app (optional; defaults to folder name)
  hytale.json                 project Hytale patchline target (release / pre-release)
  data/edits.json             hand edits applied in the Editor (optional)
  data/terrain.npz            terrain written by Build location (optional)
  data/schematics/            imported source prefabs, normalized blocks and placement metadata
  refs/                       reference board: images plus index.json
  review/round_N.json         one saved review each
  out/                        generated output; not tracked by Git
    <stem>.prefab.json        a version (or <stem>.lpf for large >= 300k block builds)
    <stem>.hytale.json        prefab metadata sidecar (size, origin, patchline)
    <stem>.parts.npz          named parts of that version, when the script uses c.op
    <stem>_3d/iso_*.png       isometric renders used for Gallery project previews
    <stem>_3d/sheet.png       render sheet of that version
    <stem>_ctx/sheet.png      render sheet in context
    .diff/<a>__<b>/           Diff overlays
    .parts/<stem>/            Highlight and Isolate overlays
```

Every `.prefab.json` or `.lpf` in `out/` is a **version** of the build; the newest is selected by
default.

Each build also has a **Hytale patchline** (`release` or `pre-release`) in `hytale.json`. Choose it
when creating a project; new drafts and exports resolve assets from that patchline's cached pack. To
move a project to the other patchline, open it and choose **⋯ → Change version**. Hytale Builder Studio
checks the generator and imported prefabs against the new patchline before saving the change. New
drafts and exports use the new patchline. Existing drafts keep theirs.

### What the app writes

| File                                                         | Written by                                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `DESIGN.md` `## 1. Brief (date)`                             | The **Brief** form in the Agent panel, and the assistant's `write_brief` tool (asks before it replaces one)                     |
| `DESIGN.md` `### Round N` gists                              | **Review → Save and send**, and the assistant's `log_round` tool (asks first)                                                   |
| `DESIGN.md` results table                                    | **Export**, after it saves                                                                                                      |
| `review/round_N.json`                                        | **Review**                                                                                                                      |
| `refs/`                                                      | The **References** board, and the assistant's reference tools                                                                   |
| `project.json`                                               | **New build** and **Rename**                                                                                                    |
| `hytale.json`                                                | **New build** and **⋯ → Change version**                                                                                        |
| `data/edits.json`                                            | The **Editor** (hand block edits, rotations, fillers, fluids)                                                                   |
| `data/site.json`, `data/terrain.npz`, `ORIGIN` in `build.py` | **Build location → Save location** (confirms before overwriting terrain), and the assistant's `save_location` tool (asks first) |
| `data/schematics/`                                           | **New build → Start from a prefab** and **Import prefab**                                                                       |
| `out/`                                                       | Build jobs run by the engine                                                                                                    |

### DESIGN.md

`DESIGN.md` is the build's notebook: the brief, a `## Status` block, and a log of reviews
(`### Round N: title`). The **Design log** screen renders it.

The `## Status` block belongs to the assistant. The app never edits it, and every DESIGN.md write
checks that Status came through unchanged; ask the assistant when Status should change. A manual
**Edit** in the Design log saves the whole file but refuses a change to Status, or a file that changed
on disk since you opened it.

## Deleting a build

**Delete** in the Gallery keeps the knowledge: `build.py`, `DESIGN.md` and the other sources move to
`builds/_archive/<name>/`, so they stay in Git history. Only `out/` (drafts and renders) goes to the
Recycle Bin. Full builds already exported to your Hytale world or Asset Pack folder are not touched.

**⋯ → Delete selected version** in a build sends one version to the Recycle Bin.

## Git

When Git is available, choosing a workspace, importing, or creating a build initializes a repository
if there is none. Hytale Builder Studio:

- never resets a repository, inherits a parent repository, or changes your global Git identity;
- adds its exclusions to `.git/info/exclude`, not your `.gitignore`, so `out/`, caches, `.venv/`,
  `assets/`, `.claude/`, `.codex/` and `.env*` stay untracked;
- commits only the exported build's folder, at the end of each [Export](review-and-export.md#export),
  with the message `<name>: ship <version>`, and never pushes. If Git isn't set up, Export still
  saves the prefab and skips the commit.

**Settings → Build tools** can fill a missing workspace-local commit identity (name and email). Global
configuration and credentials are left alone. **Initialize workspace Git** retries setup after Git is
installed.

## Importing builds from another folder

**Settings → General → Import builds** copies builds from an older checkout into your workspace.

1. Choose the source folder and the destination workspace (a new destination folder is created
   automatically when you copy). Assets are included by default.
2. Preview the import to review the build and file counts, size, free space and any absolute paths
   that may need fixing.
3. Copy. The source stays intact and existing destination files are never overwritten.

Imports keep builds, archives, data, reviews, references and outputs. They leave out checkout code,
Python environments, credentials and Git or agent history. The destination drive needs hard-link
support (for example NTFS). A failed or canceled import rolls back its own files, and
**Recover interrupted import** finishes or cleans up an import that was cut off.

## Changing the workspace

Change it in **Settings → General → Workspace folder**. Jobs, reviews and assistant or variant
sessions must finish or close first. Switching restarts the file watcher and the engine bridge and
clears workspace state and the per-build **Always** permission rules.
