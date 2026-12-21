import { afterEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'events'
import { accountEnv, CliLogin, installProvider, signedIn } from './provider-setup'

const cli = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn() }))
vi.mock('child_process', () => cli)
vi.mock('fs', () => ({ existsSync: () => true }))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('only reports an authenticated Claude account, never an ambient key or login details', async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'ambient')
  vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'ambient')
  vi.stubEnv('GEMINI_API_KEY', 'ambient')
  expect(accountEnv().GEMINI_API_KEY).toBeUndefined()
  cli.execFile.mockImplementationOnce((_file, args, options, done) => {
    expect(args).toEqual(['auth', 'status', '--json'])
    expect(options.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(options.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    done(null, JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'private' }))
  })
  expect(await signedIn('claude', true)).toBe(true)
  cli.execFile.mockImplementationOnce((_file, _args, _options, done) =>
    done(null, JSON.stringify({ loggedIn: true, authMethod: 'apiKey' }))
  )
  expect(await signedIn('claude', true)).toBe(false)
  cli.execFile.mockImplementationOnce((_file, _args, _options, done) => done(null, 'private'))
  await expect(signedIn('claude', true)).rejects.toThrow(/^Unable to check/)
})
it('uses the Antigravity status exit code without requesting a model turn', async () => {
  cli.execFile.mockImplementationOnce((_file, args, _options, done) => {
    expect(args).toEqual(['login', '--status'])
    done({ code: 1 }, '')
  })
  expect(await signedIn('agy', false)).toBe(false)
})
it('handles cancellation and ignores a late sign-in completion', async () => {
  const child = new EventEmitter()
  cli.spawn.mockReturnValueOnce(child)
  const login = new CliLogin()
  const attempt = login.start('agy', false)
  expect(login.active).toBe(true)
  await expect(login.start('agy', false)).rejects.toThrow(/already/)
  login.cancel()
  child.emit('exit', 0)
  await expect(attempt).rejects.toThrow(/canceled/)
  expect(login.active).toBe(false)
})
it.skipIf(process.platform !== 'win32').each([
  ['claude', 'Anthropic.ClaudeCode'],
  ['codex', 'OpenAI.Codex'],
  ['antigravity', 'Google.AntigravityCLI'],
  ['gitBash', 'Git.Git']
] as const)('installs only the exact WinGet package for %s', async (tool, id) => {
  vi.stubEnv('LOCALAPPDATA', 'C:/Local')
  cli.execFile.mockImplementationOnce((_file, args, options, done) => {
    expect(args.slice(0, 6)).toEqual(['install', '--exact', '--id', id, '--source', 'winget'])
    expect(options.shell).toBeUndefined()
    done(null)
  })
  await installProvider(tool)
})
