import { AlertTriangle, Check, RotateCcw, X } from 'lucide-react'
import { Spinner } from '@tokenroll/juice/primitives'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import type { MountStep, StepState } from './mountDiagnostics'

/** 步骤状态 → 图标。 */
function StepIcon({ state }: { state: StepState }) {
  switch (state) {
    case 'running':
      return <Spinner size="xs" />
    case 'done':
      return <Check className="size-4 text-ok" />
    case 'failed':
      return <X className="size-4 text-destructive" />
    case 'rolled-back':
      return <RotateCcw className="size-4 text-warn" />
    case 'skipped':
      return <span className="size-2 rounded-full bg-muted-foreground/40" />
    default:
      return <span className="size-2 rounded-full bg-muted-foreground/30" />
  }
}

const STATE_LABEL: Record<StepState, string> = {
  'pending': '待执行',
  'running': '进行中',
  'done': '完成',
  'failed': '失败',
  'skipped': '跳过',
  'rolled-back': '已回滚',
}

/**
 * 挂载编排的可见时间线:secret → mount → (rollback / authorize)。
 * 失败步骤展开诊断(是哪一类问题 + 下一步)。把原本藏在代码里的回滚过程摊开给用户看。
 */
export function MountStepsView({ steps }: { steps: MountStep[] }) {
  return (
    <ol className="grid gap-2">
      {steps.map((step, index) => (
        <li key={step.key}>
          <Card
            className={cn(
              'rounded-[14px] border px-4 py-3',
              step.state === 'failed'
                ? 'border-destructive/35 bg-destructive-soft/50'
                : step.state === 'rolled-back'
                  ? 'border-warn/35 bg-warn-soft/50'
                  : step.state === 'done'
                    ? 'border-ok/30 bg-ok-soft/35'
                    : 'border-border/70',
            )}
            variant="slab"
          >
            <div className="flex items-center gap-3">
              <span className="grid size-6 shrink-0 place-items-center">
                <StepIcon state={step.state} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <span className="text-sm font-medium text-foreground">{step.label}</span>
                </span>
              </span>
              <Badge
                variant={
                  step.state === 'failed'
                    ? 'destructive'
                    : step.state === 'done'
                      ? 'ok'
                      : step.state === 'rolled-back'
                        ? 'warn'
                        : 'secondary'
                }
              >
                {STATE_LABEL[step.state]}
              </Badge>
            </div>

            {step.diagnosis && (
              <div className="mt-2.5 ml-9 rounded-[10px] border border-destructive/25 bg-card px-3 py-2.5">
                <p className="flex items-center gap-1.5 text-xs font-medium text-destructive">
                  <AlertTriangle className="size-3.5" />
                  {step.diagnosis.title}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
                  {step.diagnosis.hint}
                </p>
              </div>
            )}
          </Card>
        </li>
      ))}
    </ol>
  )
}
