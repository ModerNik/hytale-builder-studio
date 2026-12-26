import type { Provider } from '@shared/api'
import { PROVIDER_NAMES } from '@shared/constants'

export const PROVIDER_TEXT: Record<Provider, { name: string; meta: string }> = {
  claude: { name: PROVIDER_NAMES.claude, meta: 'Anthropic · Claude Code account' },
  antigravity: { name: PROVIDER_NAMES.antigravity, meta: 'Google · Antigravity CLI' },
  codex: { name: PROVIDER_NAMES.codex, meta: 'OpenAI · ChatGPT account' },
  ollama: { name: PROVIDER_NAMES.ollama, meta: 'Runs on your PC · uses a server you already run' }
}

/** A failed check that a sign-in would fix. */
