import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { zipSync } from 'fflate'

const DEFAULT_HYTALE_PATCHLINE = 'release'

export interface ScenarioFixtureEnv {
  root: string
  workspaceDir: string
  resourcesDir: string
  exportDir: string
  cacheDir: string
  packPath: string
  pythonPath: string
  gitPath: string
}

/** Creates a valid 16x16 solid RGBA PNG (zero external dependencies). */
function makeSolidPng(r: number, g: number, b: number, a = 255, size = 16): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(data.length, 0)
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0)
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const rowStride = 1 + size * 4
  const raw = Buffer.alloc(rowStride * size)
  for (let y = 0; y < size; y++) {
    const rowOff = y * rowStride
    raw[rowOff] = 0
    for (let x = 0; x < size; x++) {
      const px = rowOff + 1 + x * 4
      raw[px] = r
      raw[px + 1] = g
      raw[px + 2] = b
      raw[px + 3] = a
    }
  }
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** Creates a valid 4x4x4 Hytale `.prefab.json` v8 parseable by Studio's 3D viewer. */
export function buildScenarioPrefabJson(variant: 'v1' | 'v2' | 'added' | 'changed'): string {
  const blocks: { x: number; y: number; z: number; name: string }[] = []
  const size = 4
  for (let y = 0; y < size; y++) {
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        if (variant === 'v1') {
          if (y < 3) blocks.push({ x, y, z, name: 'Rock_Stone_Brick' })
        } else if (variant === 'v2') {
          if (y < 2) blocks.push({ x, y, z, name: 'Rock_Stone_Brick' })
          else if (y === 2) blocks.push({ x, y, z, name: 'Wood_Oak_Planks' })
          else if ((x === 0 || x === 3) && (z === 0 || z === 3)) {
            blocks.push({ x, y, z, name: 'Furniture_Crude_Torch' })
          }
        } else if (variant === 'added') {
          if (y === 3 && (x === 0 || x === 3) && (z === 0 || z === 3)) {
            blocks.push({ x, y, z, name: 'Diff_Added' })
          }
        } else if (y === 2) {
          blocks.push({ x, y, z, name: 'Diff_Changed' })
        }
      }
    }
  }
  return (
    JSON.stringify(
      {
        version: 8,
        blockIdVersion: 11,
        anchorX: 0,
        anchorY: 0,
        anchorZ: 0,
        blocks
      },
      null,
      2
    ) + '\n'
  )
}

function findHostPython(): string {
  const candidates =
    process.platform === 'win32'
      ? [
          ['py', ['-3', '-c', 'import sys; print(sys.executable)']],
          ['python', ['-c', 'import sys; print(sys.executable)']]
        ]
      : [
          ['python3', ['-c', 'import sys; print(sys.executable)']],
          ['python', ['-c', 'import sys; print(sys.executable)']]
        ]
  for (const [cmd, args] of candidates as [string, string[]][]) {
    try {
      const out = execFileSync(cmd, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
      if (out && existsSync(out)) return out
    } catch {
      // Try next candidate
    }
  }
  throw new Error(
    'Automated scenarios require a local Python 3 interpreter to create an isolated stub venv.'
  )
}

function findHostGit(): string {
  const cmd = process.platform === 'win32' ? 'where' : 'which'
  try {
    const out = execFileSync(cmd, ['git'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && existsSync(l))
    if (out) return out
  } catch {
    // Fallback
  }
  return 'git'
}

function createSyntheticHytalePack(packPath: string): void {
  mkdirSync(path.dirname(packPath), { recursive: true })
  const defs: [string, [number, number, number], string, string][] = [
    ['Rock_Stone_Brick', [132, 134, 138], 'Solid', 'Blocks.Rocks'],
    ['Wood_Oak_Planks', [168, 135, 86], 'Solid', 'Blocks.Wood'],
    ['Furniture_Crude_Torch', [235, 196, 82], 'Solid', 'Furniture.Lighting'],
    ['Rock_Basalt_Brick', [74, 76, 84], 'Solid', 'Blocks.Rocks'],
    ['Wood_Softwood_Planks', [118, 86, 54], 'Solid', 'Blocks.Wood'],
    ['Glass_Clear', [200, 224, 240], 'Semitransparent', 'Blocks.Glass'],
    ['Diff_Added', [95, 200, 95], 'Semitransparent', 'Blocks.Debug'],
    ['Diff_Changed', [235, 180, 65], 'Semitransparent', 'Blocks.Debug']
  ]

  const blocks: Record<string, unknown> = {}
  const colors: Record<string, [number, number, number]> = {}
  const zipFiles: Record<string, Uint8Array> = {}

  for (const [id, [r, g, b], opacity, category] of defs) {
    const texPath = `BlockTextures/${id}.png`
    zipFiles[`Common/${texPath}`] = makeSolidPng(r, g, b)
    zipFiles[texPath] = makeSolidPng(r, g, b)
    colors[id] = [
      Math.round((r / 255) * 100) / 100,
      Math.round((g / 255) * 100) / 100,
      Math.round((b / 255) * 100) / 100
    ]
    blocks[id] = {
      id,
      baseId: id,
      stateName: null,
      drawType: 'Cube',
      opacity,
      material: 'Solid',
      requiresAlphaBlending: opacity === 'Semitransparent',
      variantRotation: 'None',
      flipType: 'Symmetric',
      hitboxType: 'Full',
      customModel: null,
      customModelScale: 1,
      customModelTexture: [],
      textures: [{ all: texPath }],
      tint: null,
      tintUp: null,
      biomeTint: null,
      light: id === 'Furniture_Crude_Torch' ? { radius: 8, red: 255, green: 210, blue: 120 } : null,
      support: null,
      connectedRuleSet: null,
      categories: [category],
      set: null,
      group: null,
      icon: null,
      states: []
    }
  }

  const catalog = {
    schemaVersion: 1,
    hytaleVersion: 'scenario-1.0',
    patchline: DEFAULT_HYTALE_PATCHLINE,
    blockIdVersion: 11,
    blocks,
    fluids: {},
    hitboxes: {}
  }

  const catalogJson = JSON.stringify(catalog)
  zipFiles['catalog.json'] = Buffer.from(catalogJson, 'utf8')
  zipFiles['block_colors.json'] = Buffer.from(JSON.stringify({ colors }), 'utf8')

  writeFileSync(packPath, zipSync(zipFiles, { level: 0 }))
  // Also write sidecar `.catalog.json.z` for fast main-process catalog reads.
  const sidecarPath = packPath.replace(/\.zip$/i, '.catalog.json.z')
  writeFileSync(sidecarPath, deflateSync(Buffer.from(catalogJson, 'utf8')))
}

function createSyntheticPythonEnv(venvDir: string): string {
  const hostPython = findHostPython()
  execFileSync(hostPython, ['-m', 'venv', '--without-pip', venvDir], { stdio: 'ignore' })

  const pythonPath =
    process.platform === 'win32'
      ? path.join(venvDir, 'Scripts', 'python.exe')
      : path.join(venvDir, 'bin', 'python')
  const sitePackages =
    process.platform === 'win32'
      ? path.join(venvDir, 'Lib', 'site-packages')
      : path.join(venvDir, 'lib', 'site-packages')
  mkdirSync(sitePackages, { recursive: true })

  const writePy = (rel: string, body: string): void => {
    const full = path.join(sitePackages, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, body.trimStart(), 'utf8')
  }

  for (const mod of ['numpy.py', 'scipy.py']) {
    writePy(mod, '# Scenario stub module\n')
  }
  writePy('PIL/__init__.py', '# Scenario stub PIL\n')
  writePy('playwright/__init__.py', '# Scenario stub playwright\n')
  writePy(
    'playwright/sync_api.py',
    `
import base64
_TINY_PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")

class _Page:
    def set_content(self, html): pass
    def screenshot(self): return _TINY_PNG

class _Browser:
    version = "136.0.0-scenario"
    def new_page(self): return _Page()
    def close(self): pass

class _Chromium:
    def launch(self, **kwargs): return _Browser()

class _PW:
    chromium = _Chromium()
    def start(self): return self
    def stop(self): pass

def sync_playwright():
    return _PW()
`
  )

  writePy('tools/__init__.py', '# Scenario stub tools\n')
  writePy('tools/new_build.py', '# Scenario stub new_build\n')
  writePy('tools/render/__init__.py', '# Scenario stub tools.render\n')
  writePy(
    'tools/render/render.py',
    `
def browser_options():
    return {}
`
  )
  writePy(
    'tools/hytale_pack.py',
    `
import os

def ensure_pack(**kwargs):
    return os.environ.get("HYB_PACK", "")
`
  )

  const addedOverlayJson = buildScenarioPrefabJson('added')
  const changedOverlayJson = buildScenarioPrefabJson('changed')

  writePy('hyb/__init__.py', '# Scenario stub hyb\n')
  writePy(
    'hyb/bridge.py',
    `
import json
import os
import pathlib
import sys

ADDED_OVERLAY = ${JSON.stringify(addedOverlayJson)}
CHANGED_OVERLAY = ${JSON.stringify(changedOverlayJson)}

def ping():
    return {"protocol": 1, "python": "3.14.7"}

def check_setup():
    return {"vendor": {"ok": True}}

def handle_call(method, params):
    if method == "ping":
        return ping()
    if method == "check_setup":
        return check_setup()
    if method == "lint":
        return {"counts": {"floating": 0, "dark": 0}, "where": {}}
    if method == "bill":
        target = str(params.get("path", ""))
        total = 52 if ("v2" in target or "full" in target or "tower" in target) else 48
        return {
            "total": total,
            "top": [["Rock_Stone_Brick", 32], ["Wood_Oak_Planks", 16], ["Furniture_Crude_Torch", 4]],
        }
    if method == "layer":
        return {
            "shape": [4, 4, 4],
            "y": int(params.get("y", 0)),
            "states": ["Empty", "Rock_Stone_Brick"],
            "cells": [[1, 1, 1, 1] for _ in range(4)],
        }
    if method == "parts":
        return {"parts": None, "at": None}
    if method == "diff":
        b_rel = str(params.get("b", "builds/tower/out/v2_roof.prefab.json")).replace("\\\\", "/")
        build_part = b_rel.split("/out/")[0] if "/out/" in b_rel else "builds/tower"
        diff_rel_dir = f"{build_part}/out/.diff"
        ws = pathlib.Path(os.environ.get("HYB_WORKSPACE", os.getcwd()))
        diff_abs = ws / diff_rel_dir
        diff_abs.mkdir(parents=True, exist_ok=True)
        added_rel = f"{diff_rel_dir}/added.prefab.json"
        changed_rel = f"{diff_rel_dir}/changed.prefab.json"
        (ws / added_rel).write_text(ADDED_OVERLAY, encoding="utf-8")
        (ws / changed_rel).write_text(CHANGED_OVERLAY, encoding="utf-8")
        return {
            "added": 4,
            "removed": 0,
            "changed": 16,
            "path": diff_rel_dir,
            "paths": {
                "added": added_rel,
                "removed": None,
                "changed": changed_rel,
            },
        }
    raise RuntimeError(f"Unsupported scenario bridge method: {method}")

def main():
    for raw in sys.stdin:
        raw = raw.strip()
        if not raw:
            continue
        req = json.loads(raw)
        rid = req.get("id", 0)
        method = req.get("method", "")
        params = req.get("params") or {}
        try:
            data = handle_call(method, params)
            sys.stdout.write(json.dumps({"id": rid, "type": "result", "data": data}) + "\\n")
        except Exception as exc:
            sys.stdout.write(json.dumps({"id": rid, "type": "error", "error": {"code": "scenario", "message": str(exc)}}) + "\\n")
        sys.stdout.flush()

if __name__ == "__main__":
    main()
`
  )

  return pythonPath
}

function createSyntheticBuildScript(buildName: string, fullPrefabJson: string): string {
  return `import json
import os
import pathlib
import sys

PREFAB_TEXT = ${JSON.stringify(fullPrefabJson)}

def emit(obj):
    sys.stdout.write("@hyb " + json.dumps(obj) + "\\n")
    sys.stdout.flush()

def main():
    part = sys.argv[1] if len(sys.argv) > 1 else "proto"
    build_dir = pathlib.Path(__file__).resolve().parent
    out_dir = build_dir / "out"
    out_dir.mkdir(parents=True, exist_ok=True)
    if part == "check":
        emit({"event": "stage", "name": "lint"})
        emit({"event": "lint", "counts": {"floating": 0, "dark": 0}})
        emit({"event": "done", "seconds": 0.1})
        return
    if part == "full":
        emit({"event": "stage", "name": "build"})
        out_file = out_dir / "full.prefab.json"
        out_file.write_text(PREFAB_TEXT, encoding="utf-8")
        emit({"event": "wrote", "path": "builds/${buildName}/out/full.prefab.json", "shape": [4, 4, 4], "paste": [0, 64, 0]})
        emit({"event": "bill", "total": 52})
        staging = os.environ.get("HYB_PREFABS") or os.environ.get("HYB_SCHEMATICS")
        if staging:
            stage_dir = pathlib.Path(staging)
            stage_dir.mkdir(parents=True, exist_ok=True)
            copied = stage_dir / "${buildName}.prefab.json"
            copied.write_text(PREFAB_TEXT, encoding="utf-8")
            emit({"event": "copied", "path": str(copied)})
        emit({"event": "done", "seconds": 0.2})
        return
    emit({"event": "stage", "name": "proto"})
    out_file = out_dir / "v2_roof.prefab.json"
    out_file.write_text(PREFAB_TEXT, encoding="utf-8")
    emit({"event": "wrote", "path": "builds/${buildName}/out/v2_roof.prefab.json", "shape": [4, 4, 4], "paste": [0, 64, 0]})
    emit({"event": "done", "seconds": 0.1})

if __name__ == "__main__":
    main()
`
}

export function createScenarioFixtureEnv(_repoRoot: string, rootDir: string): ScenarioFixtureEnv {
  rmSync(rootDir, { recursive: true, force: true, maxRetries: 5 })
  const workspaceDir = path.join(rootDir, 'workspace')
  const resourcesDir = path.join(rootDir, 'resources')
  const exportDir = path.join(rootDir, 'exports')
  const cacheDir = path.join(rootDir, 'cache')
  const packPath = path.join(cacheDir, 'packs', `vanilla-${DEFAULT_HYTALE_PATCHLINE}.zip`)
  const venvDir = path.join(rootDir, 'python-env')

  mkdirSync(workspaceDir, { recursive: true })
  mkdirSync(resourcesDir, { recursive: true })
  mkdirSync(exportDir, { recursive: true })
  mkdirSync(cacheDir, { recursive: true })

  const writeRes = (rel: string, content: string): void => {
    const full = path.join(resourcesDir, rel)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, content, 'utf8')
  }
  writeRes('CLAUDE.md', 'Scenario Hytale fixture workflow instructions.\n')
  writeRes('.claude/skills/hy-build/SKILL.md', 'Scenario Hytale build checklist.\n')
  writeRes(
    '.claude/agents/render-critic.md',
    '---\nname: scenario-critic\n---\nverdict: ready to show\n'
  )
  writeRes(
    'lib/hyb/data/block_colors.json',
    JSON.stringify({
      colors: {
        Rock_Stone_Brick: [0.52, 0.53, 0.54],
        Wood_Oak_Planks: [0.66, 0.53, 0.34],
        Furniture_Crude_Torch: [0.92, 0.77, 0.32],
        Rock_Basalt_Brick: [0.29, 0.3, 0.33],
        Wood_Softwood_Planks: [0.46, 0.34, 0.21],
        Glass_Clear: [0.78, 0.88, 0.94]
      }
    })
  )

  createSyntheticHytalePack(packPath)
  const pythonPath = createSyntheticPythonEnv(venvDir)
  const gitPath = findHostGit()

  const v1Text = buildScenarioPrefabJson('v1')
  const v2Text = buildScenarioPrefabJson('v2')
  const previewPng = makeSolidPng(92, 128, 178, 255, 16)

  const seedBuild = (name: string, displayName: string, includeV2: boolean): void => {
    const bDir = path.join(workspaceDir, 'builds', name)
    const outDir = path.join(bDir, 'out')
    mkdirSync(outDir, { recursive: true })
    writeFileSync(
      path.join(bDir, 'project.json'),
      JSON.stringify({ name: displayName }) + '\n',
      'utf8'
    )
    writeFileSync(
      path.join(bDir, 'hytale.json'),
      JSON.stringify({ patchline: DEFAULT_HYTALE_PATCHLINE }) + '\n',
      'utf8'
    )
    writeFileSync(
      path.join(bDir, 'DESIGN.md'),
      `# ${displayName}\n\n## Status\n- Current version: ${includeV2 ? 'v2_roof' : 'v1_base'}\n- Readiness: scenario baseline\n\n## Process log\n`,
      'utf8'
    )
    writeFileSync(path.join(bDir, 'build.py'), createSyntheticBuildScript(name, v2Text), 'utf8')

    const v1File = path.join(outDir, 'v1_base.prefab.json')
    writeFileSync(v1File, v1Text, 'utf8')
    const olderAt = new Date(Date.now() - 60_000)
    utimesSync(v1File, olderAt, olderAt)
    writeFileSync(
      path.join(outDir, 'v1_base.hytale.json'),
      JSON.stringify({ patchline: DEFAULT_HYTALE_PATCHLINE, origin: [0, 64, 0] }) + '\n',
      'utf8'
    )
    mkdirSync(path.join(outDir, 'v1_base_3d'), { recursive: true })
    writeFileSync(path.join(outDir, 'v1_base_3d', 'sheet.png'), previewPng)
    writeFileSync(path.join(outDir, 'v1_base_3d', 'preview.png'), previewPng)

    if (includeV2) {
      const v2File = path.join(outDir, 'v2_roof.prefab.json')
      writeFileSync(v2File, v2Text, 'utf8')
      const newerAt = new Date(Date.now() - 10_000)
      utimesSync(v2File, newerAt, newerAt)
      writeFileSync(
        path.join(outDir, 'v2_roof.hytale.json'),
        JSON.stringify({ patchline: DEFAULT_HYTALE_PATCHLINE, origin: [0, 64, 0] }) + '\n',
        'utf8'
      )
      mkdirSync(path.join(outDir, 'v2_roof_3d'), { recursive: true })
      writeFileSync(path.join(outDir, 'v2_roof_3d', 'sheet.png'), previewPng)
      writeFileSync(path.join(outDir, 'v2_roof_3d', 'preview.png'), previewPng)
    }
  }

  seedBuild('tower', 'Watch Tower', true)
  seedBuild('harbor_keep', 'Harbor Keep', false)

  const runGit = (args: string[]): void => {
    execFileSync(gitPath, args, { cwd: workspaceDir, stdio: 'ignore' })
  }
  runGit(['init'])
  runGit(['config', 'user.name', 'Scenario Runner'])
  runGit(['config', 'user.email', 'scenarios@hytale-builder-studio.local'])
  writeFileSync(path.join(workspaceDir, '.gitignore'), 'builds/*/out/\nassets/\n', 'utf8')
  runGit(['add', '-A'])
  runGit(['commit', '-m', 'chore: seed scenario workspace'])

  return {
    root: rootDir,
    workspaceDir,
    resourcesDir,
    exportDir,
    cacheDir,
    packPath,
    pythonPath,
    gitPath
  }
}

export function writeProfileSettings(
  profileDir: string,
  env: ScenarioFixtureEnv,
  overrides: Record<string, unknown> = {}
): void {
  mkdirSync(profileDir, { recursive: true })
  const base = {
    workspace: env.workspaceDir,
    resources: env.resourcesDir,
    cache: env.cacheDir,
    python: env.pythonPath,
    git: env.gitPath,
    pack: env.packPath,
    exportMode: 'folder',
    prefabs: env.exportDir,
    patchline: DEFAULT_HYTALE_PATCHLINE,
    provider: 'claude',
    setup: { step: 'verify', completed: true },
    ...overrides
  }
  writeFileSync(
    path.join(profileDir, 'settings.json'),
    JSON.stringify(base, null, 2) + '\n',
    'utf8'
  )
}
