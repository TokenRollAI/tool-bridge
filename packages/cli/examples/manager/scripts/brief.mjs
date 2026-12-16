import { execFileSync } from 'node:child_process'
import { isAbsolute } from 'node:path'

// 让复核员能从原始观察独立计数。样例时钟固定，不读取本机记录。
function rehearsal() {
  const observations = [
    ['移动端回归', 'running', 50],
    ['文档校对', 'running', 5],
    ['申请只读权限', 'waiting', 120],
    ['整理验收清单', 'ended', 60],
  ]
  const labels = { running: '运行', waiting: '等待', ended: '结束' }
  const counts = { running: 0, waiting: 0, idle: 0, ended: 0, stale: 0 }
  console.log('离线演练 · 虚构样例')
  for (const [name, state, minutes] of observations) {
    console.log(`${name} · ${labels[state]} · ${minutes} 分钟前更新`)
    counts[state]++
    if (state === 'running' && minutes > 30) counts.stale++
  }
  return counts
}

function readLocal(tb) {
  const { version, local } = JSON.parse(execFileSync(tb, ['workspace', 'brief', '--counts-only', '--json'], {
    encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  }))
  if (version !== 1 || local?.scope !== 'local' || local.atRoot !== true || local.staleAfterMinutes !== 30) throw new Error()
  return local.counts
}

function brief(counts, demo) {
  const { running, waiting, idle, ended, stale: overdue } = counts
  if (![running, waiting, idle, ended, overdue].every(n => Number.isSafeInteger(n) && n >= 0) || overdue > running) throw new Error()
  if (!demo) console.log('本机活动简报')
  if (!(running + waiting + idle + ended)) {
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
  brief(rehearsal(), true)
} else if (args.length === 2 && args[0] === '--tb' && isAbsolute(args[1])) {
  try {
    brief(readLocal(args[1]), false)
  } catch {
    // 异常对象可能含有命令输出或原始 JSON。
    console.error('巡检失败。请检查 tb 路径、当前目录的 .tbconfig 或 tb workspace brief 输出。')
    process.exitCode = 1
  }
} else {
  console.error('用法：node scripts/brief.mjs --demo 或 --tb /绝对路径/tb')
  process.exitCode = 1
}
