import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { NotFoundView, RootLayout } from '@/components/layout/RootLayout'
import { AuditLogsPage } from '@/pages/AuditLogsPage'
import { BillingAdminPage } from '@/pages/BillingAdminPage'
import { BillingCheckoutPage } from '@/pages/BillingCheckoutPage'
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

const billingCheckoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/billing/$statementId/pay',
  component: BillingCheckoutPage,
})

const billingAdminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/billing',
  validateSearch: (search: Record<string, unknown>): { userId?: string } =>
    typeof search.userId === 'string' ? { userId: search.userId } : {},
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
  billingCheckoutRoute,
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
