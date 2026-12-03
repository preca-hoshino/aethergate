import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, Loader2, Lock, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { api } from '@/lib/api-client'
import type { AuthProvidersResponse } from '@/types/api'
import { BrandLogo } from '@/components/brand-logo'
import { LanguageSwitch } from '@/components/language-switch'
import { ThemeSwitch } from '@/components/theme-switch'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const PROTOCOLS = ['VLESS Reality', 'Hysteria 2', 'TUIC v5', 'AnyTLS'] as const

export function SignInPage() {
  const { t } = useTranslation()
  const [isRedirecting, setIsRedirecting] = useState(false)

  const {
    data: providers,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ['auth-providers'],
    queryFn: () => api.get<AuthProvidersResponse>('/api/v1/auth/providers'),
  })

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setIsRedirecting(false)
      }
    }
    window.addEventListener('pageshow', onPageShow)
    return () => {
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [])

  const oidcEnabled = providers?.oidc_enabled ?? false
  const providerName = providers?.provider_name ?? 'Logto / OIDC'
  const loginUrl = providers?.login_url ?? '/api/v1/auth/oidc/login'

  const handleOidcJump = () => {
    if (isLoading || isError || !oidcEnabled || isRedirecting) return
    setIsRedirecting(true)
    window.location.href = loginUrl
  }

  return (
    <div className="bg-background relative grid min-h-svh flex-col lg:grid-cols-[1.15fr_0.85fr] xl:grid-cols-[1.2fr_0.8fr]">
      {/* Left Split-Screen Brand Stage */}
      <div className="dark:border-border/60 relative hidden h-full flex-col justify-between overflow-hidden bg-[#07090e] p-10 text-white lg:flex dark:border-r">
        <div className="bg-login-grid pointer-events-none absolute inset-0" />
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_72%_48%,rgba(255,255,255,0.08),transparent_58%)]" />
        <BrandLogo className="star-ring-breathe pointer-events-none absolute top-1/2 -right-24 size-[540px] -translate-y-1/2 text-white/[0.06] xl:-right-16 xl:size-[620px]" />

        <div className="relative z-10 flex items-center gap-3 text-lg font-semibold tracking-tight">
          <BrandLogo className="size-8 text-white" />
          <span>{t('auth.brandTitle')}</span>
        </div>

        <div className="relative z-10 max-w-lg space-y-5">
          <Badge variant="outline" className="gap-2 border-white/15 bg-white/[0.04] text-zinc-300">
            <span className="size-1.5 rounded-full bg-emerald-400" />
            <span>{t('auth.badge')}</span>
          </Badge>

          <div className="space-y-2.5">
            <h1 className="text-3xl leading-[1.18] font-semibold tracking-tight xl:text-4xl">
              {t('auth.heroHeadline')}
            </h1>
            <p className="text-sm text-zinc-400">{t('auth.heroDescription')}</p>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            {PROTOCOLS.map((proto) => (
              <span
                key={proto}
                className="rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1 font-mono text-xs text-zinc-300"
              >
                {proto}
              </span>
            ))}
          </div>
        </div>

        <div className="relative z-10 text-xs text-zinc-500">{t('auth.heroFooter')}</div>
      </div>

      {/* Right Sign-In Column */}
      <div className="relative flex min-h-svh flex-col items-center justify-center p-6 lg:p-10">
        <div className="absolute top-4 right-4 flex items-center gap-1">
          <LanguageSwitch />
          <ThemeSwitch />
        </div>

        <div className="w-full max-w-[400px] space-y-6">
          <div className="flex flex-col items-center gap-2.5 text-center lg:hidden">
            <BrandLogo className="text-foreground size-12" />
            <span className="text-base font-semibold tracking-tight">{t('auth.brandTitle')}</span>
          </div>

          <Card className="border-0 shadow-none sm:border sm:shadow-sm">
            <CardHeader className="space-y-1.5 text-center">
              <CardTitle className="text-xl font-semibold tracking-tight sm:text-2xl">
                {t('auth.signInTitle')}
              </CardTitle>
              <CardDescription>{t('auth.signInDescription')}</CardDescription>
            </CardHeader>

            <CardContent className="space-y-4">
              <Button
                size="lg"
                className="group h-11 w-full justify-between"
                disabled={isLoading || isError || !oidcEnabled || isRedirecting}
                onClick={handleOidcJump}
              >
                <span className="flex items-center gap-2">
                  {isLoading || isRedirecting ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Lock className="size-4" />
                  )}
                  <span>
                    {isLoading
                      ? t('auth.checkingProvider')
                      : isRedirecting
                        ? t('auth.redirectingTo', { provider: providerName })
                        : t('auth.continueWith', { provider: providerName })}
                  </span>
                </span>
                <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
              </Button>

              {isError && (
                <div className="border-destructive/30 bg-destructive/5 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
                  <span className="text-destructive">{t('auth.providerError')}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      void refetch()
                    }}
                  >
                    <RefreshCw className="size-3" />
                    <span>{t('auth.retryCheck')}</span>
                  </Button>
                </div>
              )}

              {!isLoading && !isError && !oidcEnabled && (
                <p className="text-destructive text-center text-xs">{t('auth.oidcDisabledHint')}</p>
              )}

              <div className="text-muted-foreground flex flex-wrap items-center justify-center gap-x-2 gap-y-1 pt-1 text-xs">
                <span>{t('auth.localLoginDisabled')}</span>
                <span aria-hidden="true">·</span>
                <Link to="/terms" className="hover:text-foreground underline-offset-4 hover:underline">
                  {t('legal.termsTab')}
                </Link>
                <span aria-hidden="true">·</span>
                <Link to="/privacy" className="hover:text-foreground underline-offset-4 hover:underline">
                  {t('legal.privacyTab')}
                </Link>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}
