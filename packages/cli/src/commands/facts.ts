import { Command } from 'commander'
import { deviceApiTarget } from '../pairingCredentials'
import { workspaceFacts } from '../workspace/facts'
import { printJson, printLine } from '../output'
import { withGlobalOpts } from '../args'

export function factsCommand(): Command {
  return withGlobalOpts(new Command('facts'))
    .description('Read the latest local Hook observations for this workspace label and any explicitly selected sources')
    .addHelpText('after', 'With no .tbconfig, only explicit Git sources (--github or --journal) are available. No Hook activity is read.')
    .option('--work', 'Include every visible personal follow-up across this login')
    .option('--tasks', 'Include sent and received tasks across this login')
    .option('--pages <count>', 'With --tasks, read 1–10 pages per box (default 1)')
    .option('--journal', 'Include confirmed references for the current checkout, offline')
    .option('--github <owner/repo>', 'Read PR metadata for the matching github.com origin via gh')
    .option('--days <days>', 'With --github, look back 1–90 days (default 14)')
    .option('--codex', 'With --github, include evidence from the exact checkout’s Codex index')
    .option('--agy', 'With --github, include evidence from the exact checkout’s agy index')
    .option('--topic <path>', 'Read one page of topic event metadata (default start at current tail)')
    .option('--after <cursor>', 'With --topic, resume after a previous event position')
    .option('--counts-only', 'Omit records, names, identifiers and cursor values')
    .action(async (opts) => {
      const { tasks, work, journal, github, codex, agy, topic, after, countsOnly } = opts
      const target = tasks || work || topic ? deviceApiTarget(opts) : undefined
      const result = await workspaceFacts({
        tasks, work, journal, github, codex, agy, topic, after, countsOnly,
        pages: opts.pages === undefined ? undefined : Number(opts.pages),
        days: opts.days === undefined ? undefined : Number(opts.days),
      }, target)
      if (opts.json) return printJson(result)
      for (const entry of result.sources) {
        const { source, observedAt, coverage, ...details } = entry
        printLine(source + ' · ' + observedAt + ' · ' + JSON.stringify(coverage))
        if ('items' in details) {
          const { items, ...metadata } = details
          printLine('  ' + JSON.stringify(metadata))
          for (const item of items ?? []) printLine('  ' + JSON.stringify(item))
        } else printLine('  ' + JSON.stringify(details))
      }
    })
}
