import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, type Stats } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { configDir, overlapsToolBridgeConfig } from '../config'
import { CliError } from '../cliError'

export const maxBytes = 128 * 1024

export function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })
}

export function directory(root: string) {
  const current = lstatSync(root, { bigint: true })
  if (!current.isDirectory()) throw new CliError('Expected a workspace directory.', 'invalid_argument')
  return [current.dev, current.ino, current.birthtimeNs].join(':')
}

export function privateStorage(s: Stats, dir: boolean) {
  if ((dir ? !s.isDirectory() : !s.isFile() || s.nlink !== 1 || s.size > maxBytes)
    || (process.platform !== 'win32' && (s.uid !== process.getuid?.() || (s.mode & 0o077) !== 0))) {
    throw new CliError('Use private workspace storage (0700 directories and 0600 files).', 'permission_denied')
  }
}

export function separate(root: string) {
  if (overlapsToolBridgeConfig(root)) {
    throw new CliError('Workspace must not overlap Tool Bridge configuration.', 'invalid_argument')
  }
}

export function storage(createFor?: string, kind: 'workspaces' | 'journal' = 'workspaces') {
  const config = configDir()
  if (!isAbsolute(config)) throw new CliError('Use an absolute XDG_CONFIG_HOME.', 'invalid_argument')
  if (createFor) separate(createFor)
  const dir = join(config, kind)
  for (const path of [config, dir]) {
    if (createFor) mkdirSync(path, { recursive: true, mode: 0o700 })
    const item = stat(path)
    if (item) privateStorage(item, true)
  }
  return dir
}

export function protect<T>(run: () => T) {
  try {
    return run()
  } catch (error) {
    if (error instanceof CliError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') {
      throw new CliError('Another process is updating this workspace. Retry when it finishes.', 'conflict')
    }
    throw new CliError('Cannot access the private workspace record. Check its path, permissions and contents.', 'unavailable')
  }
}

export function privateRecord<T>(file: string, schema: { parse: (input: unknown) => T }) {
  const current = stat(file)
  if (!current) return
  privateStorage(current, false)
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    privateStorage(info, false)
    if (current.dev !== info.dev || current.ino !== info.ino) throw new CliError('Local record changed during read.', 'conflict')
    const bytes = Buffer.alloc(info.size + 1)
    if (readSync(fd, bytes) !== info.size) throw new CliError('Local record changed during read.', 'conflict')
    return { info, data: schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, info.size)))) }
  } finally {
    closeSync(fd)
  }
}
