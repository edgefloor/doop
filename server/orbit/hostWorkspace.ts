import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WorkspaceRuntime } from '../../workers/orbit/runtime.ts'
import { hostExecutablePath } from '../env.ts'

export class HostWorkspace extends WorkspaceRuntime {
  readonly isolated = false
  async exists() {
    return (await stat(this.directory).catch(() => undefined))?.isDirectory() === true
  }
  static forThread(root: string, scope: readonly string[], chrome: string | null) {
    const directory = resolve(root, createHash('sha256').update(JSON.stringify(scope)).digest('hex'))
    return new HostWorkspace(directory, {
      PATH: hostExecutablePath(),
      HOME: directory,
      LANG: 'C.UTF-8',
      NODE_PATH: fileURLToPath(new URL('../../node_modules', import.meta.url)),
      ...(chrome && { CHROME_PATH: chrome }),
    })
  }
}
