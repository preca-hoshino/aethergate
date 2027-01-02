import { RotateCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'

export function BillingLoadError({ retry }: { retry: () => void }) {
  const { t } = useTranslation()
  return (
    <div
      role="alert"
      className="text-muted-foreground flex items-center justify-center gap-2 rounded-lg border py-6 text-sm"
    >
      {t('billing.loadError')}
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="size-8"
        title={t('common.refresh')}
        aria-label={t('common.refresh')}
        onClick={retry}
      >
        <RotateCw />
      </Button>
    </div>
  )
}
