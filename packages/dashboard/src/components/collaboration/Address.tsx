import { CopyButton } from '@/components/CopyButton'

export function Address({ value, label = '复制地址' }: { label?: string, value: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <code className="min-w-0 text-[13px] [overflow-wrap:anywhere]">{value}</code>
      <CopyButton className="size-9 shrink-0" label={`${label} ${value}`} value={value} />
    </div>
  )
}
