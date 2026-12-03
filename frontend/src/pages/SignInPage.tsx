import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { AlertCircle, ArrowRight, Copyright, Loader2, Lock, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { api } from '@/lib/api-client'
import { cn } from '@/lib/utils'
import type { AuthProvidersResponse, PublicFooterInfo } from '@/types/api'
import { BrandLogo } from '@/components/brand-logo'
import { GithubLink } from '@/components/github-link'
import { LanguageSwitch } from '@/components/language-switch'
import { ThemeSwitch } from '@/components/theme-switch'
import { Button } from '@/components/ui/button'

interface StarPoint {
  x: number
  y: number
  r: number
  opacity: number
  twinkle?: boolean
  delay?: string
}

// Sparse quiet starfield strictly outside centered card zone & staggered callouts
const STAR_FIELD: ReadonlyArray<StarPoint> = [
  { x: 76, y: 118, r: 1.0, opacity: 0.24 },
  { x: 112, y: 318, r: 1.5, opacity: 0.44, twinkle: true, delay: '0s' },
  { x: 382, y: 112, r: 1.2, opacity: 0.3 },
  { x: 446, y: 296, r: 0.9, opacity: 0.18 },
  { x: 148, y: 452, r: 1.1, opacity: 0.28 },
  { x: 408, y: 468, r: 1.5, opacity: 0.42, twinkle: true, delay: '-1.9s' },
  { x: 88, y: 634, r: 1.0, opacity: 0.22 },
  { x: 164, y: 768, r: 1.2, opacity: 0.3 },
  { x: 412, y: 786, r: 0.9, opacity: 0.18 },
  { x: 544, y: 94, r: 1.0, opacity: 0.22 },
  { x: 676, y: 72, r: 1.3, opacity: 0.32 },
  { x: 842, y: 88, r: 0.9, opacity: 0.18 },
  { x: 562, y: 804, r: 1.1, opacity: 0.24 },
  { x: 758, y: 822, r: 1.4, opacity: 0.36 },
  { x: 904, y: 788, r: 0.8, opacity: 0.17 },
  { x: 1018, y: 118, r: 1.5, opacity: 0.44, twinkle: true, delay: '-3.2s' },
  { x: 1336, y: 156, r: 1.2, opacity: 0.3 },
  { x: 1318, y: 368, r: 1.6, opacity: 0.45, twinkle: true, delay: '-0.9s' },
  { x: 1014, y: 446, r: 1.1, opacity: 0.26 },
  { x: 1362, y: 518, r: 0.9, opacity: 0.18 },
  { x: 1296, y: 618, r: 1.2, opacity: 0.28 },
  { x: 988, y: 782, r: 1.0, opacity: 0.22 },
  { x: 1272, y: 792, r: 1.5, opacity: 0.42, twinkle: true, delay: '-4.1s' },
  { x: 1364, y: 734, r: 1.1, opacity: 0.26 },
  { x: 1408, y: 244, r: 0.9, opacity: 0.18 },
]

const RULER_TICKS_Y: ReadonlyArray<number> = [366, 394, 422, 450, 478, 506, 534]

const LEADER_LENGTH = 48

interface CalloutSpec {
  id: string
  x: number
  y: number
  boxSize: number
  dotRadius: number
  angleDeg: number
  groupOpacity: number
  line1: string
  codeA: string
  codeB: string
  line3: string
  line4: string
}

interface ComputedCallout extends CalloutSpec {
  bx: number
  by: number
  x1: number
  y1: number
  x2: number
  y2: number
  textX: number
  textY: number
}

const CALLOUT_SPECS: ReadonlyArray<CalloutSpec> = [
  {
    id: '01',
    x: 146,
    y: 168,
    boxSize: 22,
    dotRadius: 2.0,
    angleDeg: -22,
    groupOpacity: 1,
    line1: 'GATE_SUB',
    codeA: 'R/UB',
    codeB: '/T3',
    line3: '360 A',
    line4: 'SUB 0598',
  },
  {
    id: '02',
    x: 1198,
    y: 258,
    boxSize: 20,
    dotRadius: 1.8,
    angleDeg: 146,
    groupOpacity: 0.84,
    line1: 'SYNC_ORB',
    codeA: 'N/04',
    codeB: '/P8',
    line3: '088.4 G',
    line4: 'ORB 0233',
  },
  {
    id: '03',
    x: 1048,
    y: 704,
    boxSize: 22,
    dotRadius: 2.0,
    angleDeg: 28,
    groupOpacity: 1,
    line1: 'KERN_SIG',
    codeA: 'M/04',
    codeB: '/X0',
    line3: '274.0 S',
    line4: 'SIG 0409',
  },
  {
    id: '04',
    x: 344,
    y: 562,
    boxSize: 20,
    dotRadius: 1.8,
    angleDeg: -148,
    groupOpacity: 0.84,
    line1: 'NODE_ARC',
    codeA: 'L/14',
    codeB: '/Q2',
    line3: '142.8 B',
    line4: 'ARC 0114',
  },
]

function computeCallouts(specs: ReadonlyArray<CalloutSpec>, leaderLength: number): ReadonlyArray<ComputedCallout> {
  return specs.map((spec) => {
    const half = spec.boxSize / 2
    const rad = (spec.angleDeg * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const edgeDist = half / Math.max(Math.abs(cos), Math.abs(sin))
    const x1 = spec.x + edgeDist * cos
    const y1 = spec.y + edgeDist * sin
    const x2 = x1 + leaderLength * cos
    const y2 = y1 + leaderLength * sin
    const textX = cos >= 0 ? x2 + 10 : x2 - 92
    return {
      ...spec,
      bx: spec.x - half,
      by: spec.y - half,
      x1,
      y1,
      x2,
      y2,
      textX,
      textY: y2,
    }
  })
}

const DESKTOP_CALLOUTS = computeCallouts(CALLOUT_SPECS, LEADER_LENGTH)

const MOBILE_CALLOUT_SPECS: ReadonlyArray<CalloutSpec> = [
  {
    id: '01',
    x: 34,
    y: 140,
    boxSize: 18,
    dotRadius: 1.8,
    angleDeg: -10,
    groupOpacity: 0.9,
    line1: 'GATE_SUB',
    codeA: 'R/UB',
    codeB: '/T3',
    line3: '360 A',
    line4: 'SUB 0598',
  },
  {
    id: '03',
    x: 238,
    y: 676,
    boxSize: 18,
    dotRadius: 1.8,
    angleDeg: 10,
    groupOpacity: 0.95,
    line1: 'KERN_SIG',
    codeA: 'M/04',
    codeB: '/X0',
    line3: '274.0 S',
    line4: 'SIG 0409',
  },
]

const MOBILE_CALLOUTS = computeCallouts(MOBILE_CALLOUT_SPECS, 34)

function CalloutSvgNode({ target, liveLine3 }: { target: ComputedCallout; liveLine3: string }) {
  const line3Text = target.id === '03' ? liveLine3 : target.line3
  return (
    <g opacity={target.groupOpacity}>
      <rect
        x={target.bx}
        y={target.by}
        width={target.boxSize}
        height={target.boxSize}
        stroke="currentColor"
        strokeWidth="0.75"
        strokeOpacity="var(--bp-box)"
      />

      <g stroke="currentColor" strokeWidth="1.15" strokeOpacity="var(--bp-corner)">
        <polyline points={`${target.bx},${target.by + 4} ${target.bx},${target.by} ${target.bx + 4},${target.by}`} />
        <polyline
          points={`${target.bx + target.boxSize - 4},${target.by} ${target.bx + target.boxSize},${target.by} ${target.bx + target.boxSize},${target.by + 4}`}
        />
        <polyline
          points={`${target.bx},${target.by + target.boxSize - 4} ${target.bx},${target.by + target.boxSize} ${target.bx + 4},${target.by + target.boxSize}`}
        />
        <polyline
          points={`${target.bx + target.boxSize - 4},${target.by + target.boxSize} ${target.bx + target.boxSize},${target.by + target.boxSize} ${target.bx + target.boxSize},${target.by + target.boxSize - 4}`}
        />
      </g>

      <text
        x={target.bx}
        y={target.by - 4.5}
        fill="currentColor"
        fillOpacity="var(--bp-muted)"
        fontSize="7.5"
        fontFamily="var(--font-mono)"
        letterSpacing="0.08em"
      >
        {target.id}
      </text>

      <circle cx={target.x} cy={target.y} r={target.dotRadius} fill="currentColor" fillOpacity="var(--bp-text-1)" />

      <line
        x1={target.x1.toFixed(1)}
        y1={target.y1.toFixed(1)}
        x2={target.x2.toFixed(1)}
        y2={target.y2.toFixed(1)}
        stroke="currentColor"
        strokeWidth="0.8"
        strokeOpacity="var(--bp-leader)"
      />
      <circle
        cx={target.x2.toFixed(1)}
        cy={target.y2.toFixed(1)}
        r="1.4"
        fill="currentColor"
        fillOpacity="var(--bp-leader)"
      />

      <g fontFamily="var(--font-mono)" fill="currentColor">
        <text
          x={target.textX.toFixed(1)}
          y={(target.textY - 17).toFixed(1)}
          fillOpacity="var(--bp-text-2)"
          fontSize="9.5"
          letterSpacing="0.06em"
        >
          {target.line1}
        </text>
        <text
          x={target.textX.toFixed(1)}
          y={(target.textY - 6.5).toFixed(1)}
          fillOpacity="var(--bp-text-3)"
          fontSize="8.5"
          letterSpacing="0.05em"
        >
          {target.codeA}
        </text>
        <text
          x={(target.textX + 48).toFixed(1)}
          y={(target.textY - 6.5).toFixed(1)}
          fillOpacity="var(--bp-text-3)"
          fontSize="8.5"
          letterSpacing="0.05em"
        >
          {target.codeB}
        </text>
        <text
          x={target.textX.toFixed(1)}
          y={(target.textY + 3.2).toFixed(1)}
          fillOpacity="var(--bp-text-2)"
          fontSize="9"
          letterSpacing="0.04em"
        >
          {line3Text}
        </text>
        <text
          x={target.textX.toFixed(1)}
          y={(target.textY + 20).toFixed(1)}
          fillOpacity="var(--bp-text-1)"
          fontSize="14.5"
          fontWeight="600"
          letterSpacing="0.03em"
        >
          {target.line4}
        </text>
      </g>
    </g>
  )
}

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

  const { data: footerInfo } = useQuery({
    queryKey: ['system-footer'],
    queryFn: () => api.get<PublicFooterInfo>('/api/v1/system/footer'),
    retry: false,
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

  const rawOwner = footerInfo?.copyright_owner.trim() || t('brand.name')
  const currentYear = String(new Date().getFullYear())
  const copyrightText = /^\d{4}\b/.test(rawOwner) ? rawOwner : `${currentYear} ${rawOwner}`
  const footerHtml = footerInfo?.footer_html.trim() ?? ''
  const shortCommit = footerInfo?.commit && footerInfo.commit !== 'unknown' ? footerInfo.commit : 'main'
  const commitFull =
    footerInfo?.commit_full && footerInfo.commit_full !== 'unknown' ? footerInfo.commit_full : ''
  const repositoryUrl = (footerInfo?.repository_url || 'https://github.com/preca-hoshino/aethergate').replace(
    /\/+$/,
    '',
  )
  const commitUrl = commitFull ? `${repositoryUrl}/commit/${commitFull}` : repositoryUrl

  const target03Line3 = isLoading
    ? 'PROBE..'
    : isError || !oidcEnabled
      ? 'ERR 503'
      : isRedirecting
        ? 'LNK ...'
        : '274.0 S'

  const primaryLabel = isLoading
    ? t('auth.checkingProvider')
    : isRedirecting
      ? t('auth.redirectingTo', { provider: providerName })
      : t('auth.continueWith', { provider: providerName })

  return (
    <div className="bg-background relative flex min-h-svh flex-col overflow-hidden">
      {/* Subtle dark-mode atmospheric glow (pure crisp canvas in light mode) */}
      <div
        className="pointer-events-none absolute inset-0 hidden bg-[radial-gradient(ellipse_55%_48%_at_50%_46%,rgba(226,232,240,0.035),transparent_72%)] dark:block"
        aria-hidden="true"
      />

      {/* Desktop landscape Starfield Blueprint (>= lg) */}
      <svg
        viewBox="0 0 1440 900"
        preserveAspectRatio="xMidYMid slice"
        fill="none"
        className="signin-blueprint pointer-events-none absolute inset-0 hidden size-full text-slate-950 lg:block dark:text-foreground"
        aria-hidden="true"
      >
        {/* Sweeping dashed ecliptic arc & subtle secondary transit arc */}
        <path
          d="M -60 660 Q 720 230 1500 500"
          stroke="currentColor"
          strokeWidth="0.8"
          strokeOpacity="var(--bp-arc)"
          strokeDasharray="3 8"
        />
        <path
          d="M 140 860 Q 720 480 1380 120"
          stroke="currentColor"
          strokeWidth="0.65"
          strokeOpacity="calc(var(--bp-arc) * 0.65)"
          strokeDasharray="2 10"
        />

        {/* Quiet orbital tick intersections on primary ecliptic arc */}
        <g stroke="currentColor" strokeWidth="0.75" strokeOpacity="var(--bp-ticks)">
          <line x1="362" y1="422" x2="362" y2="434" />
          <line x1="1086" y1="378" x2="1086" y2="390" />
        </g>
        <g
          fill="currentColor"
          fillOpacity="var(--bp-muted)"
          fontSize="8.5"
          fontFamily="var(--font-mono)"
          letterSpacing="0.06em"
        >
          <text x="370" y="424">
            RA 04h 18m
          </text>
          <text x="1094" y="381">
            DEC +21° 44′
          </text>
        </g>

        {/* Edge calibration ruler ticks */}
        <g stroke="currentColor" strokeWidth="0.75" strokeOpacity="var(--bp-ticks)">
          {RULER_TICKS_Y.map((ty) => {
            const len = ty === 450 ? 9 : 4.5
            return (
              <g key={`tick-${ty}`}>
                <line x1={28} y1={ty} x2={28 + len} y2={ty} />
                <line x1={1412 - len} y1={ty} x2={1412} y2={ty} />
              </g>
            )
          })}
        </g>

        {/* Sparse quiet starfield */}
        {STAR_FIELD.map((star) => (
          <circle
            key={`${star.x}-${star.y}`}
            cx={star.x}
            cy={star.y}
            r={star.r}
            fill="currentColor"
            fillOpacity={star.twinkle ? undefined : `calc(${star.opacity} * var(--bp-star-boost))`}
            className={star.twinkle ? 'signin-star-twinkle' : undefined}
            style={star.delay ? { animationDelay: star.delay } : undefined}
          />
        ))}

        {/* 4 Staggered Single-Star Micro-Boxes with Varied Angles & Uniform-Length Leaders */}
        {DESKTOP_CALLOUTS.map((target) => (
          <CalloutSvgNode key={target.id} target={target} liveLine3={target03Line3} />
        ))}
      </svg>

      {/* Portrait Starfield Blueprint (< lg) avoiding stray dots and crop clipping */}
      <svg
        viewBox="0 0 420 840"
        preserveAspectRatio="xMidYMid slice"
        fill="none"
        className="signin-blueprint pointer-events-none absolute inset-0 size-full text-slate-950 lg:hidden dark:text-foreground"
        aria-hidden="true"
      >
        <path
          d="M -20 520 Q 210 280 440 420"
          stroke="currentColor"
          strokeWidth="0.75"
          strokeOpacity="var(--bp-arc)"
          strokeDasharray="3 8"
        />
        {MOBILE_CALLOUTS.map((target) => (
          <CalloutSvgNode key={`m-${target.id}`} target={target} liveLine3={target03Line3} />
        ))}
      </svg>

      {/* Full-width top bar aligned identically to /terms and /privacy */}
      <header className="relative z-20 flex h-14 w-full items-center justify-between px-4 sm:h-16 sm:px-8">
        <Link to="/sign-in" className="flex items-center gap-2.5 text-sm font-semibold">
          <BrandLogo className="text-foreground size-7" />
          <span>{t('brand.name')}</span>
        </Link>
        <div className="flex items-center gap-1">
          <GithubLink href={repositoryUrl} />
          <LanguageSwitch />
          <ThemeSwitch />
        </div>
      </header>

      {/* Centered gate stage */}
      <main className="relative z-10 flex flex-1 items-center justify-center px-4 py-6 sm:px-6 sm:py-8">
        <div className="-mt-2 w-full max-w-[408px] sm:-mt-3">
          <div className="flex flex-col items-center text-center">
            <BrandLogo className="text-foreground size-12 sm:size-16" />
            <h1 className="mt-3.5 text-xl font-semibold tracking-[-0.02em] sm:mt-4 sm:text-2xl">
              {t('auth.brandTitle')}
            </h1>
            <p className="text-foreground/75 dark:text-muted-foreground mt-1 text-xs sm:mt-1.5 sm:text-sm">
              {t('auth.heroHeadline')}
            </p>
          </div>

          <div className="mt-6 rounded-xl border border-slate-900/[0.08] bg-white/65 p-5 shadow-[0_22px_50px_-14px_rgba(15,23,42,0.16),0_8px_20px_-8px_rgba(15,23,42,0.08)] backdrop-blur-md sm:mt-7 sm:p-6 dark:border-white/[0.08] dark:bg-white/[0.025] dark:shadow-[0_28px_64px_-14px_rgba(0,0,0,0.88),0_12px_28px_-10px_rgba(0,0,0,0.65),inset_0_1px_0_0_rgba(255,255,255,0.05)]">
            <div className="border-border/70 text-foreground/70 dark:text-muted-foreground/75 mb-4 flex items-center justify-between gap-2 border-b pb-3 font-mono text-[10px] tracking-[0.11em] uppercase sm:tracking-[0.14em]">
              <span className="shrink-0">CORE // 1.14+</span>
              <span className="truncate">VLESS · HY2 · TUIC · ANYTLS</span>
            </div>

            <p className="text-foreground/75 dark:text-muted-foreground truncate text-center text-xs sm:text-[13px]">
              {t('auth.signInCompactDesc')}
            </p>

            {isError ? (
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => {
                  void refetch()
                }}
                className="group border-destructive/35 bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive dark:border-destructive/40 dark:bg-destructive/15 dark:hover:bg-destructive/22 mt-5 h-11 w-full justify-between rounded-md px-4 text-xs font-medium sm:text-sm"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <AlertCircle className="size-4 shrink-0" />
                  <span className="truncate">{t('auth.providerRetryAction')}</span>
                </span>
                <RefreshCw className="size-4 shrink-0 transition-transform group-hover:rotate-45" />
              </Button>
            ) : !isLoading && !oidcEnabled ? (
              <Button
                type="button"
                variant="outline"
                size="lg"
                disabled
                className="border-border bg-muted/50 text-muted-foreground mt-5 h-11 w-full justify-between rounded-md px-4 text-xs font-medium sm:text-sm"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <AlertCircle className="size-4 shrink-0" />
                  <span className="truncate">{t('auth.oidcDisabledButton')}</span>
                </span>
              </Button>
            ) : (
              <Button
                type="button"
                size="lg"
                disabled={isLoading || isRedirecting}
                onClick={handleOidcJump}
                className="group mt-5 h-11 w-full justify-between rounded-md bg-gradient-to-b from-slate-900 to-slate-950 px-4 text-sm font-medium text-white shadow-[0_1px_0_0_rgba(255,255,255,0.14)_inset,0_10px_24px_-10px_rgba(15,23,42,0.45)] hover:bg-transparent hover:from-slate-800 hover:to-slate-900 dark:from-white dark:to-slate-200 dark:text-slate-950 dark:shadow-[0_1px_0_0_rgba(255,255,255,0.7)_inset,0_10px_28px_-10px_rgba(148,163,184,0.35)] dark:hover:from-white dark:hover:to-slate-100 dark:hover:brightness-105"
              >
                <span className="flex min-w-0 items-center gap-2">
                  {isLoading || isRedirecting ? (
                    <Loader2 className="size-4 shrink-0 animate-spin" />
                  ) : (
                    <Lock className="size-4 shrink-0" />
                  )}
                  <span className="truncate">{primaryLabel}</span>
                </span>
                <ArrowRight className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
              </Button>
            )}

            <div className="border-border/60 text-foreground/70 dark:text-muted-foreground/80 mt-4 flex justify-center gap-2 border-t pt-3.5 text-xs">
              <Link to="/terms" className="hover:text-foreground transition-colors underline-offset-4 hover:underline">
                {t('legal.termsTab')}
              </Link>
              <span aria-hidden="true">·</span>
              <Link to="/privacy" className="hover:text-foreground transition-colors underline-offset-4 hover:underline">
                {t('legal.privacyTab')}
              </Link>
            </div>
          </div>
        </div>
      </main>

      {/* 3-slot bottom bar: copyright (left) · custom HTML (center) · git commit (right) */}
      <footer className="text-foreground/70 dark:text-muted-foreground/75 relative z-10 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-4 text-xs sm:px-8 sm:py-5 lg:grid-cols-[1fr_auto_1fr]">
        <div className="order-1 inline-flex min-w-0 items-center gap-1.5 justify-self-start">
          <Copyright className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="leading-snug lg:truncate">{copyrightText}</span>
        </div>

        <div
          className={cn(
            'order-3 col-span-2 min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 justify-self-center text-center lg:order-2 lg:col-span-1 [&_a]:underline-offset-4 [&_a]:transition-colors [&_a:hover]:text-foreground [&_a:hover]:underline',
            footerHtml ? 'flex' : 'hidden lg:flex',
          )}
          dangerouslySetInnerHTML={footerHtml ? { __html: footerHtml } : undefined}
        />

        <a
          href={commitUrl}
          target="_blank"
          rel="noreferrer"
          title={commitFull || repositoryUrl}
          className="hover:text-foreground order-2 inline-flex shrink-0 items-center gap-1.5 justify-self-end font-mono transition-colors lg:order-3"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="size-3.5 shrink-0"
            aria-hidden="true"
          >
            <path d="M8 20V4" />
            <path d="m4 8 4-4 4 4" />
            <path d="M8 17a5 5 0 0 1 5-5h6" />
            <path d="m15.5 8.5 3.5 3.5-3.5 3.5" />
          </svg>
          <span>{shortCommit}</span>
        </a>
      </footer>
    </div>
  )
}
