import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { NotFoundView, RootLayout } from '@/components/layout/RootLayout'
import { AuditLogsPage } from '@/pages/AuditLogsPage'
import { BillingAdminPage } from '@/pages/BillingAdminPage'
import { BillingPage } from '@/pages/BillingPage'
import { ClashRulesPage } from '@/pages/ClashRulesPage'
import { DashboardPage } from '@/pages/DashboardPage'
import { DataBoardPage } from '@/pages/DataBoardPage'
import { LegalPage } from '@/pages/LegalPage'
import { NodeDetailPage } from '@/pages/NodeDetailPage'
import { NodeGroupsPage } from '@/pages/NodeGroupsPage'
import { NodesPage } from '@/pages/NodesPage'
import { PortalPage } from '@/pages/PortalPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { SignInPage } from '@/pages/SignInPage'
import { UsersPage } from '@/pages/UsersPage'

const rootRoute = createRootRoute({ component: RootLayout, notFoundComponent: NotFoundView })

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in',
  component: SignInPage,
})

const termsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/terms',
  component: () => <LegalPage mode="terms" />,
})

const privacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/privacy',
  component: () => <LegalPage mode="privacy" />,
})

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: DashboardPage,
})

const nodesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/nodes',
  component: NodesPage,
})

const nodeDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/nodes/$nodeId',
  component: NodeDetailPage,
})

const nodeGroupsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/node-groups',
  component: NodeGroupsPage,
})

const rulesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/rules',
  component: ClashRulesPage,
})

const usersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/users',
  component: UsersPage,
})

const dataBoardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/data-board',
  component: DataBoardPage,
})

const auditLogsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/audit-logs',
  component: AuditLogsPage,
})

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  validateSearch: (search: Record<string, unknown>) => {
    const section = search.section
    if (section === 'billing' || section === 'mihomo' || section === 'appearance' || section === 'about') {
      return { section } as const
    }
    return {}
  },
  component: SettingsPage,
})

const portalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/portal',
  component: PortalPage,
})

const billingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/billing',
  component: BillingPage,
})

const billingAdminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/billing',
  validateSearch: (search: Record<string, unknown>): { userId?: string; month?: string } => ({
    userId: typeof search.userId === 'string' ? search.userId : undefined,
    month: typeof search.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(search.month) ? search.month : undefined,
  }),
  component: BillingAdminPage,
})

const routeTree = rootRoute.addChildren([
  signInRoute,
  termsRoute,
  privacyRoute,
  dashboardRoute,
  nodesRoute,
  nodeDetailRoute,
  nodeGroupsRoute,
  rulesRoute,
  usersRoute,
  dataBoardRoute,
  auditLogsRoute,
  settingsRoute,
  portalRoute,
  billingRoute,
  billingAdminRoute,
])

export const router = createRouter({
  routeTree,
  defaultNotFoundComponent: NotFoundView,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
