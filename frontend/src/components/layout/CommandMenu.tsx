import { useCallback, useEffect } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  Activity,
  Boxes,
  CreditCard,
  FileText,
  Languages,
  LayoutDashboard,
  LineChart,
  Moon,
  ReceiptText,
  Route,
  Server,
  Settings,
  Sun,
  Users,
  WalletCards,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { setAppLocale } from '@/i18n'
import { useAppStore } from '@/stores/use-app-store'
import type { AuthUser } from '@/types/api'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import { ScrollArea } from '@/components/ui/scroll-area'

interface CommandMenuProps {
  role?: AuthUser['role']
}

export function CommandMenu({ role = 'admin' }: CommandMenuProps) {
  const { t } = useTranslation()
  const open = useAppStore((s) => s.commandOpen)
  const setOpen = useAppStore((s) => s.setCommandOpen)
  const setTheme = useAppStore((s) => s.setTheme)
  const navigate = useNavigate()

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(!open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, setOpen])

  const runCommand = useCallback(
    (action: () => void) => {
      setOpen(false)
      action()
    },
    [setOpen],
  )

  const navCommands =
    role === 'admin'
      ? [
          { label: t('command.items.portal'), to: '/portal', icon: Activity },
          { label: t('command.items.dataBoard'), to: '/data-board', icon: LineChart },
          { label: t('nav.billing'), to: '/billing', icon: ReceiptText },
          { label: t('command.items.overview'), to: '/', icon: LayoutDashboard },
          { label: t('command.items.nodes'), to: '/nodes', icon: Server },
          { label: t('command.items.nodeGroups'), to: '/node-groups', icon: Boxes },
          { label: t('command.items.rules'), to: '/rules', icon: Route },
          { label: t('command.items.users'), to: '/users', icon: Users },
          { label: t('nav.billingAdmin'), to: '/admin/billing', icon: WalletCards },
          { label: t('command.items.auditLogs'), to: '/audit-logs', icon: FileText },
          { label: t('command.items.settings'), to: '/settings', icon: Settings },
        ]
      : [
          { label: t('command.items.portal'), to: '/portal', icon: Activity },
          { label: t('command.items.dataBoard'), to: '/data-board', icon: LineChart },
          { label: t('nav.billing'), to: '/billing', icon: ReceiptText },
        ]

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title={t('command.dialogTitle')}
      description={t('command.dialogDescription')}
    >
      <CommandInput placeholder={t('command.inputPlaceholder')} />
      <CommandList>
        <ScrollArea className="h-72 pe-1">
          <CommandEmpty>{t('command.empty')}</CommandEmpty>
          <CommandGroup heading={t('command.navigationGroup')}>
            {navCommands.map((item) => {
              const Icon = item.icon
              return (
                <CommandItem
                  key={item.to}
                  value={`${item.label} ${item.to}`}
                  onSelect={() => {
                    runCommand(() => {
                      void navigate({ to: item.to })
                    })
                  }}
                >
                  <Icon className="opacity-70" />
                  <span>{item.label}</span>
                </CommandItem>
              )
            })}
            {role === 'admin' && (
              <CommandItem
                value={`${t('settings.sections.billing')} FastSpring /settings billing`}
                onSelect={() => {
                  runCommand(() => { void navigate({ to: '/settings', search: { section: 'billing' } }) })
                }}
              >
                <CreditCard className="opacity-70" />
                <span>{t('settings.sections.billing')}</span>
              </CommandItem>
            )}
          </CommandGroup>

          <CommandSeparator />

          <CommandGroup heading={t('command.themeGroup')}>
            <CommandItem
              onSelect={() => {
                runCommand(() => {
                  setTheme('light')
                })
              }}
            >
              <Sun />
              <span>{t('theme.light')}</span>
            </CommandItem>
            <CommandItem
              onSelect={() => {
                runCommand(() => {
                  setTheme('dark')
                })
              }}
            >
              <Moon />
              <span>{t('theme.dark')}</span>
            </CommandItem>
          </CommandGroup>

          <CommandSeparator />

          <CommandGroup heading={t('command.languageGroup')}>
            <CommandItem
              onSelect={() => {
                runCommand(() => {
                  void setAppLocale('zh-CN')
                })
              }}
            >
              <Languages />
              <span>{t('language.zhCN')}</span>
            </CommandItem>
            <CommandItem
              onSelect={() => {
                runCommand(() => {
                  void setAppLocale('en')
                })
              }}
            >
              <Languages />
              <span>{t('language.en')}</span>
            </CommandItem>
          </CommandGroup>
        </ScrollArea>
      </CommandList>
    </CommandDialog>
  )
}
