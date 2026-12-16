import {
  Blocks, Boxes, Cpu, Database, FolderKanban, GitBranch, Globe, HardDrive, KeySquare,
  LayoutDashboard, type LucideIcon, Plug2, Radio, Rocket, Search, Server, Settings,
  ShieldEllipsis, UsersRound,
} from 'lucide-react'

export interface ManageLink {
  icon: LucideIcon
  label: string
  shortLabel: string
  to: string
}

export const WORKSPACE_LINKS: readonly ManageLink[] = [
  { to: '/', label: '工作台', shortLabel: '工作台', icon: LayoutDashboard },
  { to: '/collaboration', label: '协作', shortLabel: '协作', icon: UsersRound },
  { to: '/workspace', label: '工作空间', shortLabel: '工作空间', icon: FolderKanban },
]

export const RESOURCE_LINKS: readonly ManageLink[] = [
  { to: '/search', label: '资源搜索', shortLabel: '搜索', icon: Search },
  { to: '/tools', label: '工具', shortLabel: '工具', icon: Blocks },
  { to: '/manage/devices', label: '设备', shortLabel: '设备', icon: Cpu },
  { to: '/manage/store', label: '文件存储', shortLabel: '文件', icon: HardDrive },
  { to: '/canvas', label: '能力树', shortLabel: '能力树', icon: GitBranch },
  { to: '/events', label: '事件', shortLabel: '事件', icon: Radio },
]

export const ACCESS_LINKS: readonly ManageLink[] = [
  { to: '/manage/registry', label: '工具连接', shortLabel: '连接', icon: Boxes },
  { to: '/manage/plugins', label: '插件', shortLabel: '插件', icon: Plug2 },
  { to: '/manage/federation', label: '联邦连接', shortLabel: '联邦', icon: Globe },
  { to: '/manage/secrets', label: '服务凭证', shortLabel: '凭证', icon: ShieldEllipsis },
  { to: '/manage/sk', label: '访问密钥', shortLabel: '密钥', icon: KeySquare },
]

export const SETTINGS_LINKS: readonly ManageLink[] = [
  { to: '/manage/settings/config', label: '实例设置', shortLabel: '设置', icon: Settings },
  { to: '/manage/deployment', label: '应用部署', shortLabel: '部署', icon: Rocket },
  { to: '/manage/maintenance', label: '数据库维护', shortLabel: '维护', icon: Database },
  { to: '/manage/keys', label: '实例密钥', shortLabel: '根密钥', icon: KeySquare },
  { to: '/manage/storage', label: '存储后端', shortLabel: '后端', icon: Server },
]

export const NAV_LINKS = [...WORKSPACE_LINKS, ...RESOURCE_LINKS, ...ACCESS_LINKS, ...SETTINGS_LINKS]

export function currentPage(pathname: string) {
  const path = pathname === '/nodes' || pathname.startsWith('/nodes/') ? '/canvas' : pathname
  return NAV_LINKS.find(link => path === link.to || path.startsWith(`${link.to}/`))
}
