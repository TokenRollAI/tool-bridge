import { ToastProvider, ToastViewport } from '@tokenroll/juice/primitives'
import { useTheme } from 'next-themes'
import { dashboardToastManager } from '@/components/ui/toast'
import { cn } from '@/lib/utils'

type ToastPlacement = `${'bottom' | 'top'}-${'center' | 'left' | 'right'}`

interface ToasterProps {
  className?: string
  position?: ToastPlacement
  richColors?: boolean
}

function Toaster({
  className,
  position = 'bottom-right',
  richColors: _richColors,
}: ToasterProps) {
  void _richColors
  const { resolvedTheme } = useTheme()
  const theme = resolvedTheme === 'light' ? 'light' : 'dark'

  return (
    <ToastProvider manager={dashboardToastManager}>
      <ToastViewport
        className={cn(
          'toaster [&_.j-toast-card]:border [&_.j-toast-card]:border-border/70 [&_.j-toast-card]:bg-popover [&_.j-toast-card]:text-popover-foreground [&_.j-toast-card]:shadow-[var(--juice-shadow-pop)]',
          className,
        )}
        closeLabel="关闭通知"
        data-testid="juice-toaster"
        data-theme={theme}
        placement={position}
        sound={false}
      />
    </ToastProvider>
  )
}

export { Toaster }
