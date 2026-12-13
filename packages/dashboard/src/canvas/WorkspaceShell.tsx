import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { ChevronDown, Copy, Moon, Plus, Settings, Sun } from 'lucide-react'
import { AppHeader, AppShell, Sidebar } from '@tokenroll/juice/primitives'
import { useEffect, useRef, useState } from 'react'
import { useTheme } from 'next-themes'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { type ManageLink, RESOURCE_LINKS, SETTINGS_LINKS, WORKSPACE_LINKS } from '@/components/layout/navigation'
import { useAgentWindow } from '@/components/collaboration/agent-window-context'
import { AgentWindowProvider } from '@/components/collaboration/AgentWindow'
import { AddToolWizard } from '@/components/add-tool/AddToolWizard'
import { CommandPalette } from '@/components/CommandPalette'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import { useHealthz } from '@/lib/queries'
import { cn } from '@/lib/utils'

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

function isLinkActive(pathname: string, to: string): boolean {
  if (to === '/') return pathname === '/'
  if (to === '/tools') return pathname === '/tools' || pathname.startsWith('/tools/') || pathname === '/search'
  if (to === '/canvas') return pathname === '/canvas' || pathname.startsWith('/nodes/')
  return pathname === to || pathname.startsWith(`${to}/`)
}

function ConnectionMenu() {
  const { active, profiles, switchTo, logout } = useSession()
  const { beforeChangingIdentity } = useAgentWindow()
  const navigate = useNavigate()
  const health = useHealthz()
  const status = health.isError ? '网关不可达' : health.data?.healthy ? '网关运行正常' : '正在检查网关'
  const gatewayUrl = active?.baseUrl || window.location.origin

  async function copyGatewayUrl() {
    try {
      await navigator.clipboard.writeText(gatewayUrl)
      toast.success('已复制网关地址')
    } catch {
      toast.error('无法访问剪贴板')
    }
  }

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
          <div className="flex items-center justify-between gap-2">
            <span className="text-foreground">当前连接</span>
            <span className={cn('text-[11px] font-medium', health.isError ? 'text-destructive' : health.data?.healthy ? 'text-ok' : 'text-muted-foreground')}>
              {health.isError ? '离线' : health.data?.healthy ? '在线' : '检查中'}
            </span>
          </div>
          <span className="mt-1 block truncate font-mono text-[11px] font-normal text-muted-foreground">{gatewayUrl}</span>
        </DropdownMenuLabel>
        <DropdownMenuItem onClick={() => void copyGatewayUrl()}>
          <Copy className="size-3.5 text-muted-foreground" />
          <span>复制网关地址</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {profiles.map(profile => (
          <DropdownMenuItem
            key={profile.id}
            onClick={() => beforeChangingIdentity(() => {
              switchTo(profile.name)
              navigate('/')
            })}
          >
            <span className="truncate font-mono text-xs">{profile.name}</span>
            {profile.id === active?.id && <span className="ml-auto rounded-full bg-signal-soft px-2 py-0.5 text-[10px] font-medium text-signal">当前</span>}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => beforeChangingIdentity(logout)} variant="destructive">退出登录</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SidebarNavLink({ item }: { item: ManageLink }) {
  const location = useLocation()
  const { icon: Icon, label, to } = item
  const active = isLinkActive(location.pathname, to)
  return (
    <Sidebar.Item
      active={active}
      asChild
      icon={<Icon className={cn('size-4', active && 'text-signal')} strokeWidth={1.75} />}
      label={label}
    >
      <NavLink end={to === '/'} to={to}>{label}</NavLink>
    </Sidebar.Item>
  )
}

function ShellSidebarContent() {
  const location = useLocation()
  const inSettings = SETTINGS_LINKS.some(item => item.to === location.pathname)
  const [settingsOpen, setSettingsOpen] = useState(inSettings)

  useEffect(() => {
    if (inSettings) setSettingsOpen(true)
  }, [inSettings])

  return (
    <Sidebar.Root>
      <Sidebar.Header>
        <Link
          aria-label="Tool Bridge 工作台"
          className="flex min-w-0 items-center gap-2.5 rounded-[8px] px-1 py-1 text-foreground transition-colors hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          to="/"
        >
          <img alt="" className="size-6 shrink-0 dark:invert" src="/ui/icon-light.png" />
          <span className="truncate text-sm font-semibold tracking-tight [.j-sidebar[data-collapsed=true]_&]:hidden">
            Tool Bridge
          </span>
        </Link>
      </Sidebar.Header>

      <Sidebar.Content ariaLabel="工作区导航">
        <Sidebar.Group>
          {WORKSPACE_LINKS.map(item => <SidebarNavLink item={item} key={item.to} />)}
        </Sidebar.Group>

        <Sidebar.Separator />

        <Sidebar.Group>
          <Sidebar.GroupLabel>资源管理</Sidebar.GroupLabel>
          {RESOURCE_LINKS.map(item => <SidebarNavLink item={item} key={item.to} />)}
        </Sidebar.Group>

        <Sidebar.Separator />

        <Sidebar.CollapsibleGroup
          collapsedSlot={<SidebarNavLink item={SETTINGS_LINKS[0]!} />}
          icon={<Settings className="size-4" strokeWidth={1.75} />}
          label="实例管理"
          onOpenChange={setSettingsOpen}
          open={settingsOpen}
        >
          {SETTINGS_LINKS.map(item => <SidebarNavLink item={item} key={item.to} />)}
        </Sidebar.CollapsibleGroup>
      </Sidebar.Content>

      <Sidebar.Footer>
        <Sidebar.CollapseTrigger collapseLabel="收起侧栏" expandLabel="展开侧栏" />
      </Sidebar.Footer>
    </Sidebar.Root>
  )
}

function WorkspaceContent() {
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
    <AppShell.Root
      collapsed={railCollapsed}
      collapsedWidth={64}
      mobileOpen={mobileRailOpen}
      onCollapsedChange={setRailCollapsed}
      onMobileOpenChange={setMobileRailOpen}
      sidebarWidth={228}
    >
      <AppShell.Sidebar
        mobileDescription="切换工作区、资源管理与实例设置"
        mobileTitle="Tool Bridge 导航"
      >
        <ShellSidebarContent />
      </AppShell.Sidebar>

      <AppShell.Body>
        <AppShell.Header>
          <AppHeader.Root>
            <AppHeader.Left className="min-w-0 flex-1">
              <AppHeader.MobileTrigger label="打开导航菜单" />
              <AppHeader.SearchTrigger
                aria-label="搜索工具、设备或操作"
                className="w-full max-w-[340px]"
                onClick={() => setPaletteOpen(true)}
                placeholder="搜索工具、设备或操作…"
                ref={paletteTrigger}
                shortcut={isMac ? '⌘K' : 'Ctrl K'}
              />
            </AppHeader.Left>
            <AppHeader.Right>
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
              <Button
                aria-label="切换主题"
                onClick={() => setTheme(resolvedTheme === 'light' ? 'dark' : 'light')}
                size="icon-sm"
                variant="ghost"
              >
                {resolvedTheme === 'light' ? <Moon /> : <Sun />}
              </Button>
              <ConnectionMenu />
            </AppHeader.Right>
          </AppHeader.Root>
        </AppShell.Header>

        <AppShell.Main key={`${active?.id}:${active?.baseUrl}:${revision}`}>
          <Outlet />
        </AppShell.Main>
      </AppShell.Body>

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
    </AppShell.Root>
  )
}

export function WorkspaceShell() {
  return <AgentWindowProvider><WorkspaceContent /></AgentWindowProvider>
}
