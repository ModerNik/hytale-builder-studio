// The one contract between main, preload and renderer. Main checks every input with these zod schemas.
import { z } from 'zod'
import {
  defineIpcContract,
  type IpcContract,
  type IpcContractRequest,
  type IpcContractResponse,
  type IpcPathPolicy
} from './ipc-contract'
import { EXPORT_FORMATS, HYTALE_EXPORT_MODES, HYTALE_PATCHLINES } from './hytale'
import { projectNameIssue } from './project-name'
import {
  CAPABILITIES,
  DEFAULT_LINT_RULES,
  DEFAULT_LINTER_SETTINGS,
  EFFORTS,
  LINT_RULES,
  MAX_JOB_LOG,
  MAX_JOBS,
  MCP_PORT,
  MODES,
  PROVIDERS,
  SETUP_STEPS,
  UI_SCALES,
  type AgentCapabilities,
  type AgentMode,
  type Provider
} from './constants'

/** Wraps a plain `issue(value)` rule (from ./project-name) as a zod check. */
const rule =
  (issue: (s: string) => string) =>
  (s: string, ctx: z.RefinementCtx): void => {
    const message = issue(s)
    if (message) ctx.addIssue({ code: 'custom', message })
  }
/** User-facing project display name, trimmed. */
export const ProjectNameSchema = z.string().trim().superRefine(rule(projectNameIssue))
export const ProjectMetaSchema = z.object({ name: ProjectNameSchema })
// plain constants live in ./constants so the renderer can use them without loading zod
export {
  CAPABILITIES,
  DEFAULT_LINT_RULES,
  DEFAULT_LINTER_SETTINGS,
  EFFORTS,
  LINT_RULES,
  MAX_JOB_LOG,
  MAX_JOBS,
  MCP_PORT,
  MODES,
  PROVIDERS,
  SETUP_STEPS,
  UI_SCALES,
  type AgentCapabilities,
  type AgentMode,
  type Provider
}

export const ProviderSchema = z.enum(PROVIDERS)
export const SessionRefSchema = z.object({ provider: ProviderSchema, id: z.uuid() })
export type SessionRef = z.infer<typeof SessionRefSchema>
export const HistoryPageRequestSchema = z.object({
  ref: SessionRefSchema,
  cursor: z.string().min(1).max(512).nullable().optional(),
  limit: z.number().int().min(1).max(500).optional()
})
export interface HistoryPage {
  messages: AgentMsg[]
  /** Opaque cursor to request the previous (older) page, or null when at the beginning. */
  cursor: string | null
  hasMore: boolean
}
export interface ToolOutputRef {
  /** Opaque handle registered in main's ToolOutputStore. */
  id: string
  /** Full UTF-8 byte length of the stored output. */
  bytes: number
  /** Full UTF-16 character length of the stored output. */
  chars: number
  /** Total line count of the stored output. */
  lines: number
  /** True when the wire message's `text` was omitted/truncated and full output is fetched on demand. */
  truncated: true
}
export const ToolOutputReadRequestSchema = z.object({
  id: z.string().min(1).max(256),
  offset: z.number().int().min(0).optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(512 * 1024)
    .optional()
})
export interface ToolOutputChunk {
  text: string
  offset: number
  totalChars: number
  totalBytes: number
  totalLines: number
  hasMore: boolean
}
export const ToolOutputExportRequestSchema = z
  .object({
    id: z.string().min(1).max(256).optional(),
    text: z
      .string()
      .max(1024 * 1024)
      .optional(),
    defaultName: z.string().min(1).max(160).optional()
  })
  .refine((v) => v.id !== undefined || v.text !== undefined, {
    message: 'Provide either a tool output id or inline text.'
  })
export type ToolOutputExportRequest = z.infer<typeof ToolOutputExportRequestSchema>
export type ProviderInstall = 'claude' | 'codex' | 'antigravity' | 'gitBash'
export interface ProviderDiagnostic {
  install?: ProviderInstall
  signIn?: boolean
  provider: Provider
  ok: boolean
  detail: string
}

export const SetupProgressSchema = z.object({
  step: z.enum(SETUP_STEPS).default('welcome'),
  completed: z.boolean().default(false)
})
export type SetupProgress = z.infer<typeof SetupProgressSchema>
export type Requirement =
  'workspace' | 'engine' | 'pack' | 'browser' | 'export' | 'ai' | 'git' | 'identity'
export type Feature =
  | 'browse'
  | 'engine'
  | 'viewer'
  | 'render'
  | 'proto'
  | 'export'
  | 'ai'
  | 'variants'
  | 'newBuild'
  | 'commit'
export type Repair = 'workspace' | 'runtime' | 'hytale' | 'ai'
export interface RequirementDiagnostic {
  ok: boolean
  detail: string
  repair: Repair
}
export interface FeatureAvailability {
  ok: boolean
  missing: Requirement[]
}
export interface Availability {
  checkedAt: number
  requirements: Record<Requirement, RequirementDiagnostic>
  features: Record<Feature, FeatureAvailability>
}

export type LintRule = (typeof LINT_RULES)[number]
export type LintRuleToggles = Record<LintRule, boolean>

const LinterSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  rules: z
    .object({
      invalid: z.boolean().default(true),
      filler_broken: z.boolean().default(true),
      filler_overlap: z.boolean().default(true),
      support: z.boolean().default(true),
      dark: z.boolean().default(true),
      gap: z.boolean().default(true),
      clip: z.boolean().default(true)
    })
    .default(DEFAULT_LINT_RULES)
})
export type LinterSettings = z.infer<typeof LinterSettingsSchema>

export const HytalePatchlineSchema = z.enum(HYTALE_PATCHLINES)
export type HytalePatchline = z.infer<typeof HytalePatchlineSchema>

export const HytaleExportModeSchema = z.enum(HYTALE_EXPORT_MODES)
export type HytaleExportMode = z.infer<typeof HytaleExportModeSchema>

export const SAFE_PACK_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/

export function isValidAssetPackName(name: string): boolean {
  const trimmed = name.trim()
  return SAFE_PACK_NAME_RE.test(trimmed) && !trimmed.includes('..')
}

export const HytaleExportDestinationSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('world'), worldPath: z.string().min(1) }),
  z.object({
    mode: z.literal('asset-pack'),
    modsDir: z.string().min(1),
    packName: z.string().min(1)
  }),
  z.object({ mode: z.literal('folder'), dir: z.string().min(1) })
])
export type HytaleExportDestination = z.infer<typeof HytaleExportDestinationSchema>

export interface HytaleInstallation {
  patchline: HytalePatchline
  assetsZip: string
  version: string | null
}

export interface HytaleWorldTarget {
  name: string
  path: string
  patchline: HytalePatchline | 'custom'
}

export interface HytaleModPackTarget {
  name: string
  path: string
  hasManifest: boolean
  modsDir: string
}

export const SettingsSchema = z.object({
  version: z.literal(2).default(2),
  workspace: z.string(), // user builds, references and review records
  setup: SetupProgressSchema.default({ step: 'welcome', completed: false }),
  saves: z.string().default(''), // optional Hytale Saves folder override
  resources: z.string().default(''), // installed workflow, catalogs and renderer resources
  runtime: z.string().default(''), // activated runtime directory
  runtimeHome: z.string().default(''), // managed version directories; empty = userData/runtime
  previousRuntime: z.string().default(''), // retained working runtime for rollback
  browser: z.string().default(''), // managed Playwright browser directory
  git: z.string().default(''), // managed Git executable; installed Git takes precedence
  cache: z.string().default(''), // packs, temporary renders and staging
  assets: z.string().default(''), // empty = <workspace>/assets
  importSource: z.string().default(''), // legacy repo suggestion; never activated automatically
  python: z.string(), // empty = <runtime>/python.exe; explicit development interpreter supported
  hytaleHome: z.string().default(''), // Hytale installation root; empty = auto-detected
  patchline: HytalePatchlineSchema.default('release'),
  assetsZip: z.string().default(''), // optional direct override for Assets.zip
  extraPacks: z.array(z.string()).default([]), // optional layered mod Asset Pack zips/folders
  pack: z.string().default(''), // optional override for cached slim render pack zip
  exportMode: HytaleExportModeSchema.default('folder'), // default Ship export destination mode
  exportWorld: z.string().default(''), // selected World Save path when exportMode === 'world'
  exportAssetPack: z
    .string()
    .default('')
    .refine(
      (v) => v.trim() === '' || isValidAssetPackName(v),
      'Asset pack name must be 1-64 letters, digits, spaces, underscores, dots or hyphens without ".."'
    ), // selected Asset Pack name when exportMode === 'asset-pack'
  exportModsDir: z.string().default(''), // optional Mods/ folder override when exportMode === 'asset-pack'
  prefabs: z.string().default(''), // custom export folder when exportMode === 'folder' (HYB_PREFABS)
  claude: z.string(), // claude.exe; empty = detected (main/detect.ts)
  provider: ProviderSchema.default('claude'),
  codex: z.string().default(''), // codex.exe; empty = detected (main/detect.ts)
  gitBash: z.string().default(''), // Claude's separate Windows prerequisite, never MinGit
  ollamaEndpoint: z.string().default('http://127.0.0.1:11434'),
  ollamaModel: z.string().trim().default(''), // already installed; never downloaded by the app
  // the embedded agent's "Always" rules per build: `Tool` or `Tool(prefix)` (main/permissions.ts)
  agentAllow: z.record(z.string(), z.array(z.string())).default({}),
  variantCap: z.number().int().min(2).max(6).default(3), // parallel variant sessions at once
  appearance: z
    .object({
      theme: z.enum(['dark', 'light', 'system']).default('dark'), // system follows the OS
      scale: z.number().min(UI_SCALES[0]).max(UI_SCALES.at(-1)!).default(1) // whole-UI zoom, Ctrl - / + / 0
    })
    .default({ theme: 'dark', scale: 1 }),
  linter: LinterSettingsSchema.default(DEFAULT_LINTER_SETTINGS),
  shortcuts: z.record(z.string().min(1).max(128), z.string().min(1).max(64).nullable()).default({})
})
export type Settings = z.infer<typeof SettingsSchema>

export const NewBuildNameSchema = ProjectNameSchema
export const ImportRequestSchema = z.object({
  source: z.string().min(1),
  destination: z.string().min(1),
  assets: z.boolean()
})
export type ImportRequest = z.infer<typeof ImportRequestSchema>
export interface ImportPreview extends ImportRequest {
  id: string
  builds: number // folders the Gallery will list: a build.py or DESIGN.md, _group/ one level down, no _archive
  files: number
  bytes: number
  required: number
  available: number
  warnings: string[]
}
export interface ImportState {
  busy: boolean
  stage: string
  copied: number
  total: number
  error?: string
}

export type RuntimeAction = 'engine' | 'browser' | 'git' | 'rollback'
export interface RuntimeDelivery {
  mode: 'bundled' | 'download'
}
export interface RuntimeState {
  busy: boolean
  action?: RuntimeAction
  stage: string
  received?: number
  total?: number
  error?: string
}
export interface RuntimeDiagnostics {
  engine: { ok: boolean; detail: string }
  browser: { ok: boolean; detail: string }
  git: { ok: boolean; detail: string }
  identity: { ok: boolean; detail: string }
  previousRuntime: string
}

const BlockCoordinatesSchema = z.tuple([z.int32(), z.int32(), z.int32()])
export type BlockCoordinates = z.infer<typeof BlockCoordinatesSchema>
export const SchematicChooseSchema = z.object({
  build: z.string().optional(),
  patchline: HytalePatchlineSchema.optional()
})
export const SchematicInspectSchema = z.object({ id: z.uuid(), position: BlockCoordinatesSchema })
export const SchematicCommitSchema = SchematicInspectSchema.partial({ position: true }).extend({
  name: NewBuildNameSchema.optional(),
  revision: z.string().optional(),
  replace: z.array(z.string()).optional(),
  acceptWarnings: z.boolean().optional()
})
export const SchematicInfoSchema = z.object({
  size: z.tuple([z.int32().positive(), z.int32().positive(), z.int32().positive()]),
  blocks: z.int().positive(),
  origins: z.int().nonnegative().optional(),
  normalized: z.enum(['blocks.prefab.json', 'blocks.lpf']).default('blocks.prefab.json'),
  warnings: z.array(z.string()),
  sourceDataVersion: z.int().positive().optional()
})
export type SchematicSession = z.infer<typeof SchematicInfoSchema> & {
  id: string
  name: string
  sourceUrl: string
  patchline?: HytalePatchline
}
export const SchematicInspectionSchema = z.object({
  revision: z.string(),
  overlaps: z.array(z.object({ owner: z.string(), label: z.string(), count: z.int().positive() })),
  blocks: z.int().positive()
})
export type SchematicInspection = z.infer<typeof SchematicInspectionSchema> & { baseUrl: string }
export type SchematicCommit = z.infer<typeof SchematicCommitSchema>

export const JobSpecSchema = z
  .discriminatedUnion('part', [
    z.object({
      part: z.enum(['proto', 'check', 'full']),
      build: z.string().min(1),
      name: z
        .string()
        .regex(/^[\w.-]*$/)
        .optional(),
      x0: z.number().int().optional(),
      z0: z.number().int().optional(),
      sx: z.number().int().positive().optional(),
      sz: z.number().int().positive().optional(),
      seed: z.number().int().optional(),
      views: z
        .string()
        .regex(/^[\w,]*$/)
        .optional(),
      look: z.enum(['game', 'sun', 'flat']).optional(),
      format: z.enum(EXPORT_FORMATS).optional(), // full: export schematic format override
      ship: z.boolean().optional(), // full: finalize into a staging folder, not the game's (ship:finalize copies it)
      noRender: z.boolean().optional() // generate a draft or full export without a preview
    }),
    z.object({
      part: z.literal('dump'),
      build: z.string().min(1),
      path: z.string().min(1), // repo-relative .prefab.json or .lpf
      axis: z.enum(['x', 'y', 'z']),
      index: z.number().int()
    })
  ])
  .refine(
    (s) => !('noRender' in s && s.noRender) || s.part !== 'check',
    'Only draft and full builds support no preview'
  )
export type JobSpec = z.infer<typeof JobSpecSchema>

const Xyz = z.tuple([z.number().int(), z.number().int(), z.number().int()])
export const RepoPath = z
  .string()
  .regex(/^builds\/[\w./-]+$/)
  .refine((p) => !p.split('/').includes('..'))

/** builds/<name>/review/round_N.json: one review round as the user left it (engine docs/pipeline.md §6).
 *  Pins on blocks name a cell in the file's own coordinates (the bridge's numpy indices, `build.py dump`);
 *  pins on sheets only a pixel of that PNG. */
export const ReviewRoundSchema = z.object({
  round: z.number().int().positive(),
  build: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  question: z.string(),
  files: z
    .array(
      z.object({
        name: z.string().min(1), // the file's stem, as Claude named it
        path: RepoPath, // builds/<name>/out/<stem>.prefab.json or .lpf
        paste: Xyz.nullable(), // world position of the file's min corner, null if unknown
        sheet: RepoPath.nullable()
      })
    )
    .min(1),
  pick: z.string().nullable(), // a files[].name, or null: none of them
  approved: z.array(z.string()), // parts approved this round
  notes: z.string(),
  pins: z.array(
    z.union([
      z.object({
        n: z.number().int().positive(),
        file: z.string(),
        block: Xyz,
        state: z.string(), // Empty when the pin is on an empty cell
        view: z.string(), // the camera preset it was dropped in (iso_se, top, orbit…)
        text: z.string()
      }),
      z.object({
        n: z.number().int().positive(),
        file: z.string(),
        sheet: RepoPath,
        px: z.tuple([z.number().int(), z.number().int()]), // pixel of the sheet PNG, from its top left
        text: z.string()
      })
    ])
  )
})
export type ReviewRound = z.infer<typeof ReviewRoundSchema>
export type ReviewPin = ReviewRound['pins'][number]

/** A review the agent asked for (MCP request_review) or the user opened: what the Review screen shows. */
export interface ReviewRequest {
  id: string | null // the MCP request waiting for the answer, null when the user opened it
  build: string
  question: string
  variants: string[] // repo-relative .prefab.json / .lpf paths
  parts: string[] // part names offered as "approve" chips
}

export {
  defineIpcContract,
  type IpcContract,
  type IpcContractRequest,
  type IpcContractResponse,
  type IpcPathPolicy
}

export const ReviewSaveRequestSchema = z.object({
  round: ReviewRoundSchema,
  requestId: z.string().min(1).nullable()
})

export const SavedRoundSchema = z.object({
  round: ReviewRoundSchema,
  path: RepoPath
})

/** Pilot contract-driven IPC operation: derives request/response types, Zod validation, and auth/path checks. */
export const ReviewSaveContract = defineIpcContract<
  'review:save',
  typeof ReviewSaveRequestSchema,
  typeof SavedRoundSchema,
  Feature
>({
  channel: 'review:save',
  request: ReviewSaveRequestSchema,
  response: SavedRoundSchema,
  auth: {
    sender: 'main-window',
    feature: 'browse',
    requireWorkspace: true,
    allowDuringWorkspaceBusy: false,
    blockDuringRuntimeBusy: false,
    paths: {
      build: ({ round }) => round.build,
      repoPaths: ({ round }) => [
        ...round.files.flatMap((f) => [f.path, f.sheet]),
        ...round.pins.map((p) => ('sheet' in p ? p.sheet : null))
      ]
    }
  }
})

export const IPC_CONTRACTS = {
  'review:save': ReviewSaveContract
} as const

export type IpcContracts = typeof IPC_CONTRACTS
export type ContractChannel = keyof IpcContracts
export type ContractRequest<C extends ContractChannel> = IpcContractRequest<IpcContracts[C]>
export type ContractResponse<C extends ContractChannel> = IpcContractResponse<IpcContracts[C]>

export type ReviewSaveRequest = ContractRequest<'review:save'>
export type SavedRound = ContractResponse<'review:save'>

/** What the renderer reports to main for the MCP status() tool. */
export const AppStateSchema = z.object({
  build: z.string().nullable(),
  version: z.string().nullable(),
  tab: z.string(),
  pick: z.object({ cell: Xyz, state: z.string().optional() }).nullable(),
  parts: z.array(z.string()), // the Parts tab selection, op names
  review: z.object({ build: z.string(), question: z.string() }).nullable()
})
export type AppState = z.infer<typeof AppStateSchema>

/** One `@hyb {json}` line from a build job (docs/tools/hyb.md, "Contract for other processes"). */
export type McbEvent =
  | { v: number; event: 'stage'; name: string }
  | { v: number; event: 'lint'; counts: Record<string, number> }
  | { v: number; event: 'blocks'; total: number; hidden_removed?: number }
  | {
      v: number
      event: 'wrote'
      path: string
      shape: [number, number, number]
      paste: [number, number, number]
    }
  | { v: number; event: 'sheet'; path: string }
  | { v: number; event: 'bill'; total: number; top: [string, number][] }
  | { v: number; event: 'copied'; path: string }
  | { v: number; event: 'done'; seconds: number }

export type JobState = 'running' | 'done' | 'failed' | 'canceled'

export interface Job {
  patchline?: HytalePatchline
  id: number
  spec: JobSpec
  state: JobState
  started: number
  ended?: number
  code?: number | null
  stage?: string
  staging?: string // ship jobs: the HYB_PREFABS folder `full` finalized into
  events: McbEvent[]
  log: string[] // human lines, stdout and stderr
}

export type JobUpdate =
  | { id: number; kind: 'start'; job: Job }
  | { id: number; kind: 'log'; lines: string[] }
  | { id: number; kind: 'event'; event: McbEvent }
  | { id: number; kind: 'end'; state: JobState; code: number | null }

export interface Round {
  n: number
  title: string
}

export interface BuildSummary {
  name: string // relative to builds/, posix (e.g. castle, _examples/showcase)
  displayName: string // user-facing project name from project.json, or `name` when absent
  patchline?: HytalePatchline
  status: string[] // bullet lines of the DESIGN.md "## Status" block
  rounds: Round[]
  preview?: string // repo-relative posix path of the final/latest build's full isometric render PNG
  previewMtime?: number // mtime of `preview` for cache busting
  sheet?: string // repo-relative posix path of the newest out/**/sheet.png
  // out/*.prefab.json and out/*.lpf, newest first; sheet: its <stem>_3d (or _ctx) sheet.png; parts: a <stem>.parts.npz beside it
  versions: {
    path: string
    mtime: number
    size: number
    sheet?: string
    parts?: boolean
    patchline?: HytalePatchline
    /** Where the file's (0, 0, 0) sits in build coordinates, from <stem>.hytale.json; [0, 0, 0] when absent. */
    origin?: [number, number, number]
  }[]
  shipped: string[] // stems of exported versions, from the DESIGN.md "### Shipped <stem>" headings
  mtime: number
}

export type BuildChangeArea = 'summary' | 'design' | 'review' | 'refs' | 'out' | 'site'
export type BuildChangeEventKind = 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir' | 'ipc'
export type BuildsFullRefreshReason =
  'workspace-switch' | 'workspace-operation' | 'ambiguous' | 'watcher-recovery'

export interface BuildChange {
  /** Build id relative to builds/ (e.g. `castle`, `_examples/showcase`). */
  build: string
  /**
   * Updated summary on disk, `null` when the build was removed/archived/invalidated,
   * or `undefined` when summary fields were unaffected (e.g. only `refs/` or `review/` changed).
   */
  summary?: BuildSummary | null
  /** Affected areas within the build, used for targeted query invalidation. */
  areas: BuildChangeArea[]
  /** Coalesced filesystem or IPC event kinds observed for this build. */
  events: BuildChangeEventKind[]
}

export type BuildsChangedEvent =
  { kind: 'full'; reason: BuildsFullRefreshReason } | { kind: 'delta'; changes: BuildChange[] }

interface SetupItem {
  path: string | null
  ok: boolean
}

export type LintWhere = [string, number, [number, number, number]][]
interface LintResult {
  counts: Record<string, number>
  where: Record<string, LintWhere>
}
interface BillResult {
  total: number
  top: [string, number][]
}

export interface BridgeMethods {
  ping: {
    params: Record<string, never>
    result: { protocol: number; hyb_version: string; python: string }
  }
  check_setup: { params: Record<string, never>; result: Record<string, SetupItem> }
  info: {
    params: { path: string }
    result: {
      path: string
      format: 'prefab.json' | 'lpf'
      shape: [number, number, number]
      blocks: number
      cells: number
      fluids: number
      palette: number
    }
  }
  lint: {
    params: { path: string; anchor?: string; dark?: boolean; n?: number }
    result: LintResult
  }
  bill: { params: { path: string; top?: number }; result: BillResult }
  dump: {
    params: { path: string; axis: string; index: number; box?: number[] }
    result: { text: string }
  }
  layer: {
    params: { path: string; y: number }
    result: {
      shape: [number, number, number]
      y: number
      states: string[]
      cells: number[][] // cells[x][z]
      rotations?: number[][]
    }
  }
  render: {
    params: {
      path: string
      out?: string
      views?: string
      size?: number | string
      look?: string
      sun?: string | [number, number]
      shadow?: number | string
      ao?: number | string
      aoradius?: number | string
      ssaa?: number
      bg?: string
      fog?: number | string
      glass?: string
    }
    result: { path: string }
  }
  compare: {
    params: { rows: [string, string[]][]; out: string; height?: number }
    result: { path: string }
  }
  diff: {
    params: { a: string; b: string; out?: string; tint?: boolean }
    result: {
      added: number
      removed: number
      changed: number
      path: string // tint: the folder of the three files
      paths?: Record<'added' | 'removed' | 'changed', string | null> // tint only; null when that kind is empty
      shape?: [number, number, number] // tint only
    }
  }
  edits_apply: {
    params: {
      path: string
      edits: string | EditsFile
      out?: string
      origin?: BlockCoordinates
    }
    result: { path: string; applied: number }
  }
  parts: {
    params: { path: string; cell?: number[] }
    result: { parts: PartInfo[] | null; at: string | null } // parts null: no .parts.npz, or stale; at: the op of cell
  }
  part_file: {
    params: { path: string; names: string[]; output?: 'both' | 'isolated'; crop?: boolean }
    result: { isolated: string; highlight?: string; blocks: number }
  }
  part_colors: {
    params: { path: string; names?: string[]; crop?: boolean } // cropped files retain their original region position
    result: { path: string; colors: Record<string, string> } // under out/.parts/<stem>/; op name -> block
  }
  site_regions: {
    params: { world: string }
    result: { regions: [number, number][]; blocks: [number, number, number, number] | null }
  }
  site_map: {
    params: { world: string; box: number[]; out?: string }
    result: {
      path: string // PNG, 1 px per block, x right, z down
      heights: string // int16 LE top-block y, rows of z, -32768 where no chunk
      origin: [number, number] // world x, z of pixel 0, 0
      size: [number, number]
      y: [number, number] | null
      missing: number
    }
  }
  site_terrain: {
    params: { world: string; box: number[]; build: string; margin?: number; overwrite?: boolean }
    result: {
      exists: boolean // true: nothing written, ask before overwrite
      path: string
      shape?: [number, number]
      missing?: number
      inside?: [number, number, number] | null // min, max, median top-block y
      rim?: [number, number, number] | null
    }
  }
  palette_blocks: { params: Record<string, never>; result: { blocks: string[] } }
  palette_ramp: {
    params: { blocks: string[]; light_first?: boolean }
    result: { blocks: string[]; check: PaletteCheck }
  }
  palette_nearest: {
    params: { target: string | number[]; k?: number }
    result: { blocks: string[] }
  }
  palette_blend: {
    params: { a: string; b: string; n?: number }
    result: { blocks: string[]; check: PaletteCheck }
  }
  styles: {
    params: Record<string, never>
    // hyb.styles sheets: blocks are strings, mixes are [block, weight][]; swatch is a repo path or null
    result: Record<
      string,
      Record<string, string | [string, number][] | string[] | null> & { swatch: string | null }
    >
  }
  catalog: { params: Record<string, never>; result: { doc: string; sheets: string[] } }
}
/** One op of a Canvas build: its name, kept blocks, inclusive cell box, and where build code opened it. */
export interface PartInfo {
  name: string // "-": cells written outside any op
  blocks: number
  box: [[number, number, number], [number, number, number]]
  sources: [string, number, string][] // [workspace-relative file, line, function]
}
/** hyb.palette.check: lightness per block, value range, hue swing in degrees, texture busyness, problems. */
export type PaletteCheck = {
  L: number[]
  range: number
  hue_swing: number
  busy: number[]
  problems: string[]
}
export type BridgeMethod = keyof BridgeMethods
export const BridgeProgressSchema = z.object({
  stage: z.enum([
    'waiting',
    'reading',
    'selecting',
    'colors',
    'encoding',
    'saving',
    'loading',
    'meshing'
  ]),
  fraction: z.number().min(0).max(1).nullable()
})
export type BridgeProgress = z.infer<typeof BridgeProgressSchema>

/** builds/<b>/data/edits.json: blocks set by hand in the Editor, in build coordinates (Section 2.3).
 *  The engine sets them last on every draft and export. `states[0]` is always `{ name: 'Empty' }`;
 *  `cells` holds x, y, z, sidx (0-based index into `states`). */
export const EditFluidSchema = z.object({
  name: z.string().min(1),
  level: z.number().int().min(0).max(8)
})
export const EditStateSchema = z.object({
  name: z.string().min(1),
  rot: z.number().int().min(0).max(63).optional(),
  filler: z.number().int().min(0).max(0xffff).optional(),
  support: z.number().int().min(0).max(15).optional(),
  fluid: EditFluidSchema.nullable().optional()
})
export const EditsFileSchema = z.object({
  version: z.literal(1),
  states: z
    .array(EditStateSchema)
    .min(1)
    .refine((s) => s[0].name === 'Empty', 'states[0] must be Empty'),
  cells: z.array(z.number().int()).refine((c) => c.length % 4 === 0, 'cells come in fours')
})
export type EditsFile = z.infer<typeof EditsFileSchema>

const BridgeCallMeta = {
  requestId: z.string().uuid().optional(),
  patchline: HytalePatchlineSchema.optional()
}
const EmptyBridgeParams = z.object({}).strict().default({})
const Box2DSchema = z.tuple([
  z.number().int(),
  z.number().int(),
  z.number().int(),
  z.number().int()
])
const Box3DSchema = z.tuple([
  z.number().int(),
  z.number().int(),
  z.number().int(),
  z.number().int(),
  z.number().int(),
  z.number().int()
])

export const BridgeCallSchema = z.discriminatedUnion('method', [
  z.object({ ...BridgeCallMeta, method: z.literal('ping'), params: EmptyBridgeParams }),
  z.object({ ...BridgeCallMeta, method: z.literal('check_setup'), params: EmptyBridgeParams }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('info'),
    params: z.object({ path: z.string().min(1) }).strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('lint'),
    params: z
      .object({
        path: z.string().min(1),
        anchor: z.string().min(1).optional(),
        dark: z.boolean().optional(),
        n: z.number().int().positive().optional()
      })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('bill'),
    params: z
      .object({ path: z.string().min(1), top: z.number().int().positive().optional() })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('dump'),
    params: z
      .object({
        path: z.string().min(1),
        axis: z.enum(['x', 'y', 'z']),
        index: z.number().int(),
        box: Box3DSchema.optional()
      })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('layer'),
    params: z.object({ path: z.string().min(1), y: z.number().int().nonnegative() }).strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('render'),
    params: z
      .object({
        path: z.string().min(1),
        out: z.string().min(1).optional(),
        views: z.string().min(1).optional(),
        size: z.union([z.number().int().positive(), z.string().regex(/^\d+x\d+$/)]).optional(),
        look: z.string().min(1).optional(),
        sun: z.union([z.string().min(1), z.tuple([z.number(), z.number()])]).optional(),
        shadow: z.union([z.number(), z.string()]).optional(),
        ao: z.union([z.number(), z.string()]).optional(),
        aoradius: z.union([z.number(), z.string()]).optional(),
        ssaa: z.number().int().positive().optional(),
        bg: z.string().min(1).optional(),
        fog: z.union([z.number(), z.string()]).optional(),
        glass: z.string().min(1).optional()
      })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('compare'),
    params: z
      .object({
        rows: z.array(z.tuple([z.string(), z.array(z.string().min(1))])).min(1),
        out: z.string().min(1),
        height: z.number().int().positive().optional()
      })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('diff'),
    params: z
      .object({
        a: z.string().min(1),
        b: z.string().min(1),
        out: z.string().min(1).optional(),
        tint: z.boolean().optional()
      })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('edits_apply'),
    params: z
      .object({
        path: z.string().min(1),
        edits: z.union([z.string().min(1), EditsFileSchema]),
        out: z.string().min(1).optional(),
        origin: BlockCoordinatesSchema.optional()
      })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('parts'),
    params: z.object({ path: z.string().min(1), cell: BlockCoordinatesSchema.optional() }).strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('part_file'),
    params: z
      .object({
        path: z.string().min(1),
        names: z.array(z.string().min(1)).min(1),
        output: z.enum(['both', 'isolated']).optional(),
        crop: z.boolean().optional()
      })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('part_colors'),
    params: z
      .object({
        path: z.string().min(1),
        names: z.array(z.string().min(1)).optional(),
        crop: z.boolean().optional()
      })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('site_regions'),
    params: z.object({ world: z.string().min(1) }).strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('site_map'),
    params: z
      .object({
        world: z.string().min(1),
        box: Box2DSchema,
        out: z.string().min(1).optional()
      })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('site_terrain'),
    params: z
      .object({
        world: z.string().min(1),
        box: Box2DSchema,
        build: z.string().min(1),
        margin: z.number().int().nonnegative().optional(),
        overwrite: z.boolean().optional()
      })
      .strict()
  }),
  z.object({ ...BridgeCallMeta, method: z.literal('palette_blocks'), params: EmptyBridgeParams }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('palette_ramp'),
    params: z
      .object({ blocks: z.array(z.string().min(1)), light_first: z.boolean().optional() })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('palette_nearest'),
    params: z
      .object({
        target: z.union([z.string().min(1), z.tuple([z.number(), z.number(), z.number()])]),
        k: z.number().int().positive().optional()
      })
      .strict()
  }),
  z.object({
    ...BridgeCallMeta,
    method: z.literal('palette_blend'),
    params: z
      .object({
        a: z.string().min(1),
        b: z.string().min(1),
        n: z.number().int().positive().optional()
      })
      .strict()
  }),
  z.object({ ...BridgeCallMeta, method: z.literal('styles'), params: EmptyBridgeParams }),
  z.object({ ...BridgeCallMeta, method: z.literal('catalog'), params: EmptyBridgeParams })
])

/** One fluid entry from the Hytale catalog. */
export interface FluidInfo {
  id: string
  label: string
  maxLevel: number
}

/** Axis-aligned hitbox box `[x0, y0, z0, x1, y1, z1]` in block units. */
export type HitboxBox = [number, number, number, number, number, number]

/** Full Hytale block editor catalog payload (`blocks:catalog`). */
export interface BlockCatalog {
  blocks: BlockInfo[]
  fluids: FluidInfo[]
  hitboxes: Record<string, HitboxBox[]>
}

/** One property of a block: its values in the game's order. */
export interface BlockProp {
  name: string
  type: 'enum' | 'bool' | 'int'
  values: string[]
}
/** A block from the Hytale catalog (main/runtime/blocks.ts), with optional Hytale metadata. */
export interface BlockInfo {
  id: string // e.g. Rock_Stone, Wood_Oak_Stairs
  label: string // Rock Stone
  props: BlockProp[]
  defaults: Record<string, string>
  baseId?: string
  stateName?: string | null
  drawType?: string
  opacity?: string
  material?: string
  variantRotation?: string
  flipType?: string
  hitboxType?: string
  categories?: string[]
  set?: string | null
  group?: string | null
  icon?: string | null
  states?: string[]
  light?: { red: number; green: number; blue: number; radius: number } | null
}

/** builds/<name>/refs/index.json: the build's reference board (main/refs.ts). */
export const RefSchema = z.object({
  id: z.string(),
  kind: z.enum(['image', 'link', 'note']),
  added: z.string(),
  note: z.string(),
  file: z
    .string()
    .regex(/^[\w-]+\.\w+$/)
    .optional(), // image, beside index.json
  title: z.string().optional(), // image: its original file name
  url: z.string().optional(), // link
  missing: z.boolean().optional() // runtime-only: true when an image file is absent from refs/
})
export type Ref = z.infer<typeof RefSchema>
// Agents write index.json by hand: often a bare array, without `id` or `added`.
const StoredRefSchema = RefSchema.extend({
  id: z.string().optional(),
  added: z.string().default('')
}).transform((r): Ref => ({ ...r, id: r.id ?? r.file ?? r.url ?? r.note }))
export const RefsIndexSchema = z.preprocess(
  (v) => (Array.isArray(v) ? { refs: v } : v),
  z.object({ refs: z.array(StoredRefSchema) })
)
export const RefAddSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('image'),
    name: z.string(),
    data: z.instanceof(Uint8Array),
    note: z.string()
  }),
  z.object({ kind: z.literal('link'), url: z.string(), note: z.string() }),
  z.object({ kind: z.literal('note'), note: z.string() })
])
export type RefAdd = z.infer<typeof RefAddSchema>
export const RefUpdateSchema = z.object({
  note: z.string().optional(),
  url: z.string().optional(),
  title: z.string().optional()
})
export type RefUpdate = z.infer<typeof RefUpdateSchema>

export type Effort = (typeof EFFORTS)[number]

export type AgentModel = {
  value: string
  name: string
  isDefault?: boolean
  efforts?: Effort[]
  defaultEffort?: Effort
  speeds?: { value: string; name: string; description?: string }[] // tiers besides standard speed
}

// one of the model's speeds; null = standard
const SpeedSchema = z.string().min(1).max(64).nullable().optional()

/** One user turn for the embedded agent. A different build or session than the live one restarts the query. */
export const AgentSendSchema = z.object({
  provider: ProviderSchema.default('claude'),
  build: z.string().min(1),
  text: z.string().min(1),
  resume: SessionRefSchema.nullable(),
  handoff: SessionRefSchema.optional(), // the session, usually another provider's, that a new one takes over from
  model: z.string().nullable(), // null = the CLI's default
  effort: z.enum(EFFORTS).nullable(),
  speed: SpeedSchema,
  title: z.string().optional(), // a new session's title
  mode: z.enum(MODES).optional(), // the permission mode; 'plan': the agent plans and asks before it edits
  attachments: z.array(z.string().min(1)).max(10).optional(), // workspace-relative, from agent.attach
  steer: z.uuid().optional() // the message's id: joins the running turn, or starts one if that turn just ended
})
export type AgentSend = z.infer<typeof AgentSendSchema>
/** The Agent panel runs several threads at once; each send names its thread (a renderer-made uuid). */
export const ThreadSendSchema = z.object({ thread: z.uuid(), send: AgentSendSchema })
/** An agent event and the thread it belongs to; null is the provider's own state (login, provider switch). */
export interface ThreadEvent<T> {
  thread: string | null
  data: T
}
/** One window of a provider's plan, such as its 5-hour or weekly limit. */
export interface UsageLimit {
  name: string
  used: number // percent
  resetsAt: number | null // ms since the epoch
}
export interface ProviderUsage {
  plan: string | null
  limits: UsageLimit[] // [] = the provider reports none
}
/** A skill or slash command the composer offers after / (Claude) or $ (Codex). */
export interface AgentCommand {
  name: string
  description: string
  hint: string
  skill?: boolean
}
export interface AgentRewindPointCheckpoint {
  status: 'available' | 'unavailable'
  /** Number of build source files changed in this turn when status is 'available'. */
  changedFiles?: number
  /** Human-readable reason when status is 'unavailable'. */
  reason?: string
}
export interface AgentRewindPoint {
  id: string
  text: string
  checkpoint?: AgentRewindPointCheckpoint
}
export interface AgentRewindPreview {
  files: string[]
  unavailable: string | null
}
export interface McpStatus {
  name: string
  status: string // connected, failed, needs-auth, pending, disabled, …
  scope: string | null // project, user, sdk, …
  error: string | null
}

export interface AgentState {
  provider: Provider
  capabilities: AgentCapabilities
  build: string | null
  sessionId: string | null
  status: 'off' | 'starting' | 'idle' | 'running'
  background: boolean // a background task still runs; its end can wake an idle session. Only Claude reports it
  mode: AgentMode
  model: string | null
  effort: Effort | null
  speed: string | null // null = standard
  context: { tokens: number; max: number; categories?: { name: string; tokens: number }[] } | null
  cost: number | null // provider-reported USD; unavailable stays null
  usage: {
    input: number
    output: number
    cacheRead: number | null
    cacheWrite: number | null
    reasoning: number | null
  } | null
  auth: string | null // Claude: the sign-in Claude Code reports; Codex: the account type
  error: string | null
}

export interface QuestionOption {
  label: string
  description: string
  preview?: string
}

export interface AgentQuestion {
  id: string // Claude: question text; Codex: question.id
  header: string
  question: string
  context?: string
  recommended?: string
  options: QuestionOption[] // empty => free-text question
  multiSelect: boolean
  allowOther: boolean
  secret?: boolean
}

/** A tool call or interactive prompt the CLI asks the app about (canUseTool / requestUserInput). */
export interface PermissionAsk {
  id: string // the tool_use id
  build: string
  tool: string
  kind?: 'permission' | 'plan' | 'question'
  input: Record<string, unknown>
  questions?: AgentQuestion[]
  title: string | null // the CLI's own sentence, when it gives one
  reason: string | null // why the CLI asks
  guard: string | null // why it can never be allowed "Always"
  rule: string | null // what "Always" would store
  agent: string | null // the subagent asking, if any
}

export const PermitSchema = z.object({
  id: z.string(),
  decision: z.enum(['allow', 'always', 'deny']),
  mode: z.enum(MODES).optional(), // an approved plan continues in this mode
  feedback: z.string().max(50_000).optional(), // plan revision feedback when denying ExitPlanMode
  editedPlan: z.string().max(200_000).optional(), // user-edited plan text when approving ExitPlanMode
  answers: z.record(z.string(), z.array(z.string())).optional(), // question answers keyed by AgentQuestion.id
  annotations: z
    .record(z.string(), z.object({ preview: z.string().optional(), notes: z.string().optional() }))
    .optional()
})
export type Permit = z.infer<typeof PermitSchema>

export const LaneIdSchema = z.enum(['A', 'B', 'C', 'D', 'E', 'F'])
/** Parallel variants (main/variants.ts): one prompt per lane, each lane a session of its own. */
export const VariantStartSchema = z.object({
  build: z.string().min(1),
  lanes: z
    .array(z.object({ lane: LaneIdSchema, text: z.string().min(1) }))
    .min(1)
    .max(6),
  from: z.uuid().nullable(), // the Agent panel's session to fork per lane; null = fresh sessions
  model: z.string().nullable(),
  effort: z.enum(EFFORTS).nullable(),
  speed: SpeedSchema,
  mode: z.enum(MODES).optional()
})
export type VariantStart = z.infer<typeof VariantStartSchema>
/** Every build drafts its own variants, so a lane letter means something only with its build. */
export const LaneRefSchema = z.object({ build: z.string().min(1), lane: LaneIdSchema })
/** A lane's agent event, as variant:msg / variant:state / variant:ask carry it. */
export interface LaneEvent<T> {
  build: string
  lane: string
  data: T
}
/** What a round was started with, for its header and each lane's "Tries:" line. */
export interface VariantRound {
  part: string
  brief: string
  forked: boolean
  tries: Record<string, string>
}
/** What an agent did to the variants, so the Variants screen shows it like the user's own actions. */
export type VariantAct = { build: string } & (
  | { act: 'start'; prompts: Record<string, string>; round: VariantRound }
  | { act: 'send'; lane: string; text: string }
  | { act: 'stop'; lane: string }
  | { act: 'error'; lane: string; error: string } // the start or the message failed
)

export interface AgentSession {
  provider: Provider
  id: string
  title: string
  tag: string | null
  modified: number
}

/** The id a streamed text or thought keeps until its final version (`replaceLive`) takes its place. */
export const liveId = (m: { parent: string | null; thought?: boolean }): string =>
  `live:${m.parent ?? ''}${m.thought ? ':thought' : ''}`

/** Provider-independent events. Native SDK/protocol payloads stay in main. */
export type AgentMsg =
  | { type: 'user'; id: string; text: string; point?: string; timestamp?: number; steer?: boolean }
  /** What became of a steer: read mid-turn, never read, or answered as a turn of its own (`point`). */
  | { type: 'steer'; id: string; state: 'read' | 'dropped' | 'turn'; point?: string }
  | {
      type: 'text'
      id: string
      text: string
      parent: string | null
      delta?: boolean
      replaceLive?: boolean
      plan?: boolean // a Codex plan-mode proposal
      thought?: boolean // the model's reasoning, not a reply
      timestamp?: number
    }
  | {
      type: 'tool'
      id: string
      name: string
      input: Record<string, unknown>
      parent: string | null
      timestamp?: number
    }
  | {
      type: 'tool-result'
      id: string
      text: string
      error: boolean
      events?: McbEvent[]
      output?: ToolOutputRef
    }
  | { type: 'note' | 'turn-end'; id: string; text: string; error?: boolean; timestamp?: number }
  | { type: 'suggestion'; id: string; text: string | null }

/** What each empty settings path field resolves to on this machine; null when nothing is found. */
// Hytale worlds have one dimension; the field stays so the world-map code keeps its shape
export const WORLD_DIMENSIONS = ['overworld'] as const
export const WorldDimensionSchema = z.enum(WORLD_DIMENSIONS)
export type WorldDimension = z.infer<typeof WorldDimensionSchema>

export interface WorldInfo {
  name: string
  path: string
  dataVersion: number | null
  spawn: [number, number, number] | null
  player: [number, number, number] | null
  playerDimension: WorldDimension | null
  dimensions: WorldDimension[]
  regions: Record<WorldDimension, [number, number][]>
}

export const SitePlacementSchema = z.object({
  version: z.literal(1),
  world: z.string().min(1),
  dimension: WorldDimensionSchema.catch('overworld'),
  mode: z.enum(['area', 'build']),
  box: z.tuple([z.int32(), z.int32(), z.int32(), z.int32()]),
  areaBox: z.tuple([z.int32(), z.int32(), z.int32(), z.int32()]).optional(),
  origin: z.tuple([z.int32(), z.int32(), z.int32()]),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
  margin: z.int32().min(0).default(48),
  versionPath: z.string().optional(),
  cameraMode: z.enum(['3d', 'iso', 'top']).optional(),
  lighting: z.enum(['sun', 'game']).optional(),
  clipY: z.int32().min(0).nullable().optional(),
  ground: z
    .object({
      min: z.int32(),
      max: z.int32(),
      median: z.int32()
    })
    .optional()
})
export type SitePlacement = z.infer<typeof SitePlacementSchema>
export const SiteSaveMetaSchema = z.object({
  build: z.string().min(1),
  placement: SitePlacementSchema,
  updateBuildOrigin: z.boolean().optional()
})

/** What each empty settings path field resolves to on this machine; null when nothing is found. */
export type Detected = {
  claude: string | null
  codex: string | null
  gitBash: string | null
  hytaleHome: string | null
  patchline: HytalePatchline
  assetsZip: string | null
  saves: string | null
  mods: string | null
  prefabs: string | null
  python: string | null
  runtimeHome: string | null
  cache: string | null
  assets: string | null
}

export interface PathCheck {
  name: Exclude<
    keyof Settings,
    | 'agentAllow'
    | 'variantCap'
    | 'version'
    | 'importSource'
    | 'setup'
    | 'appearance'
    | 'linter'
    | 'extraPacks'
    | 'patchline'
    | 'exportMode'
  >
  path: string
  ok: boolean
}

/** The auto-updater (main/updater.ts): installs check GitHub releases on launch and download in the background. */
export type UpdateState =
  | { s: 'off'; why: string } // development build
  | { s: 'idle' } // up to date
  | { s: 'checking' }
  | { s: 'downloading'; version: string; percent: number }
  | { s: 'ready'; version: string } // downloaded: restart to install
  | { s: 'error' }

export interface ShipCommitResult {
  committed: boolean
  output: string
}

export const RENDER_IMAGE_FORMATS = ['png', 'webp', 'jpeg'] as const
export const RenderImageFormatSchema = z.enum(RENDER_IMAGE_FORMATS)
export type RenderImageFormat = z.infer<typeof RenderImageFormatSchema>

const NonEmptyBytes = z.instanceof(Uint8Array).refine((b) => b.byteLength > 0, 'Empty image data')

export const RenderCopyImageSchema = z.object({
  data: NonEmptyBytes
})
export const RenderSaveImageSchema = z.object({
  defaultName: z.string().min(1).max(200),
  format: RenderImageFormatSchema,
  data: NonEmptyBytes
})
export const RenderSaveBatchSchema = z.object({
  files: z
    .array(
      z.object({
        name: z
          .string()
          .min(1)
          .max(200)
          .refine(
            (n) => !n.includes('/') && !n.includes('\\') && !n.includes('..'),
            'Invalid filename'
          ),
        data: NonEmptyBytes
      })
    )
    .min(1)
    .max(32)
})
export const RenderSaveBuildPreviewSchema = z.object({
  build: z.string().min(1),
  versionPath: RepoPath,
  kind: z.enum(['thumbnail', 'sheet']),
  data: NonEmptyBytes
})

export interface WindowState {
  maximized: boolean
}

/** window.studio: everything the renderer may ask of main. */
export interface StudioApi {
  window: {
    /** True on Windows and Linux where the renderer draws caption buttons in the title bar; false on macOS. */
    controls: boolean
    state(): Promise<WindowState>
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    onState(cb: (s: WindowState) => void): () => void
  }
  setup: {
    suggestion(): Promise<string>
    prepare(): Promise<void>
    progress(progress: SetupProgress): Promise<Settings>
    pickFile(defaultPath: string): Promise<string | null>
  }
  availability: {
    get(refresh?: boolean): Promise<Availability>
    onChanged(cb: () => void): () => void
  }
  workspace: {
    pick(defaultPath: string): Promise<string | null>
    open(): Promise<void> // the workspace folder in Explorer
    bootstrap(): Promise<void>
    preview(request: ImportRequest): Promise<ImportPreview>
    import(id: string): Promise<string>
    cancel(): Promise<void>
    recover(destination: string): Promise<void>
    state(): Promise<ImportState>
    onState(cb: (s: ImportState) => void): () => void
  }
  runtime: {
    delivery(): Promise<RuntimeDelivery>
    state(): Promise<RuntimeState>
    diagnose(): Promise<RuntimeDiagnostics>
    install(action: RuntimeAction): Promise<void>
    cancel(): Promise<void>
    identity(name: string, email: string): Promise<void>
    onState(cb: (s: RuntimeState) => void): () => void
  }
  settings: {
    get(): Promise<Settings>
    set(s: Settings): Promise<Settings>
    checkPaths(): Promise<PathCheck[]>
    detected(): Promise<Detected>
    onChanged(cb: (s: Settings) => void): () => void // saved outside the renderer (UI scale keys)
  }
  builds: {
    create(name: string, patchline?: HytalePatchline): Promise<string>
    upgrade(name: string, patchline: HytalePatchline): Promise<void> // switch the project's patchline after validating it
    list(): Promise<BuildSummary[]>
    onChanged(cb: (event: BuildsChangedEvent) => void): () => void
    deleteVersion(path: string): Promise<void> // the prefab and its _3d/ renders, to the Recycle Bin
    rename(name: string, to: string): Promise<string> // the new build name
    archive(name: string): Promise<string> // out/ to the Recycle Bin, the sources to builds/_archive/
    outSize(name: string): Promise<number>
  }
  hytale: {
    installations(): Promise<HytaleInstallation[]>
    pack(patchline?: HytalePatchline): Promise<{ url: string }>
    worlds(): Promise<HytaleWorldTarget[]>
    mods(): Promise<HytaleModPackTarget[]>
  }
  schematic: {
    choose(build?: string, patchline?: HytalePatchline): Promise<SchematicSession | null>
    inspect(id: string, position: BlockCoordinates): Promise<SchematicInspection>
    commit(input: SchematicCommit): Promise<{ build: string; part?: string }>
    cancel(id: string): Promise<void>
  }
  jobs: {
    run(spec: JobSpec): Promise<number>
    cancel(id: number): Promise<void>
    list(): Promise<Job[]>
    onUpdate(cb: (u: JobUpdate) => void): () => void
  }
  review: {
    list(build: string): Promise<ReviewRound[]>
    save(
      round: ContractRequest<'review:save'>['round'],
      requestId: ContractRequest<'review:save'>['requestId']
    ): Promise<ContractResponse<'review:save'>> // main numbers the round
    cancel(requestId: string): Promise<void> // the agent's request_review returns without a round
    pending(): Promise<ReviewRequest[]>
    onRequest(cb: (r: ReviewRequest) => void): () => void
    onClosed(cb: (id: string) => void): () => void
  }
  design: {
    read(build: string): Promise<string> // DESIGN.md, '' when there is none
    write(build: string, base: string, md: string): Promise<void> // refused if Status changed or base is stale
    reveal(build: string): Promise<void> // reveals DESIGN.md (or the build folder) in the OS file manager
  }
  ship: {
    finalize(
      job: number,
      targetDir?: string,
      destination?: HytaleExportDestination
    ): Promise<string> // copies the ship job's staged final into targetDir, destination, or the default export target
    results(build: string, title: string, rows: [string, string][]): Promise<void> // a table in the DESIGN.md log
    commit(build: string, message: string): Promise<ShipCommitResult> // git, builds/<name> only; succeeds cleanly if nothing changed
    reveal(path: string): Promise<void> // reveals an exported file in the OS file manager
  }
  render: {
    copyImage(data: Uint8Array): Promise<void>
    saveImage(
      defaultName: string,
      format: RenderImageFormat,
      data: Uint8Array
    ): Promise<string | null>
    saveBatch(
      files: { name: string; data: Uint8Array }[]
    ): Promise<{ dir: string; count: number } | null>
    saveBuildPreview(
      build: string,
      versionPath: string,
      kind: 'thumbnail' | 'sheet',
      data: Uint8Array
    ): Promise<string>
    views(path: string): Promise<string[]> // the single views of a sheet.png, then the sheet itself
    reveal(path: string): Promise<void> // reveals a saved render file or batch folder in the OS file manager
  }
  app: {
    report(s: AppState): void // what the user has open, for the MCP status() tool
    onShow(cb: (v: { path: string; build: string }) => void): () => void // MCP show(path)
    onSheet(cb: (v: { paths: string[]; build: string }) => void): () => void // the agent's show_sheet(paths)
  }
  updater: {
    get(): Promise<{ version: string; state: UpdateState }> // version: the running app's
    check(): Promise<void>
    install(): Promise<void> // quits, installs the downloaded version, relaunches
    notices(): Promise<void> // opens THIRD_PARTY_NOTICES.txt
    onState(cb: (s: UpdateState) => void): () => void
  }
  agent: {
    diagnose(): Promise<ProviderDiagnostic[]>
    install(tool: ProviderInstall): Promise<void>
    login(): Promise<void>
    cancelLogin(): Promise<void>
    send(thread: string, a: AgentSend): Promise<string | undefined>
    interrupt(thread: string): Promise<void>
    close(thread: string): Promise<void> // ends the thread's live session; it stays resumable
    // changes the live session too
    configure(
      thread: string,
      model: string | null,
      effort: Effort | null,
      speed: string | null
    ): Promise<void>
    setMode(thread: string, mode: AgentMode): Promise<void>
    state(): Promise<{ primary: AgentState; threads: Record<string, AgentState> }>
    pending(): Promise<{ thread: string; ask: PermissionAsk }[]>
    permit(thread: string, p: Permit): Promise<void>
    sessions(build: string): Promise<AgentSession[]> // every provider's, tagged with the build, newest first
    history(ref: SessionRef): Promise<AgentMsg[]>
    historyPage(
      ref: SessionRef,
      opts?: { cursor?: string | null; limit?: number }
    ): Promise<HistoryPage>
    toolOutput(id: string, opts?: { offset?: number; limit?: number }): Promise<ToolOutputChunk>
    copyToolOutput(id: string): Promise<void>
    exportToolOutput(req: ToolOutputExportRequest): Promise<string | null>
    fork(ref: SessionRef, build: string, point?: string): Promise<SessionRef>
    rewindPoints(ref: SessionRef, build?: string): Promise<AgentRewindPoint[]>
    rewindPreview(ref: SessionRef, build: string, point: string): Promise<AgentRewindPreview>
    rewind(
      ref: SessionRef,
      build: string,
      point: string,
      files: string[] | null
    ): Promise<SessionRef | null>
    rename(ref: SessionRef, title: string): Promise<void>
    remove(ref: SessionRef): Promise<void> // Claude deletes the transcript, Codex archives the thread
    models(provider: Provider): Promise<AgentModel[]>
    limits(provider: Provider): Promise<ProviderUsage>
    commands(provider: Provider, thread: string | null): Promise<AgentCommand[]>
    mcp(thread: string): Promise<McpStatus[]> // [] until the thread has a live session
    mcpToggle(thread: string, name: string, enabled: boolean): Promise<void>
    attach(build: string, name: string, file: File): Promise<string> // builds/<b>/attachments/…
    onMsg(cb: (e: ThreadEvent<AgentMsg>) => void): () => void
    onState(cb: (e: ThreadEvent<AgentState>) => void): () => void
    onAsk(cb: (e: ThreadEvent<PermissionAsk | { done: string }>) => void): () => void
  }
  variants: {
    start(v: VariantStart): Promise<void>
    send(build: string, lane: string, text: string): Promise<void> // a follow-up to one lane
    interrupt(build: string, lane: string): Promise<void>
    close(build: string): Promise<void> // ends the live queries of the build's lanes
    state(): Promise<LaneEvent<AgentState>[]>
    pending(): Promise<LaneEvent<PermissionAsk>[]>
    permit(build: string, lane: string, p: Permit): Promise<void>
    onMsg(cb: (e: LaneEvent<AgentMsg>) => void): () => void
    onState(cb: (e: LaneEvent<AgentState>) => void): () => void
    onAsk(cb: (e: LaneEvent<PermissionAsk | { done: string }>) => void): () => void
    onAct(cb: (e: VariantAct) => void): () => void
  }
  refs: {
    list(build: string): Promise<Ref[]>
    add(build: string, ref: RefAdd): Promise<Ref>
    note(build: string, id: string, note: string): Promise<void>
    update(build: string, id: string, patch: RefUpdate): Promise<Ref>
    remove(build: string, id: string): Promise<void> // its image to the Recycle Bin
  }
  blocks: {
    /** Every base block of a Hytale patchline; null until the cached Hytale pack is built. */
    list(patchline: string): Promise<BlockInfo[] | null>
    /** Full Hytale block editor catalog (blocks, fluids, hitboxes); null until the cached pack is built. */
    catalog(patchline: string): Promise<BlockCatalog | null>
  }
  edits: {
    read(build: string): Promise<EditsFile | null> // null: no hand edits
    save(build: string, edits: EditsFile): Promise<void> // no cells removes the file
  }
  site: {
    worlds(): Promise<{ name: string; path: string }[]> // Saves/<save>/universe/worlds/<world> with chunks/
    pick(): Promise<string | null> // a folder dialog
    inspect(world: string): Promise<WorldInfo>
    readMeta(build: string): Promise<SitePlacement | null>
    saveMeta(
      build: string,
      placement: SitePlacement,
      updateBuildOrigin?: boolean
    ): Promise<{ originUpdated: boolean }>
    onSaved(cb: (v: { build: string; placement: SitePlacement }) => void): () => void // the agent's save_location
  }
  bridge: {
    call<M extends BridgeMethod>(
      method: M,
      params?: BridgeMethods[M]['params'],
      onProgress?: (progress: BridgeProgress) => void,
      patchline?: HytalePatchline
    ): Promise<BridgeMethods[M]['result']>
    log(): Promise<string[]>
  }
  /** Dev performance numbers; main answers only in development. */
  perf: {
    sample(): Promise<PerfSample>
    /** Preload script evaluation timing in the renderer process timeline. */
    preload?: PreloadPerfTiming
  }
}

export interface PreloadPerfTiming {
  startMs: number
  endMs: number
  durationMs: number
}

export interface PerfIpcChannel {
  count: number
  totalMs: number
  maxMs: number
  bytes: number
}

export interface PerfProcess {
  /** Electron's process type: Browser (main), Tab (renderer), GPU, Utility, ... */
  type: string
  name?: string
  pid: number
  /** CPU % since the previous sample (one core = 100). */
  cpu: number
  /** Working set and private bytes, KB. */
  workingSetKB: number
  privateKB?: number
}

export interface PerfSample {
  /** ms since the main process started. */
  uptime: number
  /** Boot milestones, ms since the main process started. */
  marks: Record<string, number>
  processes: PerfProcess[]
  /** Main process heap, bytes. */
  mainHeapUsed: number
  /** Per-channel IPC call count, timing and serialized response bytes since launch. */
  ipc?: Record<string, PerfIpcChannel>
}

/** Invoke channels: `${group}:${name}`. */
export const CHANNELS = [
  'window:state',
  'window:minimize',
  'window:toggleMaximize',
  'window:close',
  'setup:suggestion',
  'setup:prepare',
  'runtime:delivery',
  'setup:progress',
  'setup:pickFile',
  'availability:get',
  'workspace:pick',
  'workspace:open',
  'workspace:bootstrap',
  'workspace:preview',
  'workspace:import',
  'workspace:cancel',
  'workspace:recover',
  'workspace:state',
  'builds:create',
  'builds:upgrade',
  'hytale:installations',
  'hytale:pack',
  'hytale:worlds',
  'hytale:mods',
  'schematic:choose',
  'schematic:inspect',
  'schematic:commit',
  'schematic:cancel',
  'settings:get',
  'runtime:state',
  'runtime:diagnose',
  'runtime:install',
  'runtime:cancel',
  'runtime:identity',
  'settings:set',
  'settings:checkPaths',
  'settings:detected',
  'builds:list',
  'builds:deleteVersion',
  'builds:rename',
  'builds:archive',
  'builds:outSize',
  'jobs:run',
  'jobs:cancel',
  'jobs:list',
  'review:list',
  'review:save',
  'review:cancel',
  'review:pending',
  'design:read',
  'design:write',
  'design:reveal',
  'ship:finalize',
  'ship:results',
  'ship:commit',
  'ship:reveal',
  'render:copyImage',
  'render:saveImage',
  'render:saveBatch',
  'render:saveBuildPreview',
  'render:views',
  'render:reveal',
  'app:report',
  'updater:get',
  'updater:check',
  'updater:notices',
  'updater:install',
  'refs:list',
  'refs:add',
  'refs:note',
  'refs:update',
  'refs:remove',
  'blocks:list',
  'blocks:catalog',
  'edits:read',
  'edits:save',
  'site:worlds',
  'site:pick',
  'site:inspect',
  'site:readMeta',
  'site:saveMeta',
  'bridge:call',
  'bridge:log',
  'agent:send',
  'agent:diagnose',
  'agent:install',
  'agent:login',
  'agent:cancelLogin',
  'agent:interrupt',
  'agent:close',
  'agent:configure',
  'agent:state',
  'agent:pending',
  'agent:permit',
  'agent:sessions',
  'agent:history',
  'agent:historyPage',
  'agent:toolOutput',
  'agent:copyToolOutput',
  'agent:exportToolOutput',
  'agent:fork',
  'agent:rewindPoints',
  'agent:rewindPreview',
  'agent:rewind',
  'agent:rename',
  'agent:models',
  'agent:limits',
  'agent:setMode',
  'agent:remove',
  'agent:commands',
  'agent:mcp',
  'agent:mcpToggle',
  'agent:attach',
  'variants:start',
  'variants:send',
  'variants:interrupt',
  'variants:close',
  'variants:state',
  'variants:pending',
  'variants:permit',
  'perf:sample'
] as const
export type Channel = (typeof CHANNELS)[number]
