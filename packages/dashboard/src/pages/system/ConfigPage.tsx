import { type ConfigStatus, parseRuntimeConfig } from '@tool-bridge/sdk/client'
import { Spinner } from '@tokenroll/juice/primitives'
import { Play, RefreshCw, Save } from 'lucide-react'
import { useState } from 'react'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useConfigSchema, useManagedConfig } from '@/lib/management'
import { SchemaFields } from '@/components/SchemaFields'
import { PageHeader } from '@/components/PageHeader'
import { Button } from '@/components/ui/button'
import { useConn } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { invoke } from '@/lib/api'
import { configSchemaFields } from './forms/configSchema'

function ConfigEditor({ status, schema, refresh }: { refresh: () => Promise<unknown>, schema: Record<string, unknown>, status: ConfigStatus }) {
  const conn = useConn()
  const [settings, setSettings] = useState<Record<string, unknown>>(status.desired)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const fields = configSchemaFields(schema)
  const changed = fields.filter(field => JSON.stringify(status.desired[field.key as keyof typeof status.desired]) !== JSON.stringify(status.effective[field.key as keyof typeof status.effective]))
  const run = async (operation: 'update' | 'apply') => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      if (operation === 'update') {
        const parsed = parseRuntimeConfig(settings)
        await invoke(conn, 'system/config/validate', parsed)
        await invoke(conn, 'system/config/update', { expectedRevision: status.revision, settings: parsed })
        setMessage('配置已保存，请应用此版本。')
      } else {
        await invoke(conn, 'system/config/apply', { expectedRevision: status.revision })
        setMessage('配置已应用。')
      }
      await refresh()
    } catch {
      setError('操作失败。请检查字段；如果其他管理员已修改配置，请刷新后重试。')
    } finally { setBusy(false) }
  }
  return (
    <div className="space-y-5">
      <div className="tb-slab flex flex-wrap items-center gap-3 rounded-[16px] px-5 py-4 text-sm">
        <Badge variant={status.state === 'applied' ? 'ok' : 'warn'}>{status.state}</Badge>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          期望版本
          {' '}
          <strong className="text-foreground">{status.revision}</strong>
        </span>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          生效版本
          {' '}
          <strong className="text-foreground">{status.appliedRevision}</strong>
        </span>
        <Button className="sm:ml-auto" disabled={busy || status.state === 'applied'} loading={busy} onClick={() => void run('apply')} size="sm">
          {!busy && <Play />}
          应用已保存版本
        </Button>
      </div>
      {status.lastError && <p className="rounded-[12px] border border-destructive/30 bg-destructive-soft px-4 py-3 text-sm text-destructive" role="alert">上次应用失败，请检查服务状态后重试。</p>}
      {changed.length > 0 && (
        <section className="tb-slab rounded-[16px] p-5 text-sm">
          <h2 className="font-semibold tracking-tight">等待生效的字段</h2>
          <Table className="mt-3 w-full table-fixed text-left text-sm">
            <TableHeader>
              <TableRow>
                <TableHead className="px-0">字段</TableHead>
                <TableHead className="px-2">期望值</TableHead>
                <TableHead className="px-0">生效值</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {changed.map(field => (
                <TableRow key={field.key}>
                  <TableCell className="px-0 py-2.5 pr-2 whitespace-normal font-normal">{field.label}</TableCell>
                  <TableCell className="break-all px-2 py-2.5 whitespace-normal font-mono text-xs">{JSON.stringify(status.desired[field.key as keyof typeof status.desired])}</TableCell>
                  <TableCell className="break-all px-0 py-2.5 whitespace-normal font-mono text-xs text-muted-foreground">{JSON.stringify(status.effective[field.key as keyof typeof status.effective])}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
      <section className="tb-slab rounded-[16px] p-5 sm:p-6">
        <h2 className="mb-5 text-base font-semibold tracking-tight">运行设置</h2>
        <SchemaFields disabled={busy} fields={fields} idPrefix="runtime-config" onChange={setSettings} value={settings} />
        <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-border/70 pt-4">
          <Button disabled={busy} loading={busy} onClick={() => void run('update')} variant={status.state === 'applied' ? 'default' : 'secondary'}>
            {!busy && <Save />}
            保存配置
          </Button>
          <p className="text-xs text-muted-foreground">保存与应用分别执行；冲突时不会覆盖其他管理员的修改。</p>
        </div>
      </section>
      {message && <p className="text-sm text-ok" role="status">{message}</p>}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    </div>
  )
}

export function ConfigPage() {
  const config = useManagedConfig()
  const schema = useConfigSchema()
  return (
    <div className="workspace-page max-w-5xl space-y-6">
      <PageHeader
        actions={(
          <Button onClick={() => void config.refetch()} size="sm" variant="outline">
            <RefreshCw />
            刷新
          </Button>
        )}
        description="管理运行设置，并核对期望配置与实际生效版本。"
        title="实例设置"
      />
      {(config.isError || schema.isError) && <p className="rounded-[12px] border border-destructive/30 bg-destructive-soft px-4 py-3 text-sm text-destructive" role="alert">配置读取失败，需要部署管理员权限。</p>}
      {(config.isPending || schema.isPending) && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Spinner size="xs" />
          正在读取配置…
        </p>
      )}
      {config.data && schema.data && <ConfigEditor key={config.data.revision} refresh={config.refetch} schema={schema.data} status={config.data} />}
    </div>
  )
}
