import { isValidWorkGoal, type WorkDiscovery, workPreviewLimit } from '@tool-bridge/sdk/client'
import { basename, dirname, join, sep } from 'node:path'
import { realpathSync, writeFileSync } from 'node:fs'
import { Command } from 'commander'
import { z } from 'zod/v4'
import { discoverWork, journalBrief, rememberWork, type Selection } from '../journal/discover'
import { forgetReference } from '../journal/store'
import { printJson, printLine } from '../output'
import { resolveRepo } from '../journal/github'
import { withGlobalOpts } from '../args'
import { CliError } from '../cliError'

function scanCommand(name: string) {
  return withGlobalOpts(new Command(name))
    .requiredOption('--github <owner/repo>', 'Use gh to read PR metadata from the matching github.com origin')
    .option('--days <days>', 'Look back 1–90 days for updated PRs and local sessions', '14')
    .option('--codex', 'Inspect the current checkout’s local Codex session index')
    .option('--agy', 'Inspect the current checkout’s local agy session index')
}

function positive(value: string, limit = Number.MAX_SAFE_INTEGER) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > limit) {
    throw new CliError('Expected a positive PR number and a window of 1–90 days.', 'invalid_argument')
  }
  return Number(value)
}

function selection(opts: { agy?: boolean, codex?: boolean, days: string, github: string, prTitles?: boolean }): Selection {
  const sources: Selection['sources'] = []
  if (opts.codex) sources.push('codex')
  if (opts.agy) sources.push('agy')
  return { repo: opts.github, prTitles: !!opts.prTitles, days: positive(opts.days, 90), sources }
}

function showPreview(data: WorkDiscovery) {
  const sources = data.sources.map(source => ' --' + source).join('')
  printLine(data.repo + ' · ' + data.days + ' days · ' + data.items.length + ' PRs · ' + data.observedAt)
  if (data.partial) printLine('Partial results. Narrow --days and review again before remembering a link.')
  else printLine('Add --goal with a short label, or keep the existing goal (PR-N for a new entry).')
  for (const item of data.items) {
    const activity = data.sources.map(source => source + ' ' + item.matches[source]).join(' · ')
    printLine('#' + item.number + ' ' + item.state + ' · ' + item.status + (item.goal ? ' · ' + item.goal : ''))
    if (item.title) printLine('  GitHub PR title · ' + JSON.stringify(item.title))
    if (activity) printLine('  ' + activity + ' · ' + (item.basis.join(' + ') || 'PR only'))
    printLine('  https://github.com/' + data.repo + '/pull/' + item.number)
    if (item.approval) {
      printLine('  After review, run the following command')
      printLine('  tb work remember ' + item.number + ' --github ' + data.repo + ' --days ' + data.days + sources
        + ' --approve ' + item.approval)
    }
  }
  for (const source of data.sources) printLine('Unmatched ' + source + ': ' + data.unmatched[source])
  printLine('Suggestions only. Review each association before saving. A merged PR is not an acceptance decision.')
}

function exportPreview(out: string, root: string, preview: WorkDiscovery) {
  const json = JSON.stringify(preview) + '\n'
  if (Buffer.byteLength(json) > workPreviewLimit) {
    throw new CliError('Preview exceeds 128 KiB. Omit --pr-titles or shorten --days.', 'invalid_argument')
  }
  try {
    const parent = realpathSync(dirname(out))
    if (parent === root || parent.startsWith(root + sep)) throw new Error()
    writeFileSync(join(parent, basename(out)), json, { flag: 'wx', mode: 0o600 })
  } catch {
    throw new CliError('Could not create a private preview. Use a new file outside the checkout.', 'unavailable')
  }
}

export function addJournalCommands(group: Command) {
  group.addCommand(scanCommand('discover')
    .description('Preview recent GitHub PRs with optional local session hints. Does not contact the TB gateway.')
    .option('--pr-titles', 'Include screened GitHub PR titles in this preview only. Keep the file private.')
    .option('--out <file>', 'Create a new private JSON file outside this checkout for local preview in the dashboard')
    .action(async (opts) => {
      const { root, preview } = await discoverWork(selection(opts))
      if (opts.out !== undefined) {
        exportPreview(opts.out, root, preview)
        if (opts.json) return printJson({ written: true, partial: preview.partial, count: preview.items.length })
        return printLine('Created a local JSON preview. Open it in Workbench → 按目标跟进 → 查看本机线索.')
      }
      if (opts.json) return printJson(preview)
      showPreview(preview)
    }))

  group.addCommand(scanCommand('remember')
    .description('Recheck one PR and remember a local goal. Does not change a task or publish anything.')
    .argument('<number>', 'Reviewed PR number')
    .option('--goal <name>', 'Non-sensitive personal goal. Defaults to the existing goal or PR-N.')
    .requiredOption('--approve <fingerprint>', 'Confirmation from tb work discover for this checkout and evidence')
    .action(async (number, opts) => {
      const goal = opts.goal?.trim().normalize('NFC')
      if ((goal !== undefined && !isValidWorkGoal(goal, opts.sk ?? process.env.TB_SK)) || !/^(?:(?:title|view)-)?[0-9a-f]{64}$/.test(opts.approve)) {
        throw new CliError('Use a short non-sensitive goal and the exact discovery fingerprint.', 'invalid_argument')
      }
      const receipt = await rememberWork(selection(opts), positive(number), goal, opts.approve)
      if (opts.json) return printJson(receipt)
      printLine('Remembered locally · ' + receipt.goal + ' · #' + receipt.number)
      printLine('To undo: tb work forget ' + receipt.id)
    }))

  group.addCommand(withGlobalOpts(new Command('journal'))
    .description('Show local goal references for this checkout, without checking remote status')
    .option('--counts-only', 'Omit repository, labels, PR numbers and IDs')
    .action(async (opts) => {
      const journal = await journalBrief(!!opts.countsOnly)
      if (opts.json) return printJson(journal)
      printLine('Local references · ' + journal.counts.goals + ' goals · ' + journal.counts.references + ' PRs · live state unknown')
      for (const { goal, references } of journal.goals ?? []) {
        printLine(goal)
        for (const ref of references) printLine('  #' + ref.number + ' · ' + ref.confirmedAt + ' · ' + ref.id)
      }
    }))

  group.addCommand(withGlobalOpts(new Command('forget'))
    .description('Remove one local reference and leave the original PR and tasks unchanged')
    .argument('<id>', 'Current local record ID from tb work journal')
    .action(async (id, opts) => {
      if (!z.uuid().safeParse(id).success) throw new CliError('Use the record ID from tb work journal.', 'invalid_argument')
      forgetReference(await resolveRepo(), id.toLowerCase())
      if (opts.json) return printJson({ forgotten: true })
      printLine('Removed local reference. No external changes.')
    }))
}
