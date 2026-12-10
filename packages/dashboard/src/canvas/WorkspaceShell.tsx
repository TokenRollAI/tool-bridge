import { ChevronDown, Menu, Moon, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, Sun } from 'lucide-react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { useEffect, useRef, useState } from 'react'
import { Kbd } from '@tokenroll/juice/primitives'
import { useTheme } from 'next-themes'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { type ManageLink, RESOURCE_LINKS, SETTINGS_LINKS, WORKSPACE_LINKS } from '@/components/layout/navigation'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { AddToolWizard } from '@/components/add-tool/AddToolWizard'
import { CommandPalette } from '@/components/CommandPalette'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { useHealthz } from '@/lib/queries'
import { cn } from '@/lib/utils'

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

function ConnectionMenu() {
  const { active, profiles, switchTo, logout } = useSession()
  const navigate = useNavigate()
  const health = useHealthz()
  const status = health.isError ? '网关不可达' : health.data?.healthy ? '网关运行正常' : '正在检查网关'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button aria-label="连接档案" className="max-w-44 gap-2" size="sm" variant="ghost">
          <span
            aria-label={status}
            className={cn(
              'size-2 shrink-0 rounded-full ring-2 ring-background',
              health.isError ? 'bg-destructive' : health.data?.healthy ? 'bg-ok' : 'bg-muted-foreground',
            )}
            role="img"
            title={status}
          />
          <span className="hidden truncate font-mono text-xs sm:inline">{active?.name ?? '连接档案'}</span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>
          <span className="text-foreground">当前连接</span>
          <span className="mt-1 block truncate font-mono text-[11px] font-normal text-muted-foreground">{active?.baseUrl || window.location.origin}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {profiles.map(profile => (
          <DropdownMenuItem
            key={profile.id}
            onClick={() => {
              switchTo(profile.name)
              navigate('/')
            }}
          >
            <span className="truncate font-mono text-xs">{profile.name}</span>
            {profile.id === active?.id && <span className="ml-auto rounded-full bg-signal-soft px-2 py-0.5 text-[10px] font-medium text-signal">当前</span>}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={logout} variant="destructive">退出登录</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function RailLink({ item, collapsed }: { collapsed: boolean, item: ManageLink }) {
  const location = useLocation()
  const { icon: Icon, label, to } = item
  const related = (to === '/tools' && location.pathname === '/search') || (to === '/canvas' && location.pathname.startsWith('/nodes/'))
  const link = (
    <NavLink
      aria-label={label}
      className={({ isActive }) => {
        const active = isActive || related
        return cn(
          'group/rail relative flex min-h-11 touch-manipulation items-center gap-2.5 rounded-[10px] px-2.5 text-[13px] font-medium text-muted-foreground transition-[background-color,color,box-shadow] lg:min-h-[34px] hover:bg-[var(--juice-w6)] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
          active && 'bg-card text-foreground shadow-[var(--juice-shadow-pill)]',
          collapsed && 'justify-center px-0',
        )
      }}
      end={to === '/'}
      to={to}
    >
      {({ isActive }) => {
        const active = isActive || related
        return (
          <>
            {active && !collapsed && (
              <span aria-hidden="true" className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full bg-signal" />
            )}
            <Icon className={cn('size-4 shrink-0 transition-colors', active ? 'text-signal' : 'text-muted-foreground group-hover/rail:text-foreground')} strokeWidth={1.75} />
            {!collapsed && <span className="truncate">{label}</span>}
          </>
        )
      }}
    </NavLink>
  )
  return collapsed
    ? (
        <Tooltip>
          <TooltipTrigger asChild>{link}</TooltipTrigger>
          <TooltipContent side="right">{label}</TooltipContent>
        </Tooltip>
      )
    : link
}

function Navigation({ collapsed }: { collapsed: boolean }) {
  const location = useLocation()
  const inSettings = SETTINGS_LINKS.some(item => item.to === location.pathname)
  const [settingsOpen, setSettingsOpen] = useState(inSettings)
  useEffect(() => {
    if (inSettings) setSettingsOpen(true)
  }, [inSettings])
  return (
    <TooltipProvider delayDuration={200}>
      <nav aria-label="工作区导航" className="flex flex-col gap-0.5 px-2.5 py-3">
        {WORKSPACE_LINKS.map(item => <RailLink collapsed={collapsed} item={item} key={item.to} />)}
        <div className="my-3 h-px bg-border/80" />
        {!collapsed && <p className="mb-1.5 px-2.5 text-[11px] font-medium text-ink-3">资源管理</p>}
        {RESOURCE_LINKS.map(item => <RailLink collapsed={collapsed} item={item} key={item.to} />)}
        <div className="my-3 h-px bg-border/80" />
        {collapsed
          ? <RailLink collapsed item={SETTINGS_LINKS[0]!} />
          : (
              <>
                <button
                  aria-controls="workspace-settings"
                  aria-expanded={settingsOpen}
                  className="flex min-h-11 touch-manipulation items-center gap-2.5 rounded-[10px] px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-[var(--juice-w6)] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:min-h-[34px]"
                  onClick={() => setSettingsOpen(value => !value)}
                  type="button"
                >
                  <Settings className="size-4 shrink-0" strokeWidth={1.75} />
                  <span>实例管理</span>
                  <ChevronDown className={cn('ml-auto size-3.5 transition-transform duration-150', settingsOpen && 'rotate-180')} />
                </button>
                <div className="mt-0.5 flex flex-col gap-0.5" hidden={!settingsOpen} id="workspace-settings">
                  {SETTINGS_LINKS.map(item => <RailLink collapsed={false} item={item} key={item.to} />)}
                </div>
              </>
            )}
      </nav>
    </TooltipProvider>
  )
}

export function WorkspaceShell() {
  const navigationTrigger = useRef<HTMLButtonElement>(null)
  const paletteTrigger = useRef<HTMLButtonElement>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [railCollapsed, setRailCollapsed] = useState(false)
  const [mobileRailOpen, setMobileRailOpen] = useState(false)
  const { resolvedTheme, setTheme } = useTheme()
  const location = useLocation()
  const { active, revision } = useSession()

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !addOpen && (!document.querySelector('[role=dialog]') || paletteOpen)) {
        event.preventDefault()
        setMobileRailOpen(false)
        setPaletteOpen(open => !open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [addOpen, paletteOpen])
  useEffect(() => {
    setMobileRailOpen(false)
  }, [location.pathname, location.search])
  useEffect(() => {
    setPaletteOpen(false)
    setAddOpen(false)
  }, [revision])

  return (
    <div className="flex h-svh overflow-hidden bg-background">
      <aside className={cn('hidden shrink-0 flex-col border-r border-border/80 bg-panel transition-[width] duration-200 lg:flex', railCollapsed ? 'w-[58px]' : 'w-[224px]')}>
        <NavLink
          aria-label="Tool Bridge 工作台"
          className={cn(
            'flex h-[52px] shrink-0 items-center gap-2.5 border-b border-border/60 px-3.5 transition-colors hover:bg-[var(--juice-w4)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            railCollapsed && 'justify-center px-0',
          )}
          to="/"
        >
          <img alt="" className="size-6 shrink-0 dark:invert" src="/ui/icon-light.png" />
          {!railCollapsed && <span className="truncate text-sm font-semibold tracking-tight text-foreground">Tool Bridge</span>}
        </NavLink>
        <div className="min-h-0 flex-1 overflow-y-auto"><Navigation collapsed={railCollapsed} /></div>
        <button
          aria-label={railCollapsed ? '展开侧栏' : '收起侧栏'}
          className={cn(
            'flex h-11 shrink-0 touch-manipulation items-center gap-2.5 border-t border-border/70 px-4 text-xs font-medium text-muted-foreground transition-colors hover:bg-[var(--juice-w4)] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            railCollapsed && 'justify-center px-0',
          )}
          onClick={() => setRailCollapsed(value => !value)}
          type="button"
        >
          {railCollapsed
            ? <PanelLeftOpen className="size-4" />
            : (
                <>
                  <PanelLeftClose className="size-4" />
                  <span>收起侧栏</span>
                </>
              )}
        </button>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-[52px] shrink-0 items-center gap-2 border-b border-border/80 bg-background/90 px-3 backdrop-blur-sm sm:gap-2.5 sm:px-6">
          <Button aria-label="打开导航" className="lg:hidden" onClick={() => setMobileRailOpen(true)} ref={navigationTrigger} size="icon-sm" variant="ghost"><Menu /></Button>
          <button
            aria-label="搜索工具、设备或操作"
            className="mr-auto flex h-9 min-w-0 flex-1 touch-manipulation items-center gap-2.5 rounded-[10px] border border-border/75 bg-[var(--juice-w4)] px-3 text-sm text-muted-foreground shadow-[var(--juice-well-inset)] transition-[background-color,border-color,color] hover:border-edge-strong hover:bg-[var(--juice-w6)] hover:text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 focus-visible:outline-none sm:max-w-[360px]"
            onClick={() => setPaletteOpen(true)}
            ref={paletteTrigger}
            type="button"
          >
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate text-left text-[13px]">搜索工具、设备或操作…</span>
            <Kbd className="ml-auto hidden md:inline-flex">{isMac ? '⌘ K' : 'Ctrl K'}</Kbd>
          </button>
          <AddToolWizard
            key={`${active?.id}:${revision}:add`}
            onOpenChange={setAddOpen}
            open={addOpen}
            trigger={(
              <Button aria-label="添加工具" size="sm" variant="secondary">
                <Plus />
                <span className="hidden sm:inline">添加工具</span>
              </Button>
            )}
          />
          <Button aria-label="切换主题" onClick={() => setTheme(resolvedTheme === 'light' ? 'dark' : 'light')} size="icon-sm" variant="ghost">{resolvedTheme === 'light' ? <Moon /> : <Sun />}</Button>
          <ConnectionMenu />
        </header>
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto" key={`${active?.id}:${active?.baseUrl}:${revision}`}><Outlet /></main>
      </div>
      <Dialog onOpenChange={setMobileRailOpen} open={mobileRailOpen}>
        <DialogContent
          className="inset-y-0 left-0 flex h-auto max-h-none w-64 max-w-[85vw] translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-y-0 border-l-0 bg-panel p-0 sm:max-w-64"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            navigationTrigger.current?.focus()
          }}
        >
          <DialogHeader className="shrink-0 border-b border-border/80 px-4 py-3.5 text-left">
            <DialogTitle className="flex items-center gap-2.5 text-sm">
              <img alt="" className="size-5 shrink-0 dark:invert" src="/ui/icon-light.png" />
              Tool Bridge
            </DialogTitle>
            <DialogDescription className="sr-only">工作区与管理页面导航</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto"><Navigation collapsed={false} /></div>
        </DialogContent>
      </Dialog>
      <CommandPalette
        key={`${active?.id}:${revision}`}
        onAddTool={() => setAddOpen(true)}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (!addOpen) paletteTrigger.current?.focus()
        }}
        onOpenChange={setPaletteOpen}
        open={paletteOpen}
      />
    </div>
  )
}
