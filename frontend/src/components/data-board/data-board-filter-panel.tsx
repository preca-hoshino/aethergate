import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EntitySelectorList } from './entity-selector-list'
import type {
  DataBoardCapabilities,
  MeasureKind,
  SelectableEntity,
  SeriesDimension,
} from './types'

interface DataBoardFilterPanelProps {
  capabilities: DataBoardCapabilities
  seriesBy: SeriesDimension
  aggregateSelected: boolean
  measure: MeasureKind
  userItems: ReadonlyArray<SelectableEntity>
  nodeItems: ReadonlyArray<SelectableEntity>
  selectedUserCount: number
  totalUserCount: number
  selectedNodeCount: number
  totalNodeCount: number
  isUserFiltered: boolean
  isNodeFiltered: boolean
  onToggleUser: (id: string) => void
  onToggleNode: (id: string) => void
  onSelectOnlyUser: (id: string) => void
  onSelectOnlyNode: (id: string) => void
  onSelectAllUsers: () => void
  onSelectAllNodes: () => void
  onClearUsers: () => void
  onClearNodes: () => void
  onSelectActiveUsers: () => void
  onSelectActiveNodes: () => void
}

export function DataBoardFilterPanel({
  capabilities,
  seriesBy,
  aggregateSelected,
  measure,
  userItems,
  nodeItems,
  selectedUserCount,
  totalUserCount,
  selectedNodeCount,
  totalNodeCount,
  isUserFiltered,
  isNodeFiltered,
  onToggleUser,
  onToggleNode,
  onSelectOnlyUser,
  onSelectOnlyNode,
  onSelectAllUsers,
  onSelectAllNodes,
  onClearUsers,
  onClearNodes,
  onSelectActiveUsers,
  onSelectActiveNodes,
}: DataBoardFilterPanelProps) {
  const { t } = useTranslation()
  const [activeTab, setActiveTab] = useState<'users' | 'nodes'>(
    capabilities.canSelectUsers && seriesBy === 'user' ? 'users' : 'nodes',
  )

  useEffect(() => {
    if (!capabilities.canSelectUsers) {
      setActiveTab('nodes')
      return
    }
    setActiveTab(seriesBy === 'user' ? 'users' : 'nodes')
  }, [capabilities.canSelectUsers, seriesBy])

  const userIndicatorMode =
    aggregateSelected || seriesBy !== 'user' ? 'checkbox' : 'legend'
  const nodeIndicatorMode =
    aggregateSelected || seriesBy !== 'node' ? 'checkbox' : 'legend'

  const showUsersTab = capabilities.canSelectUsers && activeTab === 'users'

  return (
    <div className="flex h-80 flex-col gap-3 lg:h-[540px]">
      {capabilities.canSelectUsers ? (
        <Tabs
          value={activeTab}
          onValueChange={(v) => {
            setActiveTab(v as 'users' | 'nodes')
          }}
        >
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="users" className="gap-1.5 text-xs">
              <span>{t('dataBoard.tabs.users')}</span>
              <span className="text-muted-foreground font-mono text-[11px]">
                {selectedUserCount}/{totalUserCount}
              </span>
              {isUserFiltered && <span className="bg-primary size-1.5 rounded-full" />}
            </TabsTrigger>
            <TabsTrigger value="nodes" className="gap-1.5 text-xs">
              <span>{t('dataBoard.tabs.nodes')}</span>
              <span className="text-muted-foreground font-mono text-[11px]">
                {selectedNodeCount}/{totalNodeCount}
              </span>
              {isNodeFiltered && <span className="bg-primary size-1.5 rounded-full" />}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      ) : (
        <div className="flex h-9 items-center justify-between border-b pb-1 text-xs font-medium">
          <span>{t('dataBoard.tabs.nodes')}</span>
          <span className="text-muted-foreground font-mono">
            {selectedNodeCount}/{totalNodeCount}
          </span>
        </div>
      )}

      {showUsersTab ? (
        <EntitySelectorList
          items={userItems}
          indicatorMode={userIndicatorMode}
          measure={measure}
          searchPlaceholder={t('dataBoard.filter.searchUsers')}
          onToggle={onToggleUser}
          onSelectOnly={onSelectOnlyUser}
          onSelectAll={onSelectAllUsers}
          onClear={onClearUsers}
          onSelectActive={onSelectActiveUsers}
        />
      ) : (
        <EntitySelectorList
          items={nodeItems}
          indicatorMode={nodeIndicatorMode}
          measure={measure}
          searchPlaceholder={t('dataBoard.filter.searchNodes')}
          onToggle={onToggleNode}
          onSelectOnly={onSelectOnlyNode}
          onSelectAll={onSelectAllNodes}
          onClear={onClearNodes}
          onSelectActive={onSelectActiveNodes}
        />
      )}
    </div>
  )
}
