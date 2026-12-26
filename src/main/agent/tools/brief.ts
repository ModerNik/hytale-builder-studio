import { z } from 'zod'
import { getBrief, setBrief } from '@shared/brief'
import { defineTool, text, type StudioTool } from '../studio-tool'

export const briefTools: StudioTool[] = [
  defineTool({
    name: 'write_brief',
    mcpName: 'write_brief',
    description:
      'Write the brief of a build: section "## 1. Brief" of builds/<build>/DESIGN.md. It replaces the current brief ' +
      'and keeps Status and the rest of the file. It does not start a new thread: go on in the current one. ' +
      'brief: markdown, headings only ### or lower.',
    shape: { build: z.string(), brief: z.string() },
    // the first brief replaces nothing
    requiresApproval: async (d, { build }) => !!getBrief(await d.build.design.readDesign(build)),
    async run(d, { build, brief }) {
      const body = brief.trim()
      if (!body) throw new Error('the brief is empty')
      // shortcut: also rejects "# " lines inside code fences, parse fences if a brief ever needs them
      if (/^ {0,3}#{1,2}\s/m.test(body))
        throw new Error(
          'the brief is one section of DESIGN.md: use ### or lower for its headings, not # or ##'
        )
      await d.build.ready('browse')
      const base = await d.build.design.readDesign(build)
      const today = new Date().toISOString().slice(0, 10)
      await d.build.design.writeDesign({ build, base, md: setBrief(base, build, body, today) })
      return text(`wrote the brief to builds/${build}/DESIGN.md`)
    }
  })
]
