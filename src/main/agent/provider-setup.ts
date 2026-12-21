import { execFile, spawn } from 'child_process'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { ProviderInstall } from '@shared/api'
import { killTree } from '../app/process'

const packages: Record<ProviderInstall, string> = {
  claude: 'Anthropic.ClaudeCode',
  codex: 'OpenAI.Codex',
  antigravity: 'Google.AntigravityCLI',
  gitBash: 'Git.Git'
}
let installing = false
export async function installProvider(tool: ProviderInstall): Promise<void> {
  if (installing) throw new Error('Another provider installation is running.')
  const winget = join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WindowsApps', 'winget.exe')
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || !existsSync(winget))
    throw new Error(
      'Install App Installer from the Microsoft Store for WinGet, or install ' +
        packages[tool] +
        ' manually and check again.'
    )
  installing = true
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        winget,
        [
          'install',
          '--exact',
          '--id',
          packages[tool],
          '--source',
          'winget',
          '--disable-interactivity',
          '--no-upgrade'
        ],
        { cwd: homedir(), windowsHide: true, timeout: 600000 },
        (error) => {
          if (error)
            reject(
              new Error(
                'WinGet could not install ' +
                  packages[tool] +
                  ' (' +
                  error.code +
                  '). Run winget install --exact --id ' +
                  packages[tool] +
                  ' in a terminal to review any prompts, then check again.'
              )
            )
          else resolve()
        }
      )
    })
  } finally {
    installing = false
  }
}

// Let the native CLI manage account storage. Ignore ambient keys from the launching shell.
export function accountEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base }
  for (const key of Object.keys(env))
    if (
      /^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$|OPENAI_|CODEX_|GOOGLE_API_KEY$|GEMINI_API_KEY$|GOOGLE_GENAI_USE_VERTEXAI$)/i.test(
        key
      )
    )
      delete env[key]
  return env
}

export function signedIn(file: string, claude: boolean, bash?: string | null): Promise<boolean> {
  const env = accountEnv()
  if (bash) env.CLAUDE_CODE_GIT_BASH_PATH = bash
  return new Promise((resolve, reject) => {
    execFile(
      file,
      claude ? ['auth', 'status', '--json'] : ['login', '--status'],
      { env, cwd: homedir(), windowsHide: true, timeout: 15000 },
      (error, stdout) => {
        if (error?.code === 1 && (!claude || stdout.includes('loggedIn'))) return resolve(false)
        if (!error) {
          if (!claude) return resolve(true)
          try {
            const result = JSON.parse(stdout)
            if (typeof result.loggedIn === 'boolean')
              return resolve(result.loggedIn && result.authMethod === 'claude.ai')
          } catch {
            /* Unsupported status format. */
          }
        }
        reject(
          new Error(
            'Unable to check the local account. Update ' +
              (claude ? 'Claude Code' : 'Antigravity CLI') +
              ' and check again.'
          )
        )
      }
    )
  })
}

export class CliLogin {
  private cancelCurrent?: () => void
  get active(): boolean {
    return !!this.cancelCurrent
  }
  cancel(): void {
    this.cancelCurrent?.()
  }
  async start(file: string, claude: boolean, bash?: string | null): Promise<void> {
    if (this.active) throw new Error('A sign-in is already in progress.')
    const env = accountEnv()
    if (bash) env.CLAUDE_CODE_GIT_BASH_PATH = bash
    // A real console lets the provider handle browser fallback codes directly.
    const windows = process.platform === 'win32'
    const command = windows
      ? join(
          process.env.SystemRoot ?? 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe'
        )
      : file
    const args = claude ? ['auth', 'login'] : ['login']
    if (windows) env.STUDIO_LOGIN_PROGRAM = file
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        command,
        windows
          ? [
              '-NoProfile',
              '-NonInteractive',
              '-Command',
              "$ErrorActionPreference='Stop'; $p=Start-Process -FilePath $env:STUDIO_LOGIN_PROGRAM -ArgumentList '" +
                args.join(' ') +
                "' -Wait -PassThru; exit $p.ExitCode"
            ]
          : args,
        { cwd: homedir(), windowsHide: true, stdio: 'ignore', env }
      )
      const finish = (error?: string): void => {
        if (this.cancelCurrent !== cancel) return
        this.cancelCurrent = undefined
        clearTimeout(timeout)
        if (error) reject(new Error(error))
        else resolve()
      }
      const cancel = (): void => {
        killTree(child)
        finish('Sign-in canceled.')
      }
      const timeout = setTimeout(cancel, 300000)
      this.cancelCurrent = cancel
      child.once('error', () => finish('Could not open the provider sign-in.'))
      child.once('exit', (code) =>
        finish(code === 0 ? undefined : 'Sign-in did not finish. Try again in the provider CLI.')
      )
    })
  }
}
