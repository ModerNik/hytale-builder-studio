# Review, design log and export

> How to compare versions and give feedback, read the build's history, and ship a finished build
> into your game.

## Review

Open it with **Review** in a build's screen tabs (`Ctrl 2`), or let the assistant open it with its `request_review`
tool. Review is where you tell the assistant (or yourself) what works and what doesn't.

- Up to **4 versions** side by side, each with its own view and its paste position.
- **Pick** the version you prefer.
- **Approve parts** chips: mark named parts that are done, so the next drafts keep them.
- **Pins**: click a block to drop a numbered pin with a note. A block pin records the cell (in the
  file's own coordinates), the block state and the camera view. Pins on a preview sheet record the
  pixel.
- **Notes**: free text for the whole review.

### Saving a review

**Save and send** writes `builds/<name>/review/round_N.json` and appends a short `### Round N` gist to
the end of the DESIGN.md log. If the assistant asked for the review, it receives the review and
continues.

With no assistant waiting, the button reads **Save review**. The toast offers to copy the line
`feedback in the app: <path>` so you can paste it into any chat; the build workflow reads the newest
round file either way.

### round_N.json

| Field                    | Content                                                                                                                                                    |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `round`, `build`, `date` | Review number, build name, `YYYY-MM-DD`                                                                                                                    |
| `question`               | What the review asked                                                                                                                                      |
| `files[]`                | Each version shown: `name` (stem), `path` (`builds/<name>/out/<stem>.prefab.json` or `.lpf`), `paste` (world position of its min corner, or null), `sheet` |
| `pick`                   | The picked file's `name`, or null for none of them                                                                                                         |
| `approved`               | Part names approved this review                                                                                                                            |
| `pins`                   | Numbered pins on blocks or sheet pixels, each with a note                                                                                                  |
| `notes`                  | Free text                                                                                                                                                  |

The schema is `ReviewRoundSchema` in `src/shared/api.ts`.

## Design log

**Log** in a build's screen tabs (`Ctrl 6`, `/build/<name>/log`) presents `DESIGN.md` and saved
`review/round_N.json` files as a structured build journal:

- A single non-sticky **Status** summary at the top (hidden when empty and never duplicated below),
  followed by **Brief**, **Decisions**, and any custom sections.
- **History** lists saved reviews and export results (newest first by default, with a sort toggle
  and live search). Review cards show the picked version, approved parts, structured pins, and
  clickable render sheets that open in the zoomable Lightbox.
- A slim **Contents** outline sits beside the journal on wide screens (or opens in a sheet when
  narrow) for quick jumping.
- **Edit** opens the raw Markdown editor while automatically preserving the assistant's `## Status`
  block on save, and safely detects external changes on disk.

## Export

**Export** (`Ctrl 7`, `/build/<name>/ship`, internally _ship_) sits at the end of the build tabs and
runs the full export automatically from a single **Export build** button.

Before exporting, you can choose:

- **Export format:** `.prefab.json` (Hytale v8 JSON, selected by default) or `.lpf` (Hytale v22
  binary prefab). Choose `.lpf` for large builds, from about 300,000 blocks. Drafts that large are
  saved as `.lpf` automatically, but Export always uses the format selected here.
- **Destination:** defaults to the target configured in **Settings → Hytale** — a **World Save**
  (`<World>/prefabs/<Build>/`, ready for Hytale's Creative Paste Tool `E`), a **Custom Asset Pack**
  (`<Mods>/<Pack>/Server/Prefabs/<Build>/`, auto-creating `manifest.json` if absent), or a
  **Custom folder**.

In a world or Asset Pack, an export replaces the same build's older file in the other format, because
Hytale loads the `.lpf` first when both exist. A custom folder keeps both.

Clicking **Export build** runs six automatic stages in order; click any stage to inspect its logs or
details:

| Stage                     | What happens                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Check setup               | Verifies the engine runtime and destination folder                                                                                               |
| Lint check (advisory)     | Runs enabled lint rules as non-blocking suggestions; warnings never stop export                                                                  |
| Build prefab              | Runs the full build and packages the chosen format into a temporary staging folder                                                               |
| Verify export             | Reads the packaged prefab back through the engine bridge to confirm block count and dimensions                                                   |
| Save to destination       | Copies the verified prefab into the chosen world, Asset Pack, or custom folder                                                                   |
| Update DESIGN.md & commit | Appends the export summary table to `DESIGN.md` and commits `builds/<name>` locally if anything changed. Skips the commit when Git is not set up |

Once finished, **Show in folder** opens the exported file in your file manager.
