import { Boxes, MoreVertical, Pencil, Server, Trash2, Users } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import type { NodeGroup } from '@/types/api'
import { RegionFlag } from '@/components/region-flag'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

const MAX_PREVIEW_MEMBERS = 6

export interface NodeGroupCardProps {
  group: NodeGroup
  selected: boolean
  onSelectedChange: (checked: boolean) => void
  onEditBasic: () => void
  onEditMembers: () => void
  onEditUsers: () => void
  onDelete: () => void
}

/**
 * Card representation of a node group with member node previews and quick actions.
 */
export function NodeGroupCard({
  group,
  selected,
  onSelectedChange,
  onEditBasic,
  onEditMembers,
  onEditUsers,
  onDelete,
}: NodeGroupCardProps) {
  const { t } = useTranslation()
  const onlineCount = group.members.filter((m) => m.status === 'online').length
  const previewMembers = group.members.slice(0, MAX_PREVIEW_MEMBERS)
  const overflowCount = Math.max(0, group.members.length - previewMembers.length)

  return (
    <Card
      className={cn(
        'flex flex-col justify-between gap-3 py-4 transition-colors',
        selected && 'border-primary ring-primary/20 ring-1',
      )}
    >
      <CardHeader className="flex flex-row items-start justify-between gap-2 px-4 pb-0">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <Checkbox
            checked={selected}
            onCheckedChange={(value) => {
              onSelectedChange(!!value)
            }}
            aria-label={t('table.selectRow')}
            className="mt-1 shrink-0"
          />
          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={onEditBasic}
              className="flex max-w-full cursor-pointer items-center gap-2 text-left font-medium hover:underline"
            >
              <Boxes className="text-muted-foreground size-4 shrink-0" />
              <span className="truncate">{group.name}</span>
            </button>
            <p className="text-muted-foreground mt-0.5 truncate text-xs">
              {group.description || t('common.noDescription')}
            </p>
          </div>
        </div>

        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label={t('common.actions')}>
              <MoreVertical className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-40">
            <DropdownMenuItem onClick={onEditBasic}>
              <Pencil className="size-4" />
              <span>{t('nodeGroups.actions.edit')}</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onEditMembers}>
              <Server className="size-4" />
              <span>{t('nodeGroups.actions.manageMembers')}</span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onEditUsers}>
              <Users className="size-4" />
              <span>{t('nodeGroups.actions.manageUsers')}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={onDelete}>
              <Trash2 className="size-4" />
              <span>{t('nodeGroups.actions.delete')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </CardHeader>

      <CardContent className="px-4 py-0">
        <button
          type="button"
          onClick={onEditMembers}
          className="bg-muted/30 hover:bg-muted/50 block w-full cursor-pointer space-y-2 rounded-lg border px-3 py-2.5 text-left transition-colors"
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-muted-foreground font-medium">{t('nodeGroups.columns.members')}</span>
            <span className="text-muted-foreground font-mono tabular-nums">
              {group.members.length > 0
                ? t('nodeGroups.onlineRatio', { online: onlineCount, total: group.members.length })
                : t('nodeGroups.memberCount', { count: 0 })}
            </span>
          </div>

          {previewMembers.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {previewMembers.map((member) => (
                <Badge
                  key={member.id}
                  variant="outline"
                  className="bg-background/80 h-5 max-w-full gap-1 px-1.5 text-[11px] font-normal"
                >
                  <span
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      member.status === 'online'
                        ? 'bg-emerald-500'
                        : member.status === 'degraded'
                          ? 'bg-amber-500'
                          : 'bg-muted-foreground/45',
                    )}
                  />
                  <RegionFlag region={member.region} className="text-xs" />
                  <span className="truncate">{member.name}</span>
                </Badge>
              ))}
              {overflowCount > 0 && (
                <Badge variant="secondary" className="h-5 px-1.5 font-mono text-[11px]">
                  +{overflowCount}
                </Badge>
              )}
            </div>
          ) : (
            <div className="text-muted-foreground text-xs">{t('nodeGroups.noMembers')}</div>
          )}
        </button>
      </CardContent>

      <CardFooter className="flex items-center justify-between gap-2 border-t px-4 pt-3 pb-0">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onEditMembers}
            className="text-muted-foreground hover:text-foreground h-7 gap-1 px-2 font-mono text-xs tabular-nums"
          >
            <Server className="size-3.5" />
            <span>{group.member_count}</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onEditUsers}
            className={cn(
              'h-7 gap-1 px-2 font-mono text-xs tabular-nums',
              group.granted_user_count > 0
                ? 'text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Users className="size-3.5" />
            <span>{group.granted_user_count}</span>
          </Button>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onEditUsers}
            className="h-7 px-2.5 text-xs"
          >
            <Users className="size-3.5" />
            <span>{t('nodeGroups.actions.manageUsers')}</span>
          </Button>
        </div>
      </CardFooter>
    </Card>
  )
}
