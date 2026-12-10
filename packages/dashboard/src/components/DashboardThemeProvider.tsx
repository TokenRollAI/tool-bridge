import { JuiceProvider } from '@tokenroll/juice/primitives'
import { ThemeProvider, useTheme } from 'next-themes'
import { type ReactNode, useEffect } from 'react'

function JuiceThemeBridge({ children }: { children: ReactNode }) {
  const { resolvedTheme } = useTheme()
  const juiceTheme = resolvedTheme === 'light' ? 'light' : 'dark'

  useEffect(() => {
    document.documentElement.dataset.theme = juiceTheme
  }, [juiceTheme])

  return (
    <JuiceProvider defaultSound={false} fill="slab" theme={juiceTheme}>
      {children}
    </JuiceProvider>
  )
}

/** Dashboard 唯一主题存储与 DOM class 写入边界，并同步 JuiceProvider 主题上下文。 */
export function DashboardThemeProvider({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="dark"
      enableSystem={false}
      scriptProps={{ 'data-cfasync': 'false' }}
      storageKey="tb.theme"
    >
      <JuiceThemeBridge>{children}</JuiceThemeBridge>
    </ThemeProvider>
  )
}
