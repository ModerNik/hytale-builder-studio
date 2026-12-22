import type { Provider } from '@shared/api'

export const PROVIDER_TEXT: Record<Provider, { name: string; meta: string }> = {
  claude: { name: 'Claude', meta: 'Anthropic · Claude Code account or API key' },
  antigravity: { name: 'Antigravity', meta: 'Google · Antigravity CLI' },
  codex: { name: 'Codex', meta: 'OpenAI · ChatGPT account' },
  ollama: { name: 'Ollama', meta: 'Runs on your PC · uses a server you already run' }
}

/** A failed check that a sign-in would fix. */
