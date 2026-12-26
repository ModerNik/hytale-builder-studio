# Contributing to Hytale Builder Studio

Thank you for your interest in contributing to Hytale Builder Studio! This guide explains how to set up your environment, follow our architecture and UI rules, and submit pull requests.

## Prerequisites

- **Node.js 24+** and **npm**
- **Windows 10/11 x64** (target platform for the Electron desktop app)
- **Git**

You can run the dev server, inspect the UI kit (`/kit`), work on the 3D viewer and hand editor, edit documentation, and run the full unit test suite without access to the proprietary BS Engine source.

## Getting started

```bash
git clone https://github.com/ModerNik/hytale-builder-studio.git
cd hytale-builder-studio
npm install
npm run dev
```

To run the app against an isolated profile without modifying your saved settings (inheriting your installed app settings and local `.env*` from the repo or primary git worktree so the engine and Hytale paths work out of the box). **It opens your real workspace too:** set `BS_WORKSPACE` to a separate copy, and the export folders such as `BS_PREFABS`, before you change or export builds:

```powershell
$env:BS_USER_DATA = 'out/test-profile'; npx electron-vite dev -- --remote-debugging-port=9223
```

To test a genuinely unconfigured first-run state instead, add `$env:BS_CLEAN_PROFILE = '1'`. Delete `out/test-profile` when you are done, and keep temporary build outputs and test profiles under `out/` (which is gitignored).

To override setup paths or settings in development (for example, pointing `BS_WORKSPACE` at a dedicated dev copy), copy `.env.example` to `.env` (gitignored) in the primary checkout or worktree and set only the `BS_*` variables you need. These files are read only in development and never bundled into releases.

## Architecture and UI rules

### Feature-Sliced Design (`src/renderer/src/`)

The renderer follows Feature-Sliced Design with six strict layers:

```text
shared < entities < features < widgets < pages < app
```

- A layer may only import from layers below it (enforced by ESLint).
- Inside each slice, `ui/` holds presentational components and `model/` holds stores, hooks, queries, and pure logic with colocated `*.test.ts` files.
- `ui/` components must not directly import `@/shared/api/*`, `@tanstack/react-query`, or `zustand` store factories.

### Design system and UI kit

All UI work follows [docs/DESIGN.md](docs/DESIGN.md) and the custom **Neutral Surface & Primary** OKLCH token system in `src/renderer/src/app/styles/main.css`.

When adding or changing a component, variant, state, or token:

1. **Design it first** in [docs/DESIGN.md](docs/DESIGN.md) (tokens only, dark and light themes, density rules, keyboard accessibility, reduced motion).
2. **Add or update it in the kit** under `src/renderer/src/shared/ui/` (or the owning slice's `ui/`) and add a showcase section in `src/renderer/src/pages/kit/sections/`. View all components live in development at **Settings → Advanced → UI kit** (`/kit`).
3. **Use it in screens** — never write hex/OKLCH literals, pixel font sizes (`text-[13px]`), native `<select>`, or `title=` tooltips on buttons.

## Before you open a pull request

Run all local verification checks (GitHub Actions runs the same lint, typecheck and tests on pull requests, and the release pipeline on `v*` tags):

```bash
npm run typecheck
npm run lint
npm test
```

If you changed color tokens, `src/renderer/src/app/styles/tokens.test.ts` automatically verifies WCAG 2.2 contrast ratios across both themes. If you changed user documentation in `src/renderer/src/pages/docs/content/`, `src/renderer/src/pages/docs/model/docs.test.ts` verifies all page links and heading anchors.

## Branches and commit messages

- Create a topic branch from `development` using lowercase kebab-case: `<type>/<short-description>` (for example `fix/viewer-selection` or `feat/ruler-copy`).
- Follow conventional commits: `type: message` or `type(scope): message` (for example `fix(editor): preserve stair shape when painting`). Never use `repo` as a scope.
- Pull requests are squash-merged into `development` to keep release history clean.

## Licensing of contributions

By submitting a contribution to Hytale Builder Studio, you agree that your contribution is licensed under **AGPL-3.0-only**, together with the integration permission in [legal/ADDITIONAL_PERMISSIONS.md](legal/ADDITIONAL_PERMISSIONS.md) and the additional terms in [legal/ADDITIONAL_TERMS.md](legal/ADDITIONAL_TERMS.md). See [LICENSE](LICENSE) and [legal/licensing.md](legal/licensing.md) for details.
