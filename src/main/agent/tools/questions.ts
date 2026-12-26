import { z } from 'zod'
import type { AgentQuestion } from '@shared/api'
import { questionResult } from '../ask-queue'
import { defineTool, text, type StudioTool } from '../studio-tool'

export const questionTools: StudioTool[] = [
  defineTool({
    name: 'ask_questions',
    mcpName: 'ask_questions',
    description:
      'Ask the user questions in a chat quiz and wait for their answers. Provide short distinct options or omit them for free text. ' +
      'Use context for a brief explanation and recommended for the exact label you suggest. Empty answers mean skipped. Never request secrets.',
    shape: {
      questions: z
        .array(
          z.object({
            question: z.string().trim().min(1),
            context: z.string().optional(),
            options: z.array(z.string().trim().min(1)).max(8).optional(),
            recommended: z.string().optional(),
            multiSelect: z.boolean().optional()
          })
        )
        .min(1)
        .max(8)
    },
    async run(d, { questions }, signal) {
      if (!d.questions) throw new Error('No active chat for these questions.')
      const batch = questions.map((q, i): AgentQuestion => ({
        id: String(i),
        header: '',
        question: q.question,
        context: q.context,
        recommended: q.recommended,
        multiSelect: !!q.multiSelect && !!q.options?.length,
        options: [...new Set(q.options)].map((label) => ({ label, description: '' })),
        allowOther: true
      }))
      const answers = await d.questions(batch, signal)
      return text(questionResult(batch, answers))
    }
  })
]
