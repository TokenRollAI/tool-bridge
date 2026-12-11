import { createSetupClient, type MaintenanceStatus } from '@tool-bridge/sdk/client'
import { Alert, Checkbox, MaskedSecretField } from '@tokenroll/juice/primitives'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ConfirmAction } from '@/components/ConfirmAction'
import { PageHeader } from '@/components/PageHeader'
import { Card, Surface } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { useKeyBase } from '@/lib/queries'
import { invoke } from '@/lib/api'

export function MaintenancePage() {
  const conn = useConn()
  const base = useKeyBase()
  const status = useQuery({ queryKey: [...base, 'maintenance-status'], queryFn: async () => (await invoke(conn, 'system/maintenance/status', {})).json as MaintenanceStatus, refetchInterval: 3000 })
  const identity = useQuery({ queryKey: [...base, 'instance-identity'], queryFn: () => createSetupClient({ baseUrl: conn.baseUrl }).status() })
  const [databaseUrl, setDatabaseUrl] = useState('')
  const [password, setPassword] = useState('')
  const [databaseAdminUrl, setDatabaseAdminUrl] = useState('')
  const [redisUrl, setRedisUrl] = useState('')
  const [disableRedis, setDisableRedis] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const run = async (operation: string, value: Record<string, unknown>) => {
    if (!status.data || !identity.data) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await invoke(conn, `system/maintenance/${operation}`, { ...value, expectedRevision: status.data.revision, ...(operation === 'redis' ? {} : { expectedInstanceId: identity.data.instanceId }) })
      setDatabaseUrl('')
      setPassword('')
      setDatabaseAdminUrl('')
      setRedisUrl('')
      await status.refetch()
      setNotice('维护操作已完成。')
    } catch {
      setError('维护失败，请检查连接和权限，并根据维护状态恢复；凭证不会显示在错误中。')
    } finally {
      setBusy(false)
    }
  }
  const blocked = busy || status.data?.journal?.phase === 'running' || !status.data || !identity.data
  return (
    <div className="workspace-page max-w-5xl space-y-5">
      <PageHeader description="管理数据库迁移、登录凭证与 Redis。维护时暂停受影响的业务，验证完成后再切换。" title="数据库与连接维护" />
      {status.isError && <Alert role="alert" tone="danger">读取维护状态失败，需要管理员权限。</Alert>}
      {status.data && (
        <Card as="section" className="rounded-[16px] p-5 text-sm" variant="slab">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold tracking-tight">当前数据库</h2>
            <Badge variant={status.data.redisConfigured ? 'ok' : 'secondary'}>
              Redis
              {status.data.redisConfigured ? '已配置' : '未配置'}
            </Badge>
          </div>
          <Surface className="mt-3 rounded-[10px] break-all px-3.5 py-2.5 font-mono text-xs" variant="recessed">
            {status.data.database.user}
            @
            {status.data.database.host}
            :
            {status.data.database.port}
            /
            {status.data.database.name}
          </Surface>
          <p className="mt-2.5 font-mono text-xs tabular-nums text-muted-foreground">
            配置版本
            {' '}
            {status.data.revision}
          </p>
          {status.data.journal && (
            <p className="mt-2.5 font-mono text-xs">
              最近维护：
              {status.data.journal.operation}
              {' / '}
              {status.data.journal.phase}
              {' / '}
              {status.data.journal.step}
            </p>
          )}
        </Card>
      )}
      {error && <Alert role="alert" tone="danger">{error}</Alert>}
      {notice && <Alert role="status" tone="ok">{notice}</Alert>}
      <Card as="section" className="space-y-4 rounded-[16px] p-5" variant="slab">
        <h2 className="text-base font-semibold tracking-tight">迁移 PostgreSQL</h2>
        <p className="text-sm text-muted-foreground">目标必须是空数据库。服务会停写、备份、迁移并核对实例身份；失败保留原连接。</p>
        <MaskedSecretField
          autoComplete="off"
          disabled={blocked}
          hideLabel="隐藏地址"
          id="maintenance-database"
          label="目标 PostgreSQL 连接地址"
          onChange={event => setDatabaseUrl(event.target.value)}
          revealLabel="显示地址"
          value={databaseUrl}
        />
        <ConfirmAction actionLabel="停写并迁移" description={<p>迁移期间业务暂时不可用。开始前请确认目标数据库为空并有足够空间。</p>} onConfirm={() => run('database', { databaseUrl })} title="开始数据库迁移？" trigger={<Button disabled={blocked || !databaseUrl}>开始迁移</Button>} />
      </Card>
      <Card as="section" className="space-y-4 rounded-[16px] p-5" variant="slab">
        <h2 className="text-base font-semibold tracking-tight">轮换数据库登录凭证</h2>
        <p className="text-sm text-muted-foreground">创建并验证新的登录身份后停用旧登录，数据库内容保持不变。</p>
        <MaskedSecretField
          autoComplete="new-password"
          disabled={blocked}
          hideLabel="隐藏密码"
          id="maintenance-password"
          label="新密码（至少 24 个字符）"
          onChange={event => setPassword(event.target.value)}
          revealLabel="显示密码"
          value={password}
        />
        <MaskedSecretField
          autoComplete="off"
          disabled={blocked}
          hideLabel="隐藏地址"
          hint="仅本次使用，不保存。内置数据库自动使用受保护的管理凭证。"
          id="maintenance-db-admin"
          label="数据库管理连接（外置数据库可选）"
          onChange={event => setDatabaseAdminUrl(event.target.value)}
          revealLabel="显示地址"
          value={databaseAdminUrl}
        />
        <ConfirmAction actionLabel="验证并轮换" description={<p>保存新密码后继续。旧登录将停用，所有服务副本需使用新凭证重新连接。</p>} onConfirm={() => run('rotate_database_credentials', { password, ...(databaseAdminUrl ? { databaseAdminUrl } : {}) })} title="轮换数据库凭证？" trigger={<Button disabled={blocked || password.length < 24}>轮换凭证</Button>} />
      </Card>
      <Card as="section" className="space-y-4 rounded-[16px] p-5" variant="slab">
        <h2 className="text-base font-semibold tracking-tight">Redis 连接</h2>
        <p className="text-sm text-muted-foreground">用于设备跨副本路由。停用前先确保服务只有一个副本。</p>
        <Checkbox
          checked={disableRedis}
          disabled={blocked}
          label="停用 Redis"
          onChange={setDisableRedis}
        />
        {!disableRedis && (
          <MaskedSecretField
            autoComplete="off"
            disabled={blocked}
            hideLabel="隐藏地址"
            id="maintenance-redis"
            label="Redis 连接地址"
            onChange={event => setRedisUrl(event.target.value)}
            revealLabel="显示地址"
            value={redisUrl}
          />
        )}
        <Button disabled={blocked || (!disableRedis && !redisUrl)} loading={busy} onClick={() => void run('redis', { redisUrl: disableRedis ? null : redisUrl })}>验证并保存 Redis 配置</Button>
      </Card>
    </div>
  )
}
