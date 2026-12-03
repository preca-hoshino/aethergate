import { useState } from 'react'
import { Check, Copy, ExternalLink, Eye, EyeOff, Maximize2, QrCode, RotateCcw } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

export type SubscriptionFormat = 'mihomo' | 'singbox' | 'uri'

export interface PortalSubscriptionHubProps {
  subscriptionUrl: string
  isResetting: boolean
  onResetToken: () => void
}

function maskSubscriptionUrl(rawUrl: string): string {
  const marker = '/sub/'
  const idx = rawUrl.indexOf(marker)
  if (idx === -1) return rawUrl
  const prefix = rawUrl.slice(0, idx + marker.length)
  const rest = rawUrl.slice(idx + marker.length)
  const qIdx = rest.indexOf('?')
  const token = qIdx === -1 ? rest : rest.slice(0, qIdx)
  const query = qIdx === -1 ? '' : rest.slice(qIdx)
  if (token.length <= 6) {
    return `${prefix}••••••${query}`
  }
  return `${prefix}${token.slice(0, 4)}••••••••${token.slice(-4)}${query}`
}

function encodeBase64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const b of bytes) {
    binary += String.fromCharCode(b)
  }
  return btoa(binary)
}

function buildImportHref(format: SubscriptionFormat, url: string): string {
  if (format === 'mihomo') {
    return `clash://install-config?url=${encodeURIComponent(url)}&name=Aethergate`
  }
  if (format === 'singbox') {
    return `sing-box://import-remote-profile?url=${encodeURIComponent(url)}#Aethergate`
  }
  return `shadowrocket://add/sub://${encodeBase64Utf8(url)}?remark=Aethergate`
}

/**
 * Subscription distribution hub featuring format switching, masked URL copy, quick client import, and scannable QR code.
 */
export function PortalSubscriptionHub({
  subscriptionUrl,
  isResetting,
  onResetToken,
}: PortalSubscriptionHubProps) {
  const { t } = useTranslation()
  const [subFormat, setSubFormat] = useState<SubscriptionFormat>('mihomo')
  const [showUrl, setShowUrl] = useState(false)
  const [copied, setCopied] = useState(false)
  const [qrZoomOpen, setQrZoomOpen] = useState(false)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)

  const formattedSubUrl =
    subFormat === 'uri' ? subscriptionUrl : `${subscriptionUrl}?format=${subFormat}`
  const displayUrl = showUrl ? formattedSubUrl : maskSubscriptionUrl(formattedSubUrl)

  const formatLabel =
    subFormat === 'mihomo'
      ? t('portal.subscription.formats.mihomo')
      : subFormat === 'singbox'
        ? t('portal.subscription.formats.singbox')
        : t('portal.subscription.formats.uri')

  const importLabel =
    subFormat === 'mihomo'
      ? t('portal.subscription.importClash')
      : subFormat === 'singbox'
        ? t('portal.subscription.importSingbox')
        : t('portal.subscription.importShadowrocket')

  const copySubscriptionUrl = () => {
    void navigator.clipboard.writeText(formattedSubUrl)
    setCopied(true)
    toast.success(t('portal.subscription.copiedToast', { format: formatLabel }))
    window.setTimeout(() => {
      setCopied(false)
    }, 1800)
  }

  return (
    <>
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle className="flex items-center gap-2 text-base">
            <QrCode className="size-4" />
            <span>{t('portal.subscription.title')}</span>
          </CardTitle>
          <Tabs
            value={subFormat}
            onValueChange={(v) => {
              setSubFormat(v as SubscriptionFormat)
            }}
          >
            <TabsList>
              <TabsTrigger value="mihomo">{t('portal.subscription.formats.mihomo')}</TabsTrigger>
              <TabsTrigger value="singbox">{t('portal.subscription.formats.singbox')}</TabsTrigger>
              <TabsTrigger value="uri">{t('portal.subscription.formats.uri')}</TabsTrigger>
            </TabsList>
          </Tabs>
        </CardHeader>

        <CardContent className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Input readOnly value={displayUrl} className="pe-9 font-mono text-xs" />
                <button
                  type="button"
                  aria-label={t('portal.subscription.toggleUrl')}
                  title={t('portal.subscription.toggleUrl')}
                  onClick={() => {
                    setShowUrl((prev) => !prev)
                  }}
                  className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-0.5 transition-colors"
                >
                  {showUrl ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                </button>
              </div>
              <Button onClick={copySubscriptionUrl} className="shrink-0">
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                <span>
                  {copied ? t('portal.subscription.copiedBtn') : t('portal.subscription.copyBtn')}
                </span>
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="outline" size="sm">
                <a href={buildImportHref(subFormat, formattedSubUrl)}>
                  <ExternalLink className="size-3.5" />
                  <span>{importLabel}</span>
                </a>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setQrZoomOpen(true)
                }}
              >
                <Maximize2 className="size-3.5" />
                <span>{t('portal.subscription.zoomQr')}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-foreground"
                disabled={isResetting}
                onClick={() => {
                  setResetConfirmOpen(true)
                }}
              >
                <RotateCcw className="size-3.5" />
                <span>{t('portal.subscription.resetBtn')}</span>
              </Button>
            </div>
          </div>

          <button
            type="button"
            aria-label={t('portal.subscription.zoomQr')}
            onClick={() => {
              setQrZoomOpen(true)
            }}
            className="flex shrink-0 cursor-pointer flex-col items-center gap-1.5 self-center rounded-xl border bg-white p-2.5 shadow-xs transition-transform hover:scale-[1.02]"
          >
            <QRCodeSVG value={formattedSubUrl} size={116} />
          </button>
        </CardContent>
      </Card>

      <Dialog open={qrZoomOpen} onOpenChange={setQrZoomOpen}>
        <DialogContent className="sm:max-w-xs">
          <DialogHeader>
            <DialogTitle className="flex items-center justify-between gap-2 pr-6">
              <span>{t('portal.subscription.title')}</span>
              <Badge variant="outline">{formatLabel}</Badge>
            </DialogTitle>
          </DialogHeader>
          <div className="flex flex-col items-center gap-4 py-2">
            <div className="rounded-xl border bg-white p-4 shadow-xs">
              <QRCodeSVG value={formattedSubUrl} size={224} />
            </div>
            <Button onClick={copySubscriptionUrl} className="w-full">
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              <span>
                {copied ? t('portal.subscription.copiedBtn') : t('portal.subscription.copyBtn')}
              </span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={resetConfirmOpen}
        onOpenChange={setResetConfirmOpen}
        title={t('portal.subscription.resetTitle')}
        desc={t('portal.subscription.resetDesc')}
        confirmText={t('portal.subscription.resetBtn')}
        destructive
        isLoading={isResetting}
        handleConfirm={() => {
          setResetConfirmOpen(false)
          onResetToken()
        }}
      />
    </>
  )
}
