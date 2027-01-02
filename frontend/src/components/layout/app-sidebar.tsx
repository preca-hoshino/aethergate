import { Link } from '@tanstack/react-router'
import {
  Activity,
  Boxes,
  FileText,
  LayoutDashboard,
  LineChart,
  ReceiptText,
  Route,
  Server,
  Settings,
  Users,
  WalletCards,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useAppStore } from '@/stores/use-app-store'
import type { AuthUser } from '@/types/api'
import { BrandLogo } from '@/components/brand-logo'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@/components/ui/sidebar'
import { NavGroup, type NavItemConfig } from '@/components/layout/nav-group'
import { NavUser } from '@/components/layout/nav-user'

interface AppSidebarProps {
  user: AuthUser
}

export function AppSidebar({ user }: AppSidebarProps) {
  const { t } = useTranslation()
  const variant = useAppStore((s) => s.sidebarVariant)
  const collapsible = useAppStore((s) => s.sidebarCollapsible)

  const isAdmin = user.role === 'admin'

  const portalItems: ReadonlyArray<NavItemConfig> = [
    { title: t('nav.myPortal'), to: '/portal', icon: Activity },
    { title: t('nav.dataBoard'), to: '/data-board', icon: LineChart },
    { title: t('nav.billing'), to: '/billing', icon: ReceiptText },
  ]

  const consoleItems: ReadonlyArray<NavItemConfig> = [
    { title: t('nav.overview'), to: '/', icon: LayoutDashboard },
    { title: t('nav.nodes'), to: '/nodes', icon: Server },
    { title: t('nav.nodeGroups'), to: '/node-groups', icon: Boxes },
    { title: t('nav.rules'), to: '/rules', icon: Route },
    { title: t('nav.users'), to: '/users', icon: Users },
    { title: t('nav.billingAdmin'), to: '/admin/billing', icon: WalletCards },
  ]

  const systemItems: ReadonlyArray<NavItemConfig> = [
    { title: t('nav.auditLogs'), to: '/audit-logs', icon: FileText },
    { title: t('nav.settings'), to: '/settings', icon: Settings },
  ]

  return (
    <Sidebar variant={variant} collapsible={collapsible}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to={isAdmin ? '/' : '/portal'}>
                <div className="flex aspect-square size-8 shrink-0 items-center justify-center">
                  <BrandLogo className="text-sidebar-foreground size-7" />
                </div>
                <div className="grid flex-1 text-start text-sm leading-tight">
                  <span className="truncate font-semibold">{t('brand.name')}</span>
                  <span className="text-muted-foreground truncate text-xs">{t('brand.subtitle')}</span>
                </div>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <NavGroup items={portalItems} />
        {isAdmin && (
          <>
            <NavGroup title={t('nav.generalGroup')} items={consoleItems} />
            <NavGroup title={t('nav.otherGroup')} items={systemItems} />
          </>
        )}
      </SidebarContent>

      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
