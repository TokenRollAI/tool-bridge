import { readFileSync } from 'node:fs'

// Explicit allowlist shared by the source CLI and the standalone binary build.
// Never package untracked reports, credentials or the developer's host settings.
const names = [
  '.tbconfig', 'README.md', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md',
  '.agents/skills/tb-manager/SKILL.md', '.agents/subagents/reviewer.md', '.agents/subagents/worker.md',
  '.codex/agents/tb_worker.toml', '.codex/agents/tb_reviewer.toml',
  'adapters/claude/.claude-plugin/plugin.json', 'adapters/claude/.mcp.json',
  'adapters/claude/agents/worker.md', 'adapters/claude/agents/reviewer.md', 'adapters/claude/hooks/hooks.json',
  'cron/manager.crontab', 'scripts/brief.mjs',
]

export function readStarterFiles() {
  return Object.fromEntries(names.map(name => [
    name, readFileSync(new URL('../../examples/manager/' + name, import.meta.url), 'utf8'),
  ]))
}
