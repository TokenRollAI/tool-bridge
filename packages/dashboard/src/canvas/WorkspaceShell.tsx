import { ChevronDown, Copy, LogOut, type LucideIcon, Moon, Settings, ShieldCheck, Sun, X } from 'lucide-react'
import { AppHeader, AppShell, Sidebar, useAppShell } from '@tokenroll/juice/primitives'
import { Link, Outlet, useLocation, useNavigate } from 'react-router'
import { useEffect, useRef, useState } from 'react'
import { useTheme } from 'next-themes'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ACCESS_LINKS, currentPage, type ManageLink, RESOURCE_LINKS, SETTINGS_LINKS, WORKSPACE_LINKS } from '@/components/layout/navigation'
import { useAgentWindow } from '@/components/collaboration/agent-window-context'
import { AgentWindowProvider } from '@/components/collaboration/AgentWindow'
import { AddToolWizard } from '@/components/add-tool/AddToolWizard'
import { CommandPalette } from '@/components/CommandPalette'
import { useSession } from '@/lib/session-context'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toast'
import { useHealthz } from '@/lib/queries'
import { cn } from '@/lib/utils'

const activeDialog = ':is([role="dialog"], [role="alertdialog"]):not([aria-hidden="true"]):not([inert])'
const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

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
        <Button aria-label="连接档案" className="tb-profile max-w-44 gap-2" size="sm" title={`${active?.name} · ${status}`} variant="ghost">
          <span
            aria-label={status}
            className={cn(
              'size-2 shrink-0 rounded-full ring-2 ring-background',
              health.isError ? 'bg-destructive' : health.data?.healthy ? 'bg-ok' : 'bg-muted-foreground',
            )}
            role="img"
            title={status}
          />
          <span className="truncate font-mono text-[13px]">{active?.name ?? '连接档案'}</span>
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-68 rounded-lg">
        <DropdownMenuLabel>
          <div className="flex items-center justify-between gap-2">
            <span className="text-foreground">当前连接</span>
            <span className={cn('text-xs font-medium', health.isError ? 'text-destructive' : health.data?.healthy ? 'text-ok' : 'text-muted-foreground')}>
              {health.isError ? '离线' : health.data?.healthy ? '在线' : '检查中'}
            </span>
          </div>
          <span className="mt-1 block truncate font-mono text-xs font-normal text-muted-foreground">{gatewayUrl}</span>
        </DropdownMenuLabel>
        <DropdownMenuItem onClick={() => void copyGatewayUrl()}>
          <Copy className="size-3.5 text-muted-foreground" />
          <span>复制网关地址</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {profiles.map(profile => (
          <DropdownMenuItem
            disabled={profile.id === active?.id}
            key={profile.id}
            onClick={() => beforeChangingIdentity(() => {
              switchTo(profile.name)
              navigate('/')
            })}
          >
            <span className="truncate font-mono text-xs">{profile.name}</span>
            {profile.id === active?.id && <span className="ml-auto text-xs text-muted-foreground">当前</span>}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => beforeChangingIdentity(logout)} variant="destructive">
          <LogOut />
          退出登录
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SidebarNavLink({ item }: { item: ManageLink }) {
  const location = useLocation()
  const { icon: Icon, label, to } = item
  const active = currentPage(location.pathname) === item
  return (
    <Sidebar.Item
      active={active}
      asChild
      icon={<Icon className={cn('size-4', active && 'text-signal')} strokeWidth={1.75} />}
      label={label}
    >
      <Link to={to}>{label}</Link>
    </Sidebar.Item>
  )
}

function ManagementGroup({ label, links, icon: Icon }: {
  icon: LucideIcon
  label: string
  links: readonly ManageLink[]
}) {
  const { pathname } = useLocation()
  const current = currentPage(pathname)
  const selected = current && links.includes(current) ? current : undefined
  const [open, setOpen] = useState(Boolean(selected))

  useEffect(() => {
    if (selected) setOpen(true)
  }, [selected])

  return (
    <Sidebar.CollapsibleGroup
      className={selected ? 'tb-current-group' : undefined}
      icon={<Icon className="size-4" strokeWidth={1.75} />}
      label={label}
      onOpenChange={setOpen}
      open={open}
    >
      {links.map(item => <SidebarNavLink item={item} key={item.to} />)}
    </Sidebar.CollapsibleGroup>
  )
}

function ShellSidebarContent() {
  const shell = useAppShell()
  return (
    <Sidebar.Root className="tb-nav">
      <Sidebar.Header>
        <Link
          aria-label="Tool Bridge 工作台"
          className="tb-brand flex min-w-0 items-center gap-2.5 rounded-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          onClick={() => shell?.setMobileOpen(false)}
          to="/"
        >
          <img alt="" className="size-6 shrink-0 dark:invert" src="/ui/icon-light.png" />
          <span className="truncate [.j-sidebar[data-collapsed=true]_&]:hidden">Tool Bridge</span>
        </Link>
        <Button
          aria-label="关闭导航菜单"
          className="lg:hidden"
          onClick={() => shell?.setMobileOpen(false)}
          size="icon"
          variant="ghost"
        >
          <X />
        </Button>
      </Sidebar.Header>
      <Sidebar.Content ariaLabel="工作区导航">
        <Sidebar.Group aria-label="日常工作">
          {WORKSPACE_LINKS.map(item => <SidebarNavLink item={item} key={item.to} />)}
        </Sidebar.Group>
        <Sidebar.Group aria-label="资源">
          <Sidebar.GroupLabel>资源</Sidebar.GroupLabel>
          {RESOURCE_LINKS.map(item => <SidebarNavLink item={item} key={item.to} />)}
        </Sidebar.Group>
        <Sidebar.Group aria-label="管理">
          <Sidebar.Separator />
          <ManagementGroup icon={ShieldCheck} label="接入与授权" links={ACCESS_LINKS} />
          <ManagementGroup icon={Settings} label="实例管理" links={SETTINGS_LINKS} />
        </Sidebar.Group>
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
  const { active, revision, logout } = useSession()
  const { beforeChangingIdentity } = useAgentWindow()
  const page = currentPage(location.pathname)

  useEffect(() => {
    document.title = `${page?.label ?? '工作台'} · Tool Bridge`
  }, [page])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !addOpen && (!document.querySelector(activeDialog) || paletteOpen)) {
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
      sidebarWidth={216}
    >
      <AppShell.Sidebar
        mobileDescription="切换工作页面、浏览资源或管理网关"
        mobileTitle="Tool Bridge 导航"
      >
        <ShellSidebarContent />
      </AppShell.Sidebar>

      <AppShell.Body>
        <AppShell.Header>
          <AppHeader.Root className="tb-toolbar">
            <AppHeader.Left className="min-w-0 flex-1">
              <AppHeader.MobileTrigger label="打开导航菜单" />
              <AppHeader.Brand className="tb-brand lg:hidden" title="Tool Bridge" />
              <AppHeader.SearchTrigger
                aria-keyshortcuts="Meta+K Control+K"
                aria-label="搜索工具、设备或操作"
                className="tb-quick-search"
                onClick={() => setPaletteOpen(true)}
                placeholder="搜索命令、页面或操作"
                ref={paletteTrigger}
                shortcut={isMac ? '⌘K' : 'Ctrl K'}
              />
            </AppHeader.Left>
            <AppHeader.Right>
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

      <AddToolWizard onOpenChange={setAddOpen} open={addOpen} trigger={null} />
      <CommandPalette
        key={`${active?.id}:${revision}`}
        onAddTool={() => setAddOpen(true)}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // 退出动画期间面板仍在 DOM 中，等焦点锁释放并跳过新打开的向导或确认框。
          requestAnimationFrame(() => {
            if (!document.querySelector(activeDialog)) paletteTrigger.current?.focus({ preventScroll: true })
          })
        }}
        onLogout={() => beforeChangingIdentity(logout)}
        onOpenChange={setPaletteOpen}
        open={paletteOpen}
      />
    </AppShell.Root>
  )
}

export function WorkspaceShell() {
  return <AgentWindowProvider><WorkspaceContent /></AgentWindowProvider>
}
