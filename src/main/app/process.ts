import { execFile, type ChildProcess } from 'child_process'

/** Terminates a child process and its descendants safely across platforms without unhandled errors. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return
  if (process.platform === 'win32') {
    const killer = execFile(
      'taskkill.exe',
      ['/pid', String(child.pid), '/T', '/F'],
      { windowsHide: true },
      (err) => {
        if (err && child.exitCode === null) {
          try {
            child.kill('SIGKILL')
          } catch {
            // process already exited
          }
        }
      }
    )
    killer.on('error', () => {
      try {
        child.kill('SIGKILL')
      } catch {
        // process already exited
      }
    })
  } else {
    try {
      child.kill('SIGKILL')
    } catch {
      // process already exited
    }
  }
}
