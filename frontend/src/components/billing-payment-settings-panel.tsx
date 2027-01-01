import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Save } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import type { BillingPaymentSettings } from '@/types/api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

interface UpdatePayload {
  manual_enabled: boolean
  manual_instructions: string
  fastspring: {
    enabled: boolean
    live: boolean
    checkout_path: string
    product_path: string
    api_username: string
    api_password?: string
    clear_api_password: boolean
    webhook_secret?: string
    clear_webhook_secret: boolean
    api_base_url: string
    default_country: string
    default_locale: string
  }
}

/**
 * Admin settings panel for offline manual payments and FastSpring hosted checkout.
 */
export function BillingPaymentSettingsPanel() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [copiedWebhook, setCopiedWebhook] = useState(false)

  const { data, isLoading } = useQuery({
    queryKey: ['billing-payment-settings'],
    queryFn: () => api.get<BillingPaymentSettings>('/api/v1/settings/billing-payment'),
  })

  const [manualEnabled, setManualEnabled] = useState(true)
  const [manualInstructions, setManualInstructions] = useState('')
  const [fsEnabled, setFsEnabled] = useState(false)
  const [fsLive, setFsLive] = useState(false)
  const [fsCheckoutPath, setFsCheckoutPath] = useState('')
  const [fsProductPath, setFsProductPath] = useState('')
  const [fsApiUsername, setFsApiUsername] = useState('')
  const [fsApiBaseUrl, setFsApiBaseUrl] = useState('https://api.fastspring.com')
  const [fsDefaultCountry, setFsDefaultCountry] = useState('')
  const [fsDefaultLocale, setFsDefaultLocale] = useState('')
  const [apiPassword, setApiPassword] = useState('')
  const [webhookSecret, setWebhookSecret] = useState('')
  const [clearApiPassword, setClearApiPassword] = useState(false)
  const [clearWebhookSecret, setClearWebhookSecret] = useState(false)

  useEffect(() => {
    if (!data) return
    setManualEnabled(data.manual_enabled)
    setManualInstructions(data.manual_instructions)
    setFsEnabled(data.fastspring.enabled)
    setFsLive(data.fastspring.live)
    setFsCheckoutPath(data.fastspring.checkout_path)
    setFsProductPath(data.fastspring.product_path)
    setFsApiUsername(data.fastspring.api_username)
    setFsApiBaseUrl(data.fastspring.api_base_url)
    setFsDefaultCountry(data.fastspring.default_country)
    setFsDefaultLocale(data.fastspring.default_locale)
    setApiPassword('')
    setWebhookSecret('')
    setClearApiPassword(false)
    setClearWebhookSecret(false)
  }, [data])

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload: UpdatePayload = {
        manual_enabled: manualEnabled,
        manual_instructions: manualInstructions,
        fastspring: {
          enabled: fsEnabled,
          live: fsLive,
          checkout_path: fsCheckoutPath,
          product_path: fsProductPath,
          api_username: fsApiUsername,
          api_password: apiPassword.trim() || undefined,
          clear_api_password: clearApiPassword,
          webhook_secret: webhookSecret.trim() || undefined,
          clear_webhook_secret: clearWebhookSecret,
          api_base_url: fsApiBaseUrl,
          default_country: fsDefaultCountry,
          default_locale: fsDefaultLocale,
        },
      }
      return api.put<undefined>('/api/v1/settings/billing-payment', payload)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['billing-payment-settings'] })
      setApiPassword('')
      setWebhookSecret('')
      setClearApiPassword(false)
      setClearWebhookSecret(false)
      toast.success(t('settings.billingPayment.savedToast'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  if (isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-72 w-full rounded-xl" />
      </div>
    )
  }

  const fastspring = data?.fastspring

  const copyWebhookUrl = () => {
    if (!data?.webhook_url) return
    void navigator.clipboard.writeText(data.webhook_url)
    setCopiedWebhook(true)
    toast.success(t('settings.billingPayment.fastspring.copiedWebhookUrl'))
    window.setTimeout(() => {
      setCopiedWebhook(false)
    }, 1800)
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>{t('settings.billingPayment.manual.title')}</CardTitle>
          <CardDescription>{t('settings.billingPayment.manual.desc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="bg-muted/35 flex items-center justify-between gap-3 rounded-lg border px-4 py-3">
            <div>
              <Label htmlFor="billing-manual-enabled">{t('settings.billingPayment.manual.enabled')}</Label>
              <p className="text-muted-foreground mt-1 text-xs">
                {t('settings.billingPayment.manual.enabledHint')}
              </p>
            </div>
            <Switch
              id="billing-manual-enabled"
              checked={manualEnabled}
              onCheckedChange={setManualEnabled}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="billing-manual-instructions">
              {t('settings.billingPayment.manual.instructions')}
            </Label>
            <Textarea
              id="billing-manual-instructions"
              rows={4}
              maxLength={4000}
              value={manualInstructions}
              onChange={(e) => {
                setManualInstructions(e.target.value)
              }}
              placeholder={t('settings.billingPayment.manual.instructionsPlaceholder')}
            />
            <p className="text-muted-foreground text-xs">
              {t('settings.billingPayment.manual.instructionsHint')}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            <span>{t('settings.billingPayment.fastspring.title')}</span>
            <Badge variant={fastspring?.configured ? 'success' : 'secondary'}>
              {fastspring?.configured
                ? t('settings.billingPayment.fastspring.configured')
                : t('settings.billingPayment.fastspring.notConfigured')}
            </Badge>
          </CardTitle>
          <CardDescription>{t('settings.billingPayment.fastspring.desc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="bg-muted/35 flex items-center justify-between gap-3 rounded-lg border px-4 py-3">
              <div>
                <Label htmlFor="billing-fs-enabled">
                  {t('settings.billingPayment.fastspring.enabled')}
                </Label>
                <p className="text-muted-foreground mt-1 text-xs">
                  {t('settings.billingPayment.fastspring.enabledHint')}
                </p>
              </div>
              <Switch id="billing-fs-enabled" checked={fsEnabled} onCheckedChange={setFsEnabled} />
            </div>
            <div className="bg-muted/35 flex items-center justify-between gap-3 rounded-lg border px-4 py-3">
              <div>
                <Label htmlFor="billing-fs-live">{t('settings.billingPayment.fastspring.live')}</Label>
                <p className="text-muted-foreground mt-1 text-xs">
                  {t('settings.billingPayment.fastspring.liveHint')}
                </p>
              </div>
              <Switch id="billing-fs-live" checked={fsLive} onCheckedChange={setFsLive} />
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="billing-fs-checkout-path">
                {t('settings.billingPayment.fastspring.checkoutPath')}
              </Label>
              <Input
                id="billing-fs-checkout-path"
                value={fsCheckoutPath}
                onChange={(e) => {
                  setFsCheckoutPath(e.target.value)
                }}
                placeholder={t('settings.billingPayment.fastspring.checkoutPathPlaceholder')}
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-fs-product-path">
                {t('settings.billingPayment.fastspring.productPath')}
              </Label>
              <Input
                id="billing-fs-product-path"
                value={fsProductPath}
                onChange={(e) => {
                  setFsProductPath(e.target.value)
                }}
                placeholder={t('settings.billingPayment.fastspring.productPathPlaceholder')}
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-fs-api-username">
                {t('settings.billingPayment.fastspring.apiUsername')}
              </Label>
              <Input
                id="billing-fs-api-username"
                value={fsApiUsername}
                onChange={(e) => {
                  setFsApiUsername(e.target.value)
                }}
                placeholder={t('settings.billingPayment.fastspring.apiUsernamePlaceholder')}
                autoComplete="off"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-fs-api-base">
                {t('settings.billingPayment.fastspring.apiBaseUrl')}
              </Label>
              <Input
                id="billing-fs-api-base"
                value={fsApiBaseUrl}
                onChange={(e) => {
                  setFsApiBaseUrl(e.target.value)
                }}
                placeholder="https://api.fastspring.com"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-fs-country">
                {t('settings.billingPayment.fastspring.defaultCountry')}
              </Label>
              <Input
                id="billing-fs-country"
                value={fsDefaultCountry}
                maxLength={2}
                onChange={(e) => {
                  setFsDefaultCountry(e.target.value)
                }}
                placeholder={t('settings.billingPayment.fastspring.defaultCountryPlaceholder')}
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-fs-locale">
                {t('settings.billingPayment.fastspring.defaultLocale')}
              </Label>
              <Input
                id="billing-fs-locale"
                value={fsDefaultLocale}
                maxLength={5}
                onChange={(e) => {
                  setFsDefaultLocale(e.target.value)
                }}
                placeholder={t('settings.billingPayment.fastspring.defaultLocalePlaceholder')}
                className="font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="billing-fs-api-password">
                {t('settings.billingPayment.fastspring.apiPassword')}
              </Label>
              <Input
                id="billing-fs-api-password"
                type="password"
                value={apiPassword}
                disabled={clearApiPassword}
                onChange={(e) => {
                  setApiPassword(e.target.value)
                }}
                placeholder={
                  fastspring?.api_password_set
                    ? t('settings.billingPayment.fastspring.apiPasswordPlaceholderSet')
                    : t('settings.billingPayment.fastspring.apiPasswordPlaceholder')
                }
                autoComplete="new-password"
              />
              {fastspring?.api_password_set && (
                <label className="text-muted-foreground flex cursor-pointer items-center gap-2 text-xs">
                  <Checkbox
                    checked={clearApiPassword}
                    onCheckedChange={(checked) => {
                      setClearApiPassword(checked === true)
                    }}
                  />
                  <span>{t('settings.billingPayment.fastspring.clearApiPassword')}</span>
                </label>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="billing-fs-webhook-secret">
                {t('settings.billingPayment.fastspring.webhookSecret')}
              </Label>
              <Input
                id="billing-fs-webhook-secret"
                type="password"
                value={webhookSecret}
                disabled={clearWebhookSecret}
                onChange={(e) => {
                  setWebhookSecret(e.target.value)
                }}
                placeholder={
                  fastspring?.webhook_secret_set
                    ? t('settings.billingPayment.fastspring.webhookSecretPlaceholderSet')
                    : t('settings.billingPayment.fastspring.webhookSecretPlaceholder')
                }
                autoComplete="new-password"
              />
              {fastspring?.webhook_secret_set && (
                <label className="text-muted-foreground flex cursor-pointer items-center gap-2 text-xs">
                  <Checkbox
                    checked={clearWebhookSecret}
                    onCheckedChange={(checked) => {
                      setClearWebhookSecret(checked === true)
                    }}
                  />
                  <span>{t('settings.billingPayment.fastspring.clearWebhookSecret')}</span>
                </label>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="billing-fs-webhook-url">
              {t('settings.billingPayment.fastspring.webhookUrl')}
            </Label>
            <div className="flex items-center gap-2">
              <Input
                id="billing-fs-webhook-url"
                readOnly
                value={data?.webhook_url ?? ''}
                className="font-mono text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={copyWebhookUrl}
              >
                {copiedWebhook ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                <span>{t('settings.billingPayment.fastspring.copyWebhookUrl')}</span>
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">
              {t('settings.billingPayment.fastspring.webhookUrlHint')}
            </p>
          </div>

        </CardContent>
      </Card>

      <div>
        <Button
          type="button"
          disabled={saveMutation.isPending}
          onClick={() => {
            saveMutation.mutate()
          }}
        >
          <Save className="size-4" />
          <span>{t('settings.billingPayment.saveBtn')}</span>
        </Button>
      </div>
    </div>
  )
}
