import { Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router'
import { Spinner, Surface } from '@tokenroll/juice/primitives'
import { lazy, type ReactNode, Suspense } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { useSession } from '@/lib/session-context'

// 路由级拆包:登录门不再下载 RJSF/AJV 与千行管理表单;进入某页时才加载对应能力。
// React Flow 画布也在 CanvasPage 里懒加载,登录门不含图库。
const WorkspaceShell = lazy(() =>
  import('@/canvas/WorkspaceShell').then(module => ({ default: module.WorkspaceShell })),
)
const LoginPage = lazy(() =>
  import('@/pages/LoginPage').then(module => ({ default: module.LoginPage })),
)
const CanvasPage = lazy(() =>
  import('@/canvas/CanvasPage').then(module => ({ default: module.CanvasPage })),
)
const EventsPage = lazy(() => import('@/pages/EventsPage').then(module => ({ default: module.EventsPage })))
const CollaborationPage = lazy(() => import('@/pages/CollaborationPage').then(module => ({ default: module.CollaborationPage })))
const WorkspacePage = lazy(() => import('@/pages/WorkspacePage').then(module => ({ default: module.WorkspacePage })))
const WorkspaceBuilderPage = lazy(() => import('@/pages/WorkspaceBuilderPage').then(module => ({ default: module.WorkspaceBuilderPage })))
const ToolsPage = lazy(() => import('@/pages/ToolsPage').then(module => ({ default: module.ToolsPage })))
const ToolPage = lazy(() => import('@/pages/ToolPage').then(module => ({ default: module.ToolPage })))

function ToolsIndex() {
  const [params] = useSearchParams()
  return params.has('tool') ? <ToolPage /> : <ToolsPage />
}

const SearchPage = lazy(() =>
  import('@/pages/SearchPage').then(module => ({ default: module.SearchPage })),
)
const DevicesPage = lazy(() =>
  import('@/pages/system/DevicesPage').then(module => ({ default: module.DevicesPage })),
)
const FederationPage = lazy(() =>
  import('@/pages/system/FederationPage').then(module => ({ default: module.FederationPage })),
)
const PluginsPage = lazy(() =>
  import('@/pages/system/PluginsPage').then(module => ({ default: module.PluginsPage })),
)
const RegistryPage = lazy(() =>
  import('@/pages/system/RegistryPage').then(module => ({ default: module.RegistryPage })),
)
const SecretsPage = lazy(() =>
  import('@/pages/system/SecretsPage').then(module => ({ default: module.SecretsPage })),
)
const SkPage = lazy(() =>
  import('@/pages/system/SkPage').then(module => ({ default: module.SkPage })),
)
const StorePage = lazy(() =>
  import('@/pages/system/StorePage').then(module => ({ default: module.StorePage })),
)

const SetupPage = lazy(() => import('@/pages/SetupPage').then(module => ({ default: module.SetupPage })))
const ConfigPage = lazy(() => import('@/pages/system/ConfigPage').then(module => ({ default: module.ConfigPage })))
const StorageBackendsPage = lazy(() => import('@/pages/system/StorageBackendsPage').then(module => ({ default: module.StorageBackendsPage })))

const DeploymentPage = lazy(() => import('@/pages/system/DeploymentPage').then(module => ({ default: module.DeploymentPage })))

const MaintenancePage = lazy(() => import('@/pages/system/MaintenancePage').then(module => ({ default: module.MaintenancePage })))

const KeysPage = lazy(() => import('@/pages/system/KeysPage').then(module => ({ default: module.KeysPage })))

function AppBooting() {
  return (
    <div className="grid h-svh place-items-center bg-background text-foreground">
      <Surface className="flex items-center gap-3 px-4 py-3 font-mono text-xs text-muted-foreground" variant="slab">
        <Spinner size="xs" />
        <span>正在打开工作区</span>
      </Surface>
    </div>
  )
}

function PageLoading() {
  return (
    <div className="workspace-page">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="mt-2.5 h-4 w-80 max-w-full" />
      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        <Skeleton className="h-32 rounded-[16px]" />
        <Skeleton className="h-32 rounded-[16px]" />
      </div>
    </div>
  )
}

function DeferredPage({ children }: { children: ReactNode }) {
  return <Suspense fallback={<PageLoading />}>{children}</Suspense>
}

export default function App() {
  const { conn } = useSession()
  const location = useLocation()
  if (location.pathname === '/setup') return <Suspense fallback={<AppBooting />}><SetupPage /></Suspense>
  if (!conn) {
    return (
      <Suspense fallback={<AppBooting />}>
        <LoginPage />
      </Suspense>
    )
  }
  return (
    <Suspense fallback={<AppBooting />}>
      <Routes>
        <Route element={<WorkspaceShell />}>
          <Route element={<DeferredPage><ToolsIndex /></DeferredPage>} path="tools" />
          <Route element={<DeferredPage><ToolPage /></DeferredPage>} path="tools/*" />
          <Route element={<DeferredPage><CanvasPage /></DeferredPage>} path="canvas" />
          <Route element={<DeferredPage><KeysPage /></DeferredPage>} path="manage/keys" />
          <Route element={<DeferredPage><MaintenancePage /></DeferredPage>} path="manage/maintenance" />
          <Route element={<DeferredPage><EventsPage /></DeferredPage>} path="events" />
          <Route element={<DeferredPage><CollaborationPage /></DeferredPage>} path="collaboration" />
          <Route element={<DeferredPage><WorkspaceBuilderPage /></DeferredPage>} path="workspace" />
          <Route element={<DeferredPage><DeploymentPage /></DeferredPage>} path="manage/deployment" />
          <Route element={<DeferredPage><ConfigPage /></DeferredPage>} path="manage/settings/config" />
          <Route element={<DeferredPage><StorageBackendsPage /></DeferredPage>} path="manage/storage" />
          <Route
            element={(
              <DeferredPage>
                <StorePage />
              </DeferredPage>
            )}
            path="manage/store"
          />
          <Route
            element={(
              <DeferredPage>
                <SearchPage />
              </DeferredPage>
            )}
            path="search"
          />
          <Route
            element={(
              <DeferredPage>
                <WorkspacePage />
              </DeferredPage>
            )}
            index
          />
          <Route
            element={(
              <DeferredPage>
                <CanvasPage />
              </DeferredPage>
            )}
            path="nodes/*"
          />
          <Route
            element={(
              <DeferredPage>
                <SkPage />
              </DeferredPage>
            )}
            path="manage/sk"
          />
          <Route
            element={(
              <DeferredPage>
                <SecretsPage />
              </DeferredPage>
            )}
            path="manage/secrets"
          />
          <Route
            element={(
              <DeferredPage>
                <RegistryPage />
              </DeferredPage>
            )}
            path="manage/registry"
          />
          <Route
            element={(
              <DeferredPage>
                <DevicesPage />
              </DeferredPage>
            )}
            path="manage/devices"
          />
          <Route
            element={(
              <DeferredPage>
                <PluginsPage />
              </DeferredPage>
            )}
            path="manage/plugins"
          />
          <Route
            element={(
              <DeferredPage>
                <FederationPage />
              </DeferredPage>
            )}
            path="manage/federation"
          />
          <Route element={<Navigate replace to="/" />} path="*" />
        </Route>
      </Routes>
    </Suspense>
  )
}
