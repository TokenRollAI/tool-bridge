import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'

// 离线演练样例，观察时间为 10:00 UTC。等待时间再长也不计入运行超时。
const sample = [
  { session: 'demo-a', state: 'running', updatedAt: '2026-01-01T09:10:00Z', stale: true },
  { session: 'demo-b', state: 'running', updatedAt: '2026-01-01T09:55:00Z', stale: false },
  { session: 'demo-c', state: 'waiting', updatedAt: '2026-01-01T08:00:00Z', stale: false },
  { session: 'demo-d', state: 'ended', updatedAt: '2026-01-01T09:00:00Z', stale: false },
]

function readLocal(tb) {
  function json(args) {
    return JSON.parse(execFileSync(tb, [...args, '--json'], {
      encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
    }))
  }
  const { root, workspace } = json(['workspace', 'plan'])
  if (root !== realpathSync('.') || typeof workspace !== 'string' || !workspace.trim()) throw new Error()
  return json(['activity', 'report', workspace, '--stale-after', '30m']).items
}

function brief(items, demo) {
  if (!Array.isArray(items)) throw new Error()
  const counts = { running: 0, waiting: 0, idle: 0, ended: 0 }
  let overdue = 0
  for (const { session, state, updatedAt, stale } of items) {
    if (typeof session !== 'string' || !session.trim()
      || typeof state !== 'string' || !Object.hasOwn(counts, state)
      || typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))
      || typeof stale !== 'boolean' || (stale && state !== 'running')) throw new Error()
    counts[state]++
    if (stale) overdue++
  }
  console.log(demo ? '离线演练 · 虚构样例' : '本机活动简报')
  if (!items.length) {
    console.log('暂无活动记录。请核对工作空间名称和 hook，无法据此判断进度。')
    return
  }
  console.log(`运行 ${counts.running}（超过 30 分钟无更新 ${overdue}） · 等待 ${counts.waiting} · 空闲 ${counts.idle} · 结束 ${counts.ended}`)
  if (overdue) {
    console.log('先向原窗口核实进度和回执，勿自动重派。')
    if (!demo) process.exitCode = 2
  }
  if (counts.waiting) console.log('检查等待中的窗口是否需要输入。')
}

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--demo') {
  brief(sample, true)
} else if (args.length === 2 && args[0] === '--tb' && isAbsolute(args[1])) {
  try {
    brief(readLocal(args[1]), false)
  } catch {
    // 异常对象可能含有命令输出或原始 JSON。
    console.error('巡检失败。请检查 tb 路径、当前目录的 .tbconfig、workspace plan 和 activity report 输出。')
    process.exitCode = 1
  }
} else {
  console.error('用法：node scripts/brief.mjs --demo 或 --tb /绝对路径/tb')
  process.exitCode = 1
}
