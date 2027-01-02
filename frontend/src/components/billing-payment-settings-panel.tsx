import { useState, type ComponentProps } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Banknote,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FlaskConical,
  Globe,
  Loader2,
  Save,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import type { BillingPaymentSettings } from '@/types/api'
import { BillingLoadError } from '@/components/billing/billing-load-error'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

const settingsKey = ['billing-payment-settings']

export function BillingPaymentSettingsPanel() {
  const { data, isLoading, refetch } = useQuery({
    queryKey: settingsKey,
    queryFn: () => api.get<BillingPaymentSettings>('/api/v1/settings/billing-payment'),
  })
  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-44" />
        <Skeleton className="h-20" />
      </div>
    )
  }
  if (!data)
    return (
      <BillingLoadError
        retry={() => {
          void refetch()
        }}
      />
    )
  return <PaymentForm settings={data} />
}

function SettingField({
  label,
  name,
  ...props
}: ComponentProps<typeof Input> & { label: string; name: string }) {
  const id = `billing-fs-${name}`
  return (
    <div className="min-w-0 space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        autoComplete="off"
        spellCheck={false}
        className="font-mono md:text-xs"
        {...props}
      />
    </div>
  )
}

function TestCheckout() {
  const { t } = useTranslation()
  const test = useMutation({
    mutationFn: () =>
      api.post<{ id: string; checkout_url: string }>('/api/v1/settings/billing-payment/test', {}),
    onError: (error) => {
      toast.error(error.message)
    },
  })
  const id = test.data?.id
  const result = useQuery({
    queryKey: ['billing-fastspring-test', id],
    queryFn: () => api.get<{ received: boolean }>(`/api/v1/settings/billing-payment/test/${id ?? ''}`),
    enabled: Boolean(id),
    refetchInterval: ({ state }) =>
      state.data?.received || Date.now() - test.submittedAt > 600_000 ? false : 5000,
    refetchOnWindowFocus: 'always',
  })
  const label = t('settings.billingPayment.fastspring.testCheckout')
  return (
    <div className="flex min-w-0 items-center gap-2">
      {result.data?.received ? (
        <Badge variant="success">
          <Check />
          {t('settings.billingPayment.fastspring.verified')}
        </Badge>
      ) : (
        test.data?.checkout_url.startsWith('https://') && (
          <Button type="button" variant="outline" size="sm" asChild>
            <a href={test.data.checkout_url} target="_blank" rel="noopener noreferrer">
              {t('billing.checkout.openCheckout')} <ExternalLink />
            </a>
          </Button>
        )
      )}
      <Button
        type="button"
        variant="outline"
        className="size-8"
        size="icon"
        title={label}
        aria-label={label}
        disabled={test.isPending}
        onClick={() => {
          test.mutate()
        }}
      >
        {test.isPending ? <Loader2 className="motion-safe:animate-spin" /> : <FlaskConical />}
      </Button>
    </div>
  )
}

function PaymentForm({ settings }: { settings: BillingPaymentSettings }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const fs = settings.fastspring
  const [manual, setManual] = useState(settings.manual_enabled)
  const [enabled, setEnabled] = useState(fs.enabled)
  const [expanded, setExpanded] = useState(fs.enabled)
  const [live, setLive] = useState(fs.live)
  const [clearPassword, setClearPassword] = useState(false)
  const [clearSecret, setClearSecret] = useState(false)
  const save = useMutation({
    mutationFn: (form: HTMLFormElement) => {
      const values = new FormData(form)
      const field = (name: string) => {
        const value = values.get(name)
        return typeof value === 'string' ? value.trim() : ''
      }
      return api.put<undefined>('/api/v1/settings/billing-payment', {
        manual_enabled: manual,
        manual_instructions: field('manual_instructions'),
        fastspring: {
          enabled,
          live,
          checkout_path: field('checkout_path'),
          product_path: field('product_path'),
          api_username: field('api_username'),
          api_password: clearPassword ? undefined : field('api_password') || undefined,
          clear_api_password: clearPassword,
          webhook_secret: clearSecret ? undefined : field('webhook_secret') || undefined,
          clear_webhook_secret: clearSecret,
          api_base_url: field('api_base_url'),
          default_country: field('default_country'),
          default_locale: field('default_locale'),
        },
      })
    },
    onSuccess: async (_, form) => {
      for (const input of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) input.value = ''
      setClearPassword(false)
      setClearSecret(false)
      toast.success(t('settings.billingPayment.savedToast'))
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: settingsKey }),
        queryClient.invalidateQueries({ queryKey: ['billing-payment-methods'] }),
      ])
    },
    onError: (error) => {
      toast.error(error.message)
    },
  })

  const copyWebhook = async () => {
    try {
      await navigator.clipboard.writeText(settings.webhook_url)
      toast.success(t('common.copied'))
    } catch {
      toast.error(t('settings.billingPayment.copyFailed'))
    }
  }
  const secrets = [
    {
      name: 'api_password',
      label: t('settings.billingPayment.fastspring.apiPassword'),
      saved: fs.api_password_set,
      clear: clearPassword,
      setClear: setClearPassword,
    },
    {
      name: 'webhook_secret',
      label: t('settings.billingPayment.fastspring.webhookSecret'),
      saved: fs.webhook_secret_set,
      clear: clearSecret,
      setClear: setClearSecret,
    },
  ]
  const fsTitle = t('settings.billingPayment.fastspring.title')
  return (
    <form
      className="max-w-3xl space-y-4"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault()
        if (!save.isPending) save.mutate(event.currentTarget)
      }}
    >
      <Card className="gap-4 py-5">
        <CardHeader className="flex flex-row items-center justify-between gap-3 px-5">
          <Label htmlFor="billing-manual-enabled" className="text-base font-semibold">
            <Banknote className="size-4" /> {t('settings.billingPayment.manual.title')}
          </Label>
          <Switch id="billing-manual-enabled" checked={manual} onCheckedChange={setManual} />
        </CardHeader>
        <CardContent hidden={!manual} className="space-y-2 px-5">
          <Label htmlFor="billing-manual-instructions">
            {t('settings.billingPayment.manual.instructions')}
          </Label>
          <Textarea
            id="billing-manual-instructions"
            name="manual_instructions"
            rows={3}
            maxLength={4000}
            defaultValue={settings.manual_instructions}
            className="max-h-56 min-h-24 resize-y"
            placeholder={t('settings.billingPayment.manual.instructionsPlaceholder')}
          />
        </CardContent>
      </Card>
      <Card className="gap-5 py-5">
        <CardHeader className="flex flex-row items-center justify-between gap-3 px-5">
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="billing-fs-enabled" className="text-base font-semibold">
              <Globe className="size-4" /> {fsTitle}
            </Label>
            {fs.configured && (
              <Badge variant="secondary">
                {t(
                  fs.live
                    ? 'settings.billingPayment.fastspring.configured'
                    : 'settings.billingPayment.fastspring.test',
                )}
              </Badge>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              title={t('settings.billingPayment.fastspring.configure')}
              aria-label={t('settings.billingPayment.fastspring.configure')}
              aria-controls="billing-fs-fields"
              aria-expanded={expanded}
              onClick={() => {
                setExpanded(!expanded)
              }}
            >
              <ChevronDown className={expanded ? 'rotate-180' : ''} />
            </Button>
            <Switch
              id="billing-fs-enabled"
              checked={enabled}
              onCheckedChange={(value) => {
                setEnabled(value)
                if (value) setExpanded(true)
              }}
            />
          </div>
        </CardHeader>
        <CardContent
          id="billing-fs-fields"
          hidden={!expanded}
          className="space-y-5 px-5"
          onInvalidCapture={() => {
            setExpanded(true)
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-y py-3">
            <Label htmlFor="billing-fs-mode">{t('settings.billingPayment.fastspring.mode')}</Label>
            <Select
              value={live ? 'live' : 'test'}
              onValueChange={(value) => {
                setLive(value === 'live')
              }}
            >
              <SelectTrigger id="billing-fs-mode" className="h-8 w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="test">{t('settings.billingPayment.fastspring.test')}</SelectItem>
                <SelectItem value="live">{t('settings.billingPayment.fastspring.live')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-4 @4xl/content:grid-cols-2">
            <SettingField
              name="checkout_path"
              label={t('settings.billingPayment.fastspring.checkoutPath')}
              placeholder="store-id/checkout-id"
              maxLength={128}
              defaultValue={fs.checkout_path}
              required={enabled}
            />
            <SettingField
              name="product_path"
              label={t('settings.billingPayment.fastspring.productPath')}
              placeholder="aethergate-bill"
              maxLength={128}
              defaultValue={fs.product_path}
              required={enabled}
            />
            <SettingField
              name="api_username"
              label={t('settings.billingPayment.fastspring.apiUsername')}
              defaultValue={fs.api_username}
              required={enabled}
            />
            <SettingField
              name="api_base_url"
              type="url"
              label={t('settings.billingPayment.fastspring.apiBaseUrl')}
              placeholder="https://api.fastspring.com"
              defaultValue={fs.api_base_url}
            />
            {secrets.map(({ name, label, saved, clear, setClear }) => (
              <div key={name} className="space-y-1.5">
                <SettingField
                  name={name}
                  label={label}
                  type="password"
                  autoComplete="new-password"
                  disabled={clear}
                  required={enabled && !saved}
                  placeholder={saved && !clear ? t('settings.billingPayment.fastspring.unchanged') : ''}
                />
                {saved && (
                  <label className="text-muted-foreground inline-flex min-h-6 cursor-pointer items-center gap-1.5 text-xs">
                    <Checkbox
                      checked={clear}
                      aria-label={`${t('settings.billingPayment.fastspring.clear')} ${label}`}
                      onCheckedChange={(checked) => {
                        setClear(checked === true)
                      }}
                    />
                    {t('settings.billingPayment.fastspring.clear')}
                  </label>
                )}
              </div>
            ))}
            <SettingField
              name="default_country"
              label={t('settings.billingPayment.fastspring.defaultCountry')}
              defaultValue={fs.default_country}
              placeholder="CN"
              pattern="[a-zA-Z]{2}"
              maxLength={2}
            />
            <SettingField
              name="default_locale"
              label={t('settings.billingPayment.fastspring.defaultLocale')}
              defaultValue={fs.default_locale}
              placeholder="zh"
              maxLength={5}
            />
          </div>
          <div className="space-y-2 border-t pt-4">
            <Label htmlFor="billing-fs-webhook-url">
              {t('settings.billingPayment.fastspring.webhookUrl')}
            </Label>
            <div className="flex min-w-0 gap-2">
              <Input
                id="billing-fs-webhook-url"
                readOnly
                value={settings.webhook_url}
                className="bg-muted/30 font-mono md:text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                title={t('common.copy')}
                aria-label={t('common.copy')}
                disabled={!settings.webhook_url}
                onClick={() => {
                  void copyWebhook()
                }}
              >
                <Copy />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
      {enabled && (clearSecret || clearPassword) && (
        <p role="alert" className="text-destructive text-sm">
          {t('settings.billingPayment.fastspring.disableBeforeClear')}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {expanded && fs.configured && !save.isPending && <TestCheckout />}
        <Button type="submit" disabled={save.isPending || (enabled && (clearSecret || clearPassword))}>
          {save.isPending ? <Loader2 className="motion-safe:animate-spin" /> : <Save />}
          {save.isPending ? t('common.saving') : t('common.save')}
        </Button>
      </div>
    </form>
  )
}
