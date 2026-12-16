import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { isSensitiveWorkspaceText } from '@tool-bridge/sdk/client'
import { dirname, join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { projectNameSchema } from '../project/address'
import { overlapsToolBridgeConfig } from '../config'
import { readStarterFiles } from './starterFiles'
import { CliError } from '../http'

declare const __TB_STARTER__: Record<string, string>

export function initWorkspace(directory: string, configOnly: boolean, label?: string) {
  const workspace = label ?? 'team-' + randomBytes(5).toString('hex')
  if (!projectNameSchema.safeParse(workspace).success || isSensitiveWorkspaceText(workspace)) {
    throw new CliError('Use a public workspace name (1–63 lowercase letters, digits, dots, hyphens or underscores, starting with a letter or digit).', 'invalid_argument')
  }
  if (!directory.trim()) throw new CliError('Choose a new directory, or use . --config-only.', 'invalid_argument')
  const root = resolve(directory)
  if (overlapsToolBridgeConfig(root)) throw new CliError('Choose a directory outside Tool Bridge configuration.', 'invalid_argument')
  const files = typeof __TB_STARTER__ === 'undefined' ? readStarterFiles() : __TB_STARTER__
  const names = configOnly ? ['.tbconfig'] : Object.keys(files)
  try {
    if (configOnly) {
      if (!lstatSync(root).isDirectory()) throw new Error()
    } else {
      // Reserve a new private directory. Never merge agent instructions into
      // an existing checkout, including a symlink or an apparently empty one.
      mkdirSync(root, { mode: 0o700 })
    }
    for (const name of names) {
      const file = join(root, name)
      if (dirname(file) !== root) mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const content = name === '.tbconfig'
        ? files[name]!.replace('workspace: team', 'workspace: ' + JSON.stringify(workspace))
        : name === 'README.md' || name === 'adapters/claude/hooks/hooks.json'
          ? files[name]!.replace(/\bteam\b/g, workspace)
          : files[name]!
      writeFileSync(file, content, { flag: 'wx', mode: 0o600 })
    }
    return { root: realpathSync(root), workspace, files: names }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new CliError(configOnly ? '.tbconfig already exists.' : 'Choose a new directory. To add only .tbconfig, use --config-only.', 'conflict')
    }
    throw new CliError('Cannot create workspace. Check the parent directory, permissions and any partial files.', 'unavailable')
  }
}
