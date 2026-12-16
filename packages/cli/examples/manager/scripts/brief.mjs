import { execFileSync } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { parseArgs } from 'node:util'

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

function validCounts(...numbers) {
  return numbers.every(n => Number.isSafeInteger(n) && n >= 0)
}

function readCounts(tb, includeWork) {
  const args = ['workspace', 'brief', '--counts-only', '--json']
  if (includeWork) args.push('--work')
  const { version, local, work } = JSON.parse(execFileSync(tb, args, {
    encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  }))
  if (version !== 1 || local?.scope !== 'local' || local.atRoot !== true || local.staleAfterMinutes !== 30) throw new Error()
  const { running, waiting, idle, ended, stale } = local.counts
  if (!validCounts(running, waiting, idle, ended, stale) || stale > running) throw new Error()
  if (includeWork) {
    if (work?.scope !== 'account') throw new Error()
    const { total, attention, active, accepted, closed } = work.counts
    if (!validCounts(total, attention, active, accepted, closed, work.unavailable)
      || total !== attention + active + accepted + closed || total + work.unavailable > 100) throw new Error()
  } else if (work !== undefined) throw new Error()
  return { counts: local.counts, work }
}

function brief(counts, demo) {
  const { running, waiting, idle, ended, stale: overdue } = counts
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

function checkManager(tb, includeWork, onlyAlerts) {
  const { counts, work } = readCounts(tb, includeWork)
  if (onlyAlerts && !counts.stale && !counts.waiting && !work?.counts.attention && !work?.unavailable) return
  brief(counts, false)
  if (!work) return
  const { total, attention, active, accepted, closed } = work.counts
  console.log(`当前登录下可见目标 ${total} · 待判断 ${attention} · 进行中 ${active} · 已验收 ${accepted} · 已结束 ${closed}`)
  if (work.unavailable) console.log(`有 ${work.unavailable} 条跟进记录已不可见，无法确认完整进展。`)
  if (attention) console.log('用 tb work ls --attention 核对原始委托和回执。')
  if (attention || work.unavailable) process.exitCode = 2
}

function main() {
  const { values } = parseArgs({
    options: {
      'demo': { type: 'boolean' }, 'tb': { type: 'string' },
      'work': { type: 'boolean' }, 'only-alerts': { type: 'boolean' },
    },
  })
  if (values.demo && Object.keys(values).length === 1) return brief(rehearsal(), true)
  if (!values.demo && values.tb && isAbsolute(values.tb)) {
    try {
      return checkManager(values.tb, values.work, values['only-alerts'])
    } catch {
      // 子进程的错误和原始数据都可能包含敏感信息。
      console.error('巡检失败。请检查 tb 路径、当前目录的 .tbconfig 和简报输出。')
      if (values.work) console.error('请核对登录和网关版本，或去掉 --work 只看本机。')
      process.exitCode = 1
      return
    }
  }
  throw new Error()
}

try {
  main()
} catch {
  console.error('用法：node scripts/brief.mjs --demo 或 --tb /绝对路径/tb [--work] [--only-alerts]')
  process.exitCode = 1
}
