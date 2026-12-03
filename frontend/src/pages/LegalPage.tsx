import { Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { BrandLogo } from '@/components/brand-logo'
import { GithubLink } from '@/components/github-link'
import { LanguageSwitch } from '@/components/language-switch'
import { ThemeSwitch } from '@/components/theme-switch'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'

export interface LegalPageProps {
  mode: 'terms' | 'privacy'
}

export function LegalPage({ mode }: LegalPageProps) {
  const { t } = useTranslation()
  const isTerms = mode === 'terms'
  const sections = isTerms
    ? ([
        { title: t('legal.terms.s1Heading'), body: t('legal.terms.s1Body') },
        { title: t('legal.terms.s2Heading'), body: t('legal.terms.s2Body') },
        { title: t('legal.terms.s3Heading'), body: t('legal.terms.s3Body') },
        { title: t('legal.terms.s4Heading'), body: t('legal.terms.s4Body') },
      ] as const)
    : ([
        { title: t('legal.privacy.s1Heading'), body: t('legal.privacy.s1Body') },
        { title: t('legal.privacy.s2Heading'), body: t('legal.privacy.s2Body') },
        { title: t('legal.privacy.s3Heading'), body: t('legal.privacy.s3Body') },
        { title: t('legal.privacy.s4Heading'), body: t('legal.privacy.s4Body') },
      ] as const)

  return (
    <div className="bg-background min-h-svh">
      <header className="border-border/60 border-b">
        <div className="flex h-14 w-full items-center justify-between px-4 sm:h-16 sm:px-8">
          <Link to="/sign-in" className="flex items-center gap-2.5 text-sm font-semibold">
            <BrandLogo className="text-foreground size-7" />
            <span>{t('brand.name')}</span>
          </Link>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" asChild className="me-1">
              <Link to="/sign-in">
                <ArrowLeft className="size-3.5" />
                <span>{t('legal.backToSignIn')}</span>
              </Link>
            </Button>
            <GithubLink />
            <LanguageSwitch />
            <ThemeSwitch />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
        <div className="bg-muted mb-8 inline-flex rounded-lg p-1 text-xs font-medium">
          <Link
            to="/terms"
            className={cn(
              'rounded-md px-3 py-1.5 transition-colors',
              isTerms
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t('legal.termsTab')}
          </Link>
          <Link
            to="/privacy"
            className={cn(
              'rounded-md px-3 py-1.5 transition-colors',
              !isTerms
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t('legal.privacyTab')}
          </Link>
        </div>

        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            {isTerms ? t('legal.terms.title') : t('legal.privacy.title')}
          </h1>
          <p className="text-muted-foreground text-sm">
            {isTerms ? t('legal.terms.subtitle') : t('legal.privacy.subtitle')}
          </p>
        </div>

        <Separator className="my-6" />

        <div className="space-y-6">
          {sections.map((section) => (
            <section key={section.title} className="space-y-2">
              <h2 className="text-base font-medium">{section.title}</h2>
              <p className="text-muted-foreground text-sm leading-relaxed">{section.body}</p>
            </section>
          ))}
        </div>
      </main>
    </div>
  )
}
