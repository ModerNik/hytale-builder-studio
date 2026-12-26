// The app's agent tools, one set of handlers for two hosts:
// - the companion MCP server for external agents (Claude Code, Codex, Claude Desktop): Streamable HTTP on 127.0.0.1
//   only, stateless (a fresh server per request), tools guide, show, sheet, status, request_review;
// - the embedded agent's in-process server (agent.ts): show_in_viewer, show_sheet, status, request_review, log_round.
// request_review waits until the user saves or declines the round.
import { createServer, type Server } from 'http'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { MCP_PORT, type ReviewRequest, type SavedRound } from '@shared/api'
import { assertRoundHeading, resolveReviewVariants } from '../services/review-service'
import { parseBuildSheetPath, parseBuildVersionPath } from '../workspace/projects'

function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`])
}

export interface McpDeps {
  show(path: string, build: string): void | Promise<void>
  sheet(paths: string[], build: string): void | Promise<void> // throws if a file is missing
  status(): unknown
  versions(build: string): Promise<string[]> // repo-relative .prefab.json or .lpf paths; throws for an unknown build
  ask(req: Omit<ReviewRequest, 'id'>, signal?: AbortSignal): Promise<SavedRound | null>
  requestReview?(
    req: { build: string; question: string; variants: string[]; parts: string[] },
    signal?: AbortSignal
  ): Promise<SavedRound | null>
  logRound(build: string, markdown: string): Promise<void>
}

type Result = { content: { type: 'text'; text: string }[] }
const text = (v: unknown): Result => ({
  content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 2) }]
})

export const SHAPES = {
  show: { path: z.string() },
  sheet: { paths: z.array(z.string()).min(1).max(8) },
  request_review: {
    build: z.string(),
    question: z.string(),
    variants: z.array(z.string()).min(1).max(4),
    parts: z.array(z.string()).optional()
  },
  log_round: { build: z.string(), markdown: z.string() }
}

export const DESCRIPTIONS = {
  show:
    'Show a Hytale prefab (.prefab.json or .lpf) in Hytale Builder Studio: the 3D view switches to it if the user has that ' +
    'build open there, otherwise they get a notice to open it. path: repo-relative, builds/<name>/out/<file>.prefab.json.',
  sheet:
    'Show finished renders to the user as pictures in the chat, without loading them into your context. paths: one PNG per ' +
    'view, best view first, all of one build, repo-relative (builds/<name>/out/…/<view>.png). The user pages through them ' +
    'full size, so pass the single views (iso_se.png, a close-up), never sheet.png or views tiled into one image.',
  status:
    'What the user has open in Hytale Builder Studio: build, version, tab, picked block, selected parts (op names from the Parts tab), ' +
    'the review in progress, running jobs and reviews waiting.',
  request_review:
    'Ask the user to review variants in Hytale Builder Studio. Blocks until they press Save and send (returns the saved ' +
    'builds/<build>/review/round_N.json: pick, approved parts, notes, pins on blocks and sheets) or Decline (returns "declined"). ' +
    'variants: file stems in builds/<build>/out/ (tower_A) or repo-relative .prefab.json / .lpf paths. parts: names offered as "approve" chips.',
  log_round:
    'Append a round gist to the end of the process log in builds/<build>/DESIGN.md. markdown starts with a "### " heading. ' +
    'Refused if it would change the Status block.'
}

type Args<K extends keyof typeof SHAPES> = z.infer<z.ZodObject<(typeof SHAPES)[K]>>

/** The tool handlers both servers register. */
export function handlers(d: McpDeps): {
  show(args: Args<'show'>): Promise<Result>
  sheet(args: Args<'sheet'>): Promise<Result>
  status(): Promise<Result>
  request_review(args: Args<'request_review'>, signal?: AbortSignal): Promise<Result>
  log_round(args: Args<'log_round'>): Promise<Result>
} {
  return {
    async show({ path }: Args<'show'>): Promise<Result> {
      const parsed = parseBuildVersionPath(path)
      if (!parsed || !(await d.versions(parsed.build)).includes(path))
        throw new Error(`no such version: ${path}`)
      await d.show(path, parsed.build)
      return text(`showing ${path}`)
    },
    async sheet({ paths }: Args<'sheet'>): Promise<Result> {
      const builds = paths.map((path) => {
        const parsed = parseBuildSheetPath(path)
        if (!parsed) throw new Error(`not a render under builds/<name>/out/: ${path}`)
        return parsed.build
      })
      if (new Set(builds).size > 1) throw new Error('show the renders of one build at a time')
      await d.sheet(paths, builds[0])
      return text(`showing ${paths.join(', ')}`)
    },
    async status(): Promise<Result> {
      return text(d.status())
    },
    async request_review(
      { build, question, variants, parts }: Args<'request_review'>,
      signal?: AbortSignal
    ): Promise<Result> {
      const saved = d.requestReview
        ? await d.requestReview({ build, question, variants, parts: parts ?? [] }, signal)
        : await d.ask(
            {
              build,
              question,
              variants: resolveReviewVariants(build, variants, await d.versions(build)),
              parts: parts ?? []
            },
            signal
          )
      return text(saved ? { path: saved.path, round: saved.round } : 'declined')
    },
    async log_round({ build, markdown }: Args<'log_round'>): Promise<Result> {
      const trimmed = assertRoundHeading(markdown)
      await d.logRound(build, trimmed)
      return text(`appended to builds/${build}/DESIGN.md`)
    }
  }
}

const INSTRUCTIONS =
  'Hytale Builder Studio is the desktop app where the user designs Hytale builds (Python drawings exported as ' +
  'prefabs, checked by render sheets). Call guide first: it gives the workspace (use it as your cwd), the ' +
  'Python command and the build workflow. Then use show and sheet to put results in front of the user, status to ' +
  'see what they have open, and request_review to get their pick and notes on variants.'

// The MCP SDK (and express, hono, ajv under it) loads on the first client request, not at app start
let sdk:
  | Promise<
      [
        typeof import('@modelcontextprotocol/sdk/server/mcp.js'),
        typeof import('@modelcontextprotocol/sdk/server/streamableHttp.js')
      ]
    >
  | undefined
const loadSdk = (): NonNullable<typeof sdk> =>
  (sdk ??= Promise.all([
    import('@modelcontextprotocol/sdk/server/mcp.js'),
    import('@modelcontextprotocol/sdk/server/streamableHttp.js')
  ]))

function tools(
  McpServerClass: typeof McpServer,
  d: McpDeps,
  guide: () => string,
  signal?: AbortSignal
): McpServer {
  const h = handlers(d)
  const s = new McpServerClass(
    { name: 'hytale-builder-studio', version: '0.3.0' },
    { instructions: INSTRUCTIONS }
  )
  s.registerTool(
    'guide',
    {
      description:
        'How to work in Hytale Builder Studio: absolute workspace and runtime paths, the Python command, and the ' +
        'build workflow and its rules. Read it before you start a build.'
    },
    async () => text(guide())
  )
  s.registerTool('show', { description: DESCRIPTIONS.show, inputSchema: SHAPES.show }, h.show)
  s.registerTool('sheet', { description: DESCRIPTIONS.sheet, inputSchema: SHAPES.sheet }, h.sheet)
  s.registerTool('status', { description: DESCRIPTIONS.status }, h.status)
  s.registerTool(
    'request_review',
    { description: DESCRIPTIONS.request_review, inputSchema: SHAPES.request_review },
    async (args, extra) => {
      // progress pings keep clients that reset their timeout on progress waiting for the user
      const token = extra._meta?.progressToken
      let n = 0
      const ping =
        token !== undefined
          ? setInterval(
              () =>
                void extra
                  .sendNotification({
                    method: 'notifications/progress',
                    params: { progressToken: token, progress: ++n, message: 'waiting for the user' }
                  })
                  .catch(() => {}),
              20_000
            )
          : undefined
      const combined =
        signal && extra.signal ? AbortSignal.any([signal, extra.signal]) : (signal ?? extra.signal)
      try {
        return await h.request_review(args, combined)
      } finally {
        clearInterval(ping)
      }
    }
  )
  return s
}

export function startMcp(d: McpDeps, guide: () => string, port = MCP_PORT): Server {
  const http = createServer((req, res) => {
    const addr = http.address()
    const boundPort = typeof addr === 'object' && addr ? addr.port : port
    // DNS rebinding and browser pages: our own host names only, and no Origin at all (the agent is not a browser)
    if (!allowedHosts(boundPort).has(req.headers.host ?? '') || req.headers.origin !== undefined) {
      res.writeHead(403).end('forbidden')
      return
    }
    if (req.url?.split('?')[0] !== '/mcp') {
      res.writeHead(404).end()
      return
    }
    loadSdk()
      .then(([{ McpServer }, { StreamableHTTPServerTransport }]) => {
        const ac = new AbortController()
        const server = tools(McpServer, d, guide, ac.signal)
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
        res.on('close', () => {
          if (!res.writableEnded) ac.abort()
          void transport.close()
          void server.close()
        })
        return server.connect(transport).then(() => transport.handleRequest(req, res))
      })
      .catch((e) => {
        if (!res.headersSent) res.writeHead(500).end(String(e))
      })
  })
  http.on('error', (e) => console.error(`MCP server on 127.0.0.1:${port}: ${e.message}`))
  http.listen(port, '127.0.0.1')
  return http
}
