import { parseResourceUri } from '@tool-bridge/sdk/client'
import { Command } from 'commander'
import { resourceApiTarget } from '../pairingCredentials'
import { resolveTarget, withGlobalOpts } from '../args'
import { printJson, printLine } from '../output'
import { CliError, withClient } from '../http'
import { uniqueResource } from './discover'
import { printMarkdown } from '../markdown'

/**
 * `tb help [path]` —— GET <path>/~help(根缺省)。
 * 默认输出 Markdown 表现:stdout 是 TTY 时经 ANSI 富文本渲染,管道/重定向时裸 markdown 原样;
 * --md 强制裸 markdown(TTY 下也不渲染,便于复制/落文件);
 * --json 输出等价 JSON(cmd 数组等);--dsl 输出紧凑 Help DSL(Accept: text/plain)。
 */
export function helpCommand() {
  return withGlobalOpts(new Command('help'))
    .description(
      'Show a node ~help (rendered markdown by default; --md raw markdown, --json structured, --dsl compact DSL)',
    )
    .argument('[path]', 'Tree path or resource URI (default: root). Context and skill entries show their parent help.')
    .option('--md', 'Force raw markdown (skip terminal rendering)')
    .option('--dsl', 'Render as compact Help DSL (Accept: text/plain)')
    .option(
      '--schemas',
      'Inline every tool\'s full input schema at the node level (skips per-tool drill-down)',
    )
    .action(async (pathArg, opts) => {
      const asJson = Boolean(opts.json)
      if (opts.dsl && opts.md) throw new CliError('--dsl and --md are mutually exclusive')
      if (opts.dsl && asJson) throw new CliError('--dsl and --json are mutually exclusive')
      if (opts.md && asJson) throw new CliError('--md and --json are mutually exclusive')
      const ref = pathArg ? parseResourceUri(pathArg) : null
      const target = ref ? resourceApiTarget(opts) : resolveTarget(opts)
      let path = pathArg ?? ''
      if (ref) {
        if (ref.kind === 'agent' && (opts.dsl || opts.schemas)) {
          throw new CliError('An agent identity has no command schema or help DSL. Use tb discover or --json.', 'invalid_argument')
        }
        const hit = await uniqueResource(target, { query: pathArg })
        if (ref.kind === 'agent') {
          if (hit.kind !== 'agent' || hit.name !== ref.name || !hit.keyId) throw new CliError('Unexpected agent identity', 'conflict')
          if (asJson) printJson(hit)
          else printLine(`${hit.uri} · key ${hit.keyId}`)
          return
        }
        if (!hit.path) throw new CliError('This resource has no help path', 'not_found')
        const matches = ref.kind === 'device' && ref.selector
          ? hit.deviceId?.toLowerCase() === ref.name
          : hit.kind === ref.kind && hit.name === ref.name && hit.selector === ref.selector
        if (!matches) throw new CliError('Unexpected resource identity', 'conflict')
        path = hit.kind === 'tool' && hit.selector ? hit.path + '/' + hit.selector : hit.path
        if ((ref.kind === 'context' || ref.kind === 'skill') && ref.selector && !asJson) {
          process.stderr.write('Showing help for the containing resource. The entry was not read or verified.\n')
        }
      }
      if (asJson) {
        printJson(await withClient(
          target,
          async client => await client.getHelp(path, { schemas: opts.schemas }),
        ))
      } else if (opts.dsl) {
        printLine(await withClient(
          target,
          async client => await client.getHelpText(path, {
            schemas: opts.schemas,
            representation: 'dsl',
          }),
        ))
      } else {
        const md = await withClient(
          target,
          async client => await client.getHelpText(path, {
            schemas: opts.schemas,
            representation: 'markdown',
          }),
        )
        // --md 强制裸输出;否则 TTY → ANSI 富文本、管道/Agent → 裸 markdown(markdown.ts 判定)。
        if (opts.md) printLine(md.replace(/\n+$/, ''))
        else await printMarkdown(md)
      }
    })
}
