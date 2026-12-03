import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { AuthUser } from '@/types/api'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { GithubLink } from '@/components/github-link'
import { LanguageSwitch } from '@/components/language-switch'
import { AppSidebar } from '@/components/layout/app-sidebar'
import { CommandMenu } from '@/components/layout/CommandMenu'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { Search } from '@/components/search'
import { ThemeSwitch } from '@/components/theme-switch'

interface AdminShellProps {
  user: AuthUser
  children: ReactNode
}

export function AdminShell({ user, children }: AdminShellProps) {
  return (
    <SidebarProvider>
      <CommandMenu role={user.role} />
      <AppSidebar user={user} />
      <SidebarInset
        className={cn(
          '@container/content',
          'has-data-[layout=fixed]:h-svh',
          'peer-data-[variant=inset]:has-data-[layout=fixed]:h-[calc(100svh-(var(--spacing)*4))]',
        )}
      >
        <Header fixed>
          <Search />

          <div className="ms-auto flex items-center gap-1">
            <GithubLink />
            <LanguageSwitch />
            <ThemeSwitch />
            <div className="ms-1">
              <ProfileDropdown user={user} />
            </div>
          </div>
        </Header>

        <Main>{children}</Main>
      </SidebarInset>
    </SidebarProvider>
  )
}
