import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import { ArrowLeft, KeyRound, Pencil, Plus, RefreshCw, Save, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'
import { formatNodeRegionSummary } from '@/lib/region'
import type { NodeDetail, NodeInboundSpec, NodeSummary, ProtocolType, TlsProfile } from '@/types/api'
import { AgentConfigSnippet } from '@/components/agent-config-snippet'
import { ConfirmDialog } from '@/components/confirm-dialog'
import { NodeBasicDialog } from '@/components/node-basic-dialog'
import { RegionFlag } from '@/components/region-flag'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

function ss2022KeyLen(method: string): number {
  return method.includes('aes-128') ? 16 : 32
}

function randomSs2022Psk(bytes = 16): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes))
  return btoa(String.fromCharCode(...raw))
}

function defaultInboundFor(protocol: ProtocolType, host: string): NodeInboundSpec {
  const id = crypto.randomUUID()
  switch (protocol) {
    case 'vless_reality':
      return {
        id,
        protocol,
        tag: 'in-vless-443',
        enabled: true,
        listen: '::',
        listen_port: 443,
        port_hopping_range: null,
        sort_order: 0,
        protocol_config: {
          protocol: 'vless_reality',
          server_name: 'www.microsoft.com',
          handshake_server: 'www.microsoft.com',
          handshake_port: 443,
          private_key: '',
          public_key: '',
          short_ids: ['0123456789abcdef'],
          flow: 'xtls-rprx-vision',
          fingerprint: 'chrome',
        },
      }
    case 'hysteria2':
      return {
        id,
        protocol,
        tag: 'in-hy2-443',
        enabled: true,
        listen: '::',
        listen_port: 443,
        port_hopping_range: null,
        sort_order: 1,
        protocol_config: {
          protocol: 'hysteria2',
          up_mbps: 200,
          down_mbps: 500,
          ignore_client_bandwidth: false,
          obfs: null,
          masquerade: `https://${host}`,
          alpn: ['h3'],
        },
      }
    case 'tuic':
      return {
        id,
        protocol,
        tag: 'in-tuic-8443',
        enabled: true,
        listen: '::',
        listen_port: 8443,
        port_hopping_range: null,
        sort_order: 2,
        protocol_config: {
          protocol: 'tuic',
          congestion_control: 'bbr',
          udp_relay_mode: 'native',
          zero_rtt_handshake: false,
          auth_timeout: '3s',
          heartbeat: '10s',
          alpn: ['h3'],
        },
      }
    case 'anytls':
      return {
        id,
        protocol,
        tag: 'in-anytls-9443',
        enabled: true,
        listen: '::',
        listen_port: 9443,
        port_hopping_range: null,
        sort_order: 3,
        protocol_config: {
          protocol: 'anytls',
          padding_scheme: [],
        },
      }
    case 'shadowsocks':
      return {
        id,
        protocol,
        tag: 'in-ss-50009',
        enabled: true,
        listen: '::',
        listen_port: 50009,
        port_hopping_range: null,
        sort_order: 4,
        protocol_config: {
          protocol: 'shadowsocks',
          method: '2022-blake3-aes-128-gcm',
          server_psk: randomSs2022Psk(),
        },
      }
  }
}

interface DnsRouteForm {
  dns_server: string
  dns_server_name: string
  dns_strategy: string
  hijack_dns: boolean
  auto_detect_interface: boolean
  reject_private_ip: boolean
}

type OutboundType = 'direct' | 'vless' | 'hysteria2' | 'tuic' | 'anytls' | 'shadowsocks'

interface CustomOutboundItem {
  type: OutboundType
  tag: string
  bind_interface?: string
  routing_mark?: number
  server?: string
  server_port?: number
  uuid?: string
  password?: string
  flow?: string
  server_name?: string
  insecure?: boolean
  fingerprint?: string
  public_key?: string
  short_id?: string
  server_ports?: string[]
  congestion_control?: string
  udp_relay_mode?: string
  zero_rtt_handshake?: boolean
  heartbeat?: string
  alpn?: string[]
  method?: string
  server_psk?: string
}

const OUTBOUND_TYPES: ReadonlyArray<OutboundType> = ['direct', 'vless', 'hysteria2', 'tuic', 'anytls', 'shadowsocks']

function isOutboundType(raw: unknown): raw is OutboundType {
  return typeof raw === 'string' && OUTBOUND_TYPES.includes(raw as OutboundType)
}

function defaultOutboundFor(type: OutboundType): CustomOutboundItem {
  switch (type) {
    case 'direct':
      return { type: 'direct', tag: 'direct-campus', bind_interface: 'wan', routing_mark: 262144 }
    case 'vless':
      return {
        type: 'vless',
        tag: 'relay-vless',
        server: '',
        server_port: 40000,
        uuid: '',
        flow: 'xtls-rprx-vision',
        fingerprint: 'chrome',
        public_key: '',
        short_id: '0123456789abcdef',
        insecure: false,
      }
    case 'hysteria2':
      return {
        type: 'hysteria2',
        tag: 'relay-hy2',
        server: '',
        server_port: 40001,
        password: '',
        insecure: false,
        alpn: ['h3'],
      }
    case 'tuic':
      return {
        type: 'tuic',
        tag: 'relay-tuic',
        server: '',
        server_port: 40006,
        uuid: '',
        password: '',
        congestion_control: 'bbr',
        udp_relay_mode: 'native',
        zero_rtt_handshake: false,
        heartbeat: '10s',
        insecure: false,
        alpn: ['h3'],
      }
    case 'anytls':
      return {
        type: 'anytls',
        tag: 'relay-anytls',
        server: '',
        server_port: 40008,
        password: '',
        insecure: false,
      }
    case 'shadowsocks':
      return {
        type: 'shadowsocks',
        tag: 'relay-ss2022',
        server: '',
        server_port: 50009,
        method: '2022-blake3-aes-128-gcm',
        password: '',
        server_psk: '',
      }
  }
}

function trimmedOrUndefined(raw?: string): string | undefined {
  const trimmed = raw?.trim()
  return trimmed ? trimmed : undefined
}

function serializeOutbound(ob: CustomOutboundItem): Record<string, unknown> {
  const bindInterface = trimmedOrUndefined(ob.bind_interface)
  const base: Record<string, unknown> = {
    type: ob.type,
    tag: ob.tag.trim(),
    ...(bindInterface ? { bind_interface: bindInterface } : {}),
    ...(ob.routing_mark !== undefined ? { routing_mark: ob.routing_mark } : {}),
  }
  if (ob.type === 'direct') {
    return base
  }
  const serverName = trimmedOrUndefined(ob.server_name)
  const relayBase: Record<string, unknown> = {
    ...base,
    server: ob.server?.trim() ?? '',
    server_port: ob.server_port ?? 443,
    ...(serverName ? { server_name: serverName } : {}),
    insecure: ob.insecure ?? false,
  }
  switch (ob.type) {
    case 'vless': {
      const flow = trimmedOrUndefined(ob.flow)
      const fingerprint = trimmedOrUndefined(ob.fingerprint)
      const publicKey = trimmedOrUndefined(ob.public_key)
      const shortId = trimmedOrUndefined(ob.short_id)
      return {
        ...relayBase,
        uuid: ob.uuid?.trim() ?? '',
        ...(flow ? { flow } : {}),
        ...(fingerprint ? { fingerprint } : {}),
        ...(publicKey ? { public_key: publicKey } : {}),
        ...(shortId ? { short_id: shortId } : {}),
      }
    }
    case 'hysteria2':
      return {
        ...relayBase,
        password: ob.password ?? '',
        ...(ob.server_ports?.length ? { server_ports: ob.server_ports } : {}),
        alpn: ob.alpn?.length ? ob.alpn : ['h3'],
      }
    case 'tuic': {
      const cc = trimmedOrUndefined(ob.congestion_control)
      const udpMode = trimmedOrUndefined(ob.udp_relay_mode)
      const heartbeat = trimmedOrUndefined(ob.heartbeat)
      return {
        ...relayBase,
        uuid: ob.uuid?.trim() ?? '',
        password: ob.password ?? '',
        ...(cc ? { congestion_control: cc } : {}),
        ...(udpMode ? { udp_relay_mode: udpMode } : {}),
        zero_rtt_handshake: ob.zero_rtt_handshake ?? false,
        ...(heartbeat ? { heartbeat } : {}),
        ...(ob.alpn?.length ? { alpn: ob.alpn } : {}),
      }
    }
    case 'anytls':
      return {
        ...relayBase,
        password: ob.password ?? '',
        ...(ob.alpn?.length ? { alpn: ob.alpn } : {}),
      }
    case 'shadowsocks': {
      const plainBase = { ...relayBase }
      delete plainBase.server_name
      delete plainBase.insecure
      return {
        ...plainBase,
        method: ob.method?.trim() || '2022-blake3-aes-128-gcm',
        server_psk: ob.server_psk?.trim() ?? '',
        password: ob.password ?? '',
      }
    }
  }
}

function parseStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined
  }
  const items = raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
  return items.length > 0 ? items : undefined
}

function parseDnsRoute(raw: Record<string, unknown>): DnsRouteForm {
  return {
    dns_server: typeof raw.dns_server === 'string' ? raw.dns_server : '',
    dns_server_name: typeof raw.dns_server_name === 'string' ? raw.dns_server_name : '',
    dns_strategy: typeof raw.dns_strategy === 'string' ? raw.dns_strategy : '',
    hijack_dns: typeof raw.hijack_dns === 'boolean' ? raw.hijack_dns : true,
    auto_detect_interface: typeof raw.auto_detect_interface === 'boolean' ? raw.auto_detect_interface : true,
    reject_private_ip: typeof raw.reject_private_ip === 'boolean' ? raw.reject_private_ip : true,
  }
}

function parseOutbounds(raw: Array<Record<string, unknown>>): CustomOutboundItem[] {
  return raw.map((ob) => ({
    type: isOutboundType(ob.type) ? ob.type : 'direct',
    tag: typeof ob.tag === 'string' ? ob.tag : '',
    bind_interface: typeof ob.bind_interface === 'string' ? ob.bind_interface : undefined,
    routing_mark: typeof ob.routing_mark === 'number' ? ob.routing_mark : undefined,
    server: typeof ob.server === 'string' ? ob.server : undefined,
    server_port: typeof ob.server_port === 'number' ? ob.server_port : undefined,
    uuid: typeof ob.uuid === 'string' ? ob.uuid : undefined,
    password: typeof ob.password === 'string' ? ob.password : undefined,
    flow: typeof ob.flow === 'string' ? ob.flow : undefined,
    server_name: typeof ob.server_name === 'string' ? ob.server_name : undefined,
    insecure: typeof ob.insecure === 'boolean' ? ob.insecure : false,
    fingerprint: typeof ob.fingerprint === 'string' ? ob.fingerprint : undefined,
    public_key: typeof ob.public_key === 'string' ? ob.public_key : undefined,
    short_id: typeof ob.short_id === 'string' ? ob.short_id : undefined,
    server_ports: parseStringList(ob.server_ports),
    congestion_control: typeof ob.congestion_control === 'string' ? ob.congestion_control : undefined,
    udp_relay_mode: typeof ob.udp_relay_mode === 'string' ? ob.udp_relay_mode : undefined,
    zero_rtt_handshake: typeof ob.zero_rtt_handshake === 'boolean' ? ob.zero_rtt_handshake : false,
    heartbeat: typeof ob.heartbeat === 'string' ? ob.heartbeat : undefined,
    alpn: parseStringList(ob.alpn),
    method: typeof ob.method === 'string' ? ob.method : undefined,
    server_psk: typeof ob.server_psk === 'string' ? ob.server_psk : undefined,
  }))
}

export function NodeDetailPage() {
  const { t } = useTranslation()
  const { nodeId } = useParams({ from: '/nodes/$nodeId' })
  const queryClient = useQueryClient()

  const { data: node, isLoading } = useQuery({
    queryKey: ['node-detail', nodeId],
    queryFn: () => api.get<NodeDetail>(`/api/v1/nodes/${nodeId}`),
  })
  const { data: allNodes = [] } = useQuery({
    queryKey: ['nodes'],
    queryFn: () => api.get<NodeSummary[]>('/api/v1/nodes'),
  })

  const [inbounds, setInbounds] = useState<NodeInboundSpec[]>([])
  const [tls, setTls] = useState<TlsProfile>({
    mode: 'self_signed',
    server_name: '',
    cert_path: '/etc/aethergate/certs/fullchain.pem',
    key_path: '/etc/aethergate/certs/privkey.pem',
  })
  const [dnsRoute, setDnsRoute] = useState<DnsRouteForm>({
    dns_server: '',
    dns_server_name: '',
    dns_strategy: '',
    hijack_dns: true,
    auto_detect_interface: true,
    reject_private_ip: true,
  })
  const [outbounds, setOutbounds] = useState<CustomOutboundItem[]>([])
  const [addProto, setAddProto] = useState<ProtocolType>('vless_reality')
  const [addOutboundType, setAddOutboundType] = useState<OutboundType>('vless')
  const [rotateOpen, setRotateOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)

  const updateOutbound = (idx: number, patch: Partial<CustomOutboundItem>) => {
    setOutbounds((prev) => prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)))
  }

  useEffect(() => {
    if (node) {
      setInbounds(node.inbounds)
      setTls(node.tls_profile)
      setDnsRoute(parseDnsRoute(node.dns_route))
      setOutbounds(parseOutbounds(node.outbounds))
    }
  }, [node])

  const saveInboundsMutation = useMutation({
    mutationFn: () => {
      const normalized = inbounds.map((ib, idx) => {
        const restCfg = { ...ib.protocol_config }
        delete restCfg.type
        return {
          ...ib,
          sort_order: idx,
          protocol_config: {
            ...restCfg,
            protocol: ib.protocol,
          },
        }
      })
      return api.put<{ config_revision: number }>(`/api/v1/nodes/${nodeId}/inbounds`, {
        inbounds: normalized,
      })
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['node-detail', nodeId] })
      toast.success(t('nodeDetail.inbounds.savedToast', { rev: res.config_revision }))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const saveTlsMutation = useMutation({
    mutationFn: () => api.put<{ config_revision: number }>(`/api/v1/nodes/${nodeId}/tls-profile`, tls),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['node-detail', nodeId] })
      toast.success(t('nodeDetail.tls.savedToast', { rev: res.config_revision }))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const saveRoutingMutation = useMutation({
    mutationFn: () => {
      const nextDns: Record<string, unknown> = {
        hijack_dns: dnsRoute.hijack_dns,
        auto_detect_interface: dnsRoute.auto_detect_interface,
        reject_private_ip: dnsRoute.reject_private_ip,
      }
      if (dnsRoute.dns_server.trim()) {
        nextDns.dns_server = dnsRoute.dns_server.trim()
      }
      if (dnsRoute.dns_server_name.trim()) {
        nextDns.dns_server_name = dnsRoute.dns_server_name.trim()
      }
      if (dnsRoute.dns_strategy.trim()) {
        nextDns.dns_strategy = dnsRoute.dns_strategy.trim()
      }

      const nextOutbounds: Array<Record<string, unknown>> = outbounds
        .filter((ob) => ob.tag.trim().length > 0)
        .map(serializeOutbound)

      return api.patch(`/api/v1/nodes/${nodeId}`, {
        dns_route: nextDns,
        outbounds: nextOutbounds,
      })
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['node-detail', nodeId] })
      toast.success(t('nodeDetail.routing.savedToast'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const reloadMutation = useMutation({
    mutationFn: () => api.post(`/api/v1/nodes/${nodeId}/commands`, { action: 'reload_singbox' }),
    onSuccess: () => {
      toast.success(t('nodeDetail.reloadDispatched'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const rotateSecretMutation = useMutation({
    mutationFn: () => api.post(`/api/v1/nodes/${nodeId}/rotate-secret`),
    onSuccess: () => {
      setRotateOpen(false)
      void queryClient.invalidateQueries({ queryKey: ['node-detail', nodeId] })
      toast.success(t('nodes.secretRotated'))
    },
    onError: (err: Error) => {
      toast.error(err.message)
    },
  })

  const genRealityKeypair = async (idx: number) => {
    try {
      const pair = await api.post<{ private_key: string; public_key: string }>('/api/v1/nodes/reality-keypair')
      setInbounds((prev) =>
        prev.map((item, i) =>
          i === idx
            ? {
                ...item,
                protocol_config: {
                  ...item.protocol_config,
                  private_key: pair.private_key,
                  public_key: pair.public_key,
                },
              }
            : item,
        ),
      )
      toast.success(t('nodeDetail.inbounds.generatedKeypairToast'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('nodeDetail.inbounds.generateKeypairFailed'))
    }
  }

  if (isLoading || !node) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-9 w-40" />
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-80 w-full rounded-xl" />
      </div>
    )
  }

  const statusBadgeVariant =
    node.status === 'online' ? 'success' : node.status === 'degraded' ? 'warning' : 'secondary'
  const statusLabel =
    node.status === 'online'
      ? t('common.online')
      : node.status === 'degraded'
        ? t('common.degraded')
        : t('common.offline')

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <Button asChild variant="ghost" size="sm" className="-ms-2.5 h-7 px-2.5 text-muted-foreground">
            <Link to="/nodes">
              <ArrowLeft className="size-3.5" />
              <span>{t('nodeDetail.backToNodes')}</span>
            </Link>
          </Button>
          <div className="flex items-center gap-2">
            <RegionFlag region={node.region} className="text-2xl" showFallback />
            <h1 className="text-2xl font-bold tracking-tight">{node.name}</h1>
            <Badge variant={statusBadgeVariant}>{statusLabel}</Badge>
          </div>
          <p className="text-muted-foreground font-mono text-xs">
            {(() => {
              const regionSummary = formatNodeRegionSummary(node.region, node.location)
              return regionSummary ? `${regionSummary} · ` : ''
            })()}
            {t('nodeDetail.metaSummary', {
              host: node.host,
              cfgRev: node.config_revision,
              userRev: node.user_revision,
            })}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            onClick={() => {
              setEditOpen(true)
            }}
          >
            <Pencil className="size-4" />
            <span>{t('nodes.actions.edit')}</span>
          </Button>
          <Button
            variant="outline"
            disabled={reloadMutation.isPending}
            onClick={() => {
              reloadMutation.mutate()
            }}
          >
            <RefreshCw className="size-4" />
            <span>{t('nodeDetail.reloadSingbox')}</span>
          </Button>
        </div>
      </div>

      <Tabs defaultValue="inbounds" className="space-y-4">
        <TabsList>
          <TabsTrigger value="inbounds">
            {t('nodeDetail.tabs.inbounds')} ({inbounds.length})
          </TabsTrigger>
          <TabsTrigger value="tls">{t('nodeDetail.tabs.tls')}</TabsTrigger>
          <TabsTrigger value="routing">{t('nodeDetail.tabs.routing')}</TabsTrigger>
          <TabsTrigger value="agent">{t('nodeDetail.tabs.agent')}</TabsTrigger>
        </TabsList>

        <TabsContent value="inbounds">
          <Card>
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle>{t('nodeDetail.inbounds.title')}</CardTitle>
                <CardDescription>{t('nodeDetail.inbounds.desc')}</CardDescription>
              </div>
              <div className="flex items-center gap-2">
                <Select
                  value={addProto}
                  onValueChange={(v) => {
                    setAddProto(v as ProtocolType)
                  }}
                >
                  <SelectTrigger className="w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="vless_reality">VLESS Reality</SelectItem>
                    <SelectItem value="hysteria2">Hysteria 2</SelectItem>
                    <SelectItem value="tuic">TUIC v5</SelectItem>
                    <SelectItem value="anytls">AnyTLS</SelectItem>
                    <SelectItem value="shadowsocks">Shadowsocks 2022</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setInbounds((prev) => [...prev, defaultInboundFor(addProto, node.host)])
                  }}
                >
                  <Plus className="size-4" />
                  <span>{t('nodeDetail.inbounds.addBtn')}</span>
                </Button>
              </div>
            </CardHeader>

            <CardContent className="space-y-4">
              {inbounds.length === 0 && (
                <div className="text-muted-foreground rounded-lg border border-dashed py-10 text-center text-sm">
                  {t('nodeDetail.inbounds.empty')}
                </div>
              )}

              {inbounds.map((ib, idx) => (
                <div key={ib.id || `${ib.tag}-${idx}`} className="space-y-3 rounded-lg border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge>{ib.protocol}</Badge>
                      <Badge variant="outline">
                        {ib.protocol === 'vless_reality' || ib.protocol === 'anytls' || ib.protocol === 'shadowsocks' ? 'TCP' : 'UDP'}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1.5 text-xs">
                        <span>{t('common.enabled')}</span>
                        <Switch
                          checked={ib.enabled}
                          onCheckedChange={(checked) => {
                            setInbounds((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, enabled: checked } : x)),
                            )
                          }}
                        />
                      </label>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={t('common.delete')}
                        onClick={() => {
                          setInbounds((prev) => prev.filter((_, i) => i !== idx))
                        }}
                      >
                        <Trash2 className="text-destructive size-4" />
                      </Button>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-4">
                    <div className="space-y-1">
                      <Label className="text-xs">{t('nodeDetail.inbounds.tag')}</Label>
                      <Input
                        value={ib.tag}
                        onChange={(e) => {
                          setInbounds((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, tag: e.target.value } : x)),
                          )
                        }}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">{t('nodeDetail.inbounds.listenPort')}</Label>
                      <Input
                        type="number"
                        value={ib.listen_port}
                        onChange={(e) => {
                          setInbounds((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, listen_port: Number(e.target.value) } : x,
                            ),
                          )
                        }}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">{t('nodeDetail.inbounds.portHopping')}</Label>
                      <Input
                        placeholder="20000-30000"
                        value={ib.port_hopping_range ?? ''}
                        onChange={(e) => {
                          setInbounds((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, port_hopping_range: e.target.value || null } : x,
                            ),
                          )
                        }}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">{t('nodeDetail.inbounds.outboundTag')}</Label>
                      <Input
                        placeholder={t('nodeDetail.inbounds.outboundPlaceholder')}
                        value={ib.outbound_tag ?? ''}
                        onChange={(e) => {
                          setInbounds((prev) =>
                            prev.map((x, i) =>
                              i === idx ? { ...x, outbound_tag: e.target.value || null } : x,
                            ),
                          )
                        }}
                      />
                    </div>
                  </div>

                  {ib.protocol === 'vless_reality' && (
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1">
                        <Label className="text-xs">{t('nodeDetail.inbounds.realitySni')}</Label>
                        <Input
                          value={
                            typeof ib.protocol_config.server_name === 'string'
                              ? ib.protocol_config.server_name
                              : ''
                          }
                          onChange={(e) => {
                            setInbounds((prev) =>
                              prev.map((x, i) =>
                                i === idx
                                  ? {
                                      ...x,
                                      protocol_config: {
                                        ...x.protocol_config,
                                        server_name: e.target.value,
                                        handshake_server: e.target.value,
                                      },
                                    }
                                  : x,
                              ),
                            )
                          }}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t('nodeDetail.inbounds.privateKey')}</Label>
                        <Input
                          value={
                            typeof ib.protocol_config.private_key === 'string'
                              ? ib.protocol_config.private_key
                              : ''
                          }
                          onChange={(e) => {
                            setInbounds((prev) =>
                              prev.map((x, i) =>
                                i === idx
                                  ? {
                                      ...x,
                                      protocol_config: {
                                        ...x.protocol_config,
                                        private_key: e.target.value,
                                      },
                                    }
                                  : x,
                              ),
                            )
                          }}
                        />
                      </div>
                      <div className="flex items-end gap-2">
                        <div className="flex-1 space-y-1">
                          <Label className="text-xs">{t('nodeDetail.inbounds.publicKey')}</Label>
                          <Input
                            value={
                              typeof ib.protocol_config.public_key === 'string'
                                ? ib.protocol_config.public_key
                                : ''
                            }
                            onChange={(e) => {
                              setInbounds((prev) =>
                                prev.map((x, i) =>
                                  i === idx
                                    ? {
                                        ...x,
                                        protocol_config: {
                                          ...x.protocol_config,
                                          public_key: e.target.value,
                                        },
                                      }
                                    : x,
                                ),
                              )
                            }}
                          />
                        </div>
                        <Button
                          variant="outline"
                          size="icon"
                          title={t('nodeDetail.inbounds.generateKeypair')}
                          aria-label={t('nodeDetail.inbounds.generateKeypair')}
                          onClick={() => {
                            void genRealityKeypair(idx)
                          }}
                        >
                          <KeyRound className="size-4" />
                        </Button>
                      </div>
                    </div>
                  )}

                  {ib.protocol === 'hysteria2' && (() => {
                    const obfs = (
                      typeof ib.protocol_config.obfs === 'object' && ib.protocol_config.obfs !== null
                        ? ib.protocol_config.obfs
                        : null
                    ) as {
                      type?: string
                      password?: string
                      min_packet_size?: number
                      max_packet_size?: number
                    } | null
                    const obfsType = typeof obfs?.type === 'string' && obfs.type ? obfs.type : 'none'
                    const updateObfs = (next: Record<string, unknown> | null) => {
                      setInbounds((prev) =>
                        prev.map((x, i) =>
                          i === idx
                            ? { ...x, protocol_config: { ...x.protocol_config, obfs: next } }
                            : x,
                        ),
                      )
                    }
                    return (
                      <div className="grid gap-3 sm:grid-cols-4">
                        <div className="space-y-1">
                          <Label className="text-xs">Obfs Type</Label>
                          <Select
                            value={obfsType}
                            onValueChange={(v) => {
                              if (v === 'none') {
                                updateObfs(null)
                              } else {
                                updateObfs({
                                  type: v,
                                  password: obfs?.password ?? '',
                                  ...(v === 'gecko'
                                    ? {
                                        min_packet_size: obfs?.min_packet_size ?? 512,
                                        max_packet_size: obfs?.max_packet_size ?? 1200,
                                      }
                                    : {}),
                                })
                              }
                            }}
                          >
                            <SelectTrigger>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">none</SelectItem>
                              <SelectItem value="salamander">salamander</SelectItem>
                              <SelectItem value="gecko">gecko (sing-box 1.14+)</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        {obfsType !== 'none' && (
                          <div className="space-y-1">
                            <Label className="text-xs">Obfs Password</Label>
                            <Input
                              value={obfs?.password ?? ''}
                              onChange={(e) => {
                                updateObfs({ ...(obfs ?? {}), type: obfsType, password: e.target.value })
                              }}
                            />
                          </div>
                        )}
                        {obfsType === 'gecko' && (
                          <>
                            <div className="space-y-1">
                              <Label className="text-xs">Min Packet Size</Label>
                              <Input
                                type="number"
                                value={obfs?.min_packet_size ?? 512}
                                onChange={(e) => {
                                  updateObfs({
                                    ...(obfs ?? {}),
                                    type: 'gecko',
                                    password: obfs?.password ?? '',
                                    min_packet_size: Number(e.target.value) || 512,
                                  })
                                }}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-xs">Max Packet Size</Label>
                              <Input
                                type="number"
                                value={obfs?.max_packet_size ?? 1200}
                                onChange={(e) => {
                                  updateObfs({
                                    ...(obfs ?? {}),
                                    type: 'gecko',
                                    password: obfs?.password ?? '',
                                    max_packet_size: Number(e.target.value) || 1200,
                                  })
                                }}
                              />
                            </div>
                          </>
                        )}
                      </div>
                    )
                  })()}

                  {ib.protocol === 'shadowsocks' && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-xs">{t('nodeDetail.inbounds.ssMethod')}</Label>
                        <Select
                          value={
                            typeof ib.protocol_config.method === 'string'
                              ? ib.protocol_config.method
                              : '2022-blake3-aes-128-gcm'
                          }
                          onValueChange={(v) => {
                            setInbounds((prev) =>
                              prev.map((x, i) =>
                                i === idx
                                  ? {
                                      ...x,
                                      protocol_config: {
                                        ...x.protocol_config,
                                        method: v,
                                        server_psk: randomSs2022Psk(ss2022KeyLen(v)),
                                      },
                                    }
                                  : x,
                              ),
                            )
                          }}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="2022-blake3-aes-128-gcm">
                              2022-blake3-aes-128-gcm
                            </SelectItem>
                            <SelectItem value="2022-blake3-aes-256-gcm">
                              2022-blake3-aes-256-gcm
                            </SelectItem>
                            <SelectItem value="2022-blake3-chacha20-poly1305">
                              2022-blake3-chacha20-poly1305
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">{t('nodeDetail.inbounds.ssServerPsk')}</Label>
                        <Input
                          value={
                            typeof ib.protocol_config.server_psk === 'string'
                              ? ib.protocol_config.server_psk
                              : ''
                          }
                          onChange={(e) => {
                            setInbounds((prev) =>
                              prev.map((x, i) =>
                                i === idx
                                  ? {
                                      ...x,
                                      protocol_config: {
                                        ...x.protocol_config,
                                        server_psk: e.target.value,
                                      },
                                    }
                                  : x,
                              ),
                            )
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              ))}

              <Button
                disabled={saveInboundsMutation.isPending}
                onClick={() => {
                  saveInboundsMutation.mutate()
                }}
              >
                <Save className="size-4" />
                <span>{t('nodeDetail.inbounds.saveBtn')}</span>
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="tls">
          <Card>
            <CardHeader>
              <CardTitle>{t('nodeDetail.tls.title')}</CardTitle>
              <CardDescription>{t('nodeDetail.tls.desc')}</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t('nodeDetail.tls.mode')}</Label>
                <Select
                  value={tls.mode}
                  onValueChange={(v) => {
                    setTls({ ...tls, mode: v })
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="self_signed">{t('nodeDetail.tls.modeSelfSigned')}</SelectItem>
                    <SelectItem value="external_files">{t('nodeDetail.tls.modeExternal')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>{t('nodeDetail.tls.serverName')}</Label>
                <Input
                  value={tls.server_name}
                  onChange={(e) => {
                    setTls({ ...tls, server_name: e.target.value })
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('nodeDetail.tls.certPath')}</Label>
                <Input
                  value={tls.cert_path}
                  onChange={(e) => {
                    setTls({ ...tls, cert_path: e.target.value })
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('nodeDetail.tls.keyPath')}</Label>
                <Input
                  value={tls.key_path}
                  onChange={(e) => {
                    setTls({ ...tls, key_path: e.target.value })
                  }}
                />
              </div>
              <div className="flex items-center justify-between rounded-md border px-3 py-2 sm:col-span-2">
                <div>
                  <div className="text-sm font-medium">Post-Quantum Key Exchange (X25519MLKEM768)</div>
                  <div className="text-xs text-muted-foreground">
                    Emit curve_preferences with X25519MLKEM768 and classical X25519/P256 fallback for sing-box 1.13+.
                  </div>
                </div>
                <Switch
                  checked={tls.pqc_enabled ?? true}
                  onCheckedChange={(checked) => {
                    setTls({ ...tls, pqc_enabled: checked })
                  }}
                />
              </div>
              <div className="sm:col-span-2">
                <Button
                  size="sm"
                  disabled={saveTlsMutation.isPending}
                  onClick={() => {
                    saveTlsMutation.mutate()
                  }}
                >
                  <Save className="size-4" />
                  <span>{t('nodeDetail.tls.saveBtn')}</span>
                </Button>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="routing">
          <Card>
            <CardHeader>
              <CardTitle>{t('nodeDetail.routing.title')}</CardTitle>
              <CardDescription>{t('nodeDetail.routing.desc')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid gap-4 md:grid-cols-3">
                <div className="space-y-1.5">
                  <Label>{t('nodeDetail.routing.dnsServer')}</Label>
                  <Input
                    value={dnsRoute.dns_server}
                    onChange={(e) => {
                      setDnsRoute({ ...dnsRoute, dns_server: e.target.value })
                    }}
                    placeholder="https://223.5.5.5:443/dns-query"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>{t('nodeDetail.routing.dnsSni')}</Label>
                  <Input
                    value={dnsRoute.dns_server_name}
                    onChange={(e) => {
                      setDnsRoute({ ...dnsRoute, dns_server_name: e.target.value })
                    }}
                    placeholder="dns.alidns.com"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>{t('nodeDetail.routing.dnsStrategy')}</Label>
                  <Select
                    value={dnsRoute.dns_strategy || 'default'}
                    onValueChange={(v) => {
                      setDnsRoute({ ...dnsRoute, dns_strategy: v === 'default' ? '' : v })
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">{t('nodeDetail.routing.dnsStrategyDefault')}</SelectItem>
                      <SelectItem value="prefer_ipv4">prefer_ipv4</SelectItem>
                      <SelectItem value="ipv4_only">ipv4_only</SelectItem>
                      <SelectItem value="prefer_ipv6">prefer_ipv6</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex flex-wrap gap-6">
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={dnsRoute.hijack_dns}
                    onCheckedChange={(checked) => {
                      setDnsRoute({ ...dnsRoute, hijack_dns: checked })
                    }}
                  />
                  <span>{t('nodeDetail.routing.hijackDns')}</span>
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={dnsRoute.auto_detect_interface}
                    onCheckedChange={(checked) => {
                      setDnsRoute({ ...dnsRoute, auto_detect_interface: checked })
                    }}
                  />
                  <span>{t('nodeDetail.routing.autoDetectInterface')}</span>
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={dnsRoute.reject_private_ip}
                    onCheckedChange={(checked) => {
                      setDnsRoute({ ...dnsRoute, reject_private_ip: checked })
                    }}
                  />
                  <span>{t('nodeDetail.routing.rejectPrivateIp')}</span>
                </label>
              </div>

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label className="text-sm font-semibold">{t('nodeDetail.routing.customOutbounds')}</Label>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={addOutboundType}
                      onValueChange={(v) => {
                        setAddOutboundType(v as OutboundType)
                      }}
                    >
                      <SelectTrigger className="w-44">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="direct">{t('nodeDetail.routing.outboundDirect')}</SelectItem>
                        <SelectItem value="vless">{t('nodeDetail.routing.outboundVless')}</SelectItem>
                        <SelectItem value="hysteria2">{t('nodeDetail.routing.outboundHy2')}</SelectItem>
                        <SelectItem value="tuic">{t('nodeDetail.routing.outboundTuic')}</SelectItem>
                        <SelectItem value="anytls">{t('nodeDetail.routing.outboundAnytls')}</SelectItem>
                        <SelectItem value="shadowsocks">Shadowsocks 2022</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setOutbounds((prev) => [...prev, defaultOutboundFor(addOutboundType)])
                      }}
                    >
                      <Plus className="size-3.5" />
                      <span>{t('nodeDetail.routing.addOutbound')}</span>
                    </Button>
                  </div>
                </div>

                {outbounds.map((ob, idx) => (
                  <div key={`${ob.type}-${idx}`} className="space-y-3 rounded-lg border p-3">
                    <div className="flex items-center justify-between">
                      <Badge variant="outline">{ob.type}</Badge>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('common.delete')}
                        onClick={() => {
                          setOutbounds((prev) => prev.filter((_, i) => i !== idx))
                        }}
                      >
                        <Trash2 className="text-destructive size-4" />
                      </Button>
                    </div>

                    <div className="grid gap-3 md:grid-cols-3">
                      <div className="space-y-1">
                        <Label>{t('nodeDetail.routing.outboundTag')}</Label>
                        <Input
                          value={ob.tag}
                          onChange={(e) => {
                            updateOutbound(idx, { tag: e.target.value })
                          }}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>{t('nodeDetail.routing.bindInterface')}</Label>
                        <Input
                          value={ob.bind_interface ?? ''}
                          onChange={(e) => {
                            updateOutbound(idx, { bind_interface: e.target.value || undefined })
                          }}
                          placeholder="wan"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label>{t('nodeDetail.routing.routingMark')}</Label>
                        <Input
                          type="number"
                          value={ob.routing_mark ?? ''}
                          onChange={(e) => {
                            const n = Number(e.target.value)
                            updateOutbound(idx, {
                              routing_mark: e.target.value && Number.isFinite(n) ? n : undefined,
                            })
                          }}
                          placeholder="262144"
                        />
                      </div>
                    </div>

                    {ob.type !== 'direct' && (
                      <div className="grid gap-3 md:grid-cols-4">
                        <div className="space-y-1">
                          <Label>{t('nodeDetail.routing.upstreamServer')}</Label>
                          <Input
                            value={ob.server ?? ''}
                            onChange={(e) => {
                              updateOutbound(idx, { server: e.target.value })
                            }}
                            placeholder="arts-us-dls-01.proxy.restart.org.cn"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label>{t('nodeDetail.routing.port')}</Label>
                          <Input
                            type="number"
                            value={ob.server_port ?? 443}
                            onChange={(e) => {
                              const n = Number(e.target.value)
                              updateOutbound(idx, { server_port: Number.isFinite(n) ? n : 443 })
                            }}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label>{t('nodeDetail.routing.tlsSni')}</Label>
                          <Input
                            value={ob.server_name ?? ''}
                            onChange={(e) => {
                              updateOutbound(idx, { server_name: e.target.value || undefined })
                            }}
                          />
                        </div>
                        {(ob.type === 'vless' || ob.type === 'tuic') && (
                          <div className="space-y-1">
                            <Label>{t('nodeDetail.routing.relayUuid')}</Label>
                            <Input
                              value={ob.uuid ?? ''}
                              onChange={(e) => {
                                updateOutbound(idx, { uuid: e.target.value })
                              }}
                              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                            />
                          </div>
                        )}
                        {(ob.type === 'hysteria2' || ob.type === 'tuic' || ob.type === 'anytls' || ob.type === 'shadowsocks') && (
                          <div className="space-y-1">
                            <Label>
                              {ob.type === 'shadowsocks'
                                ? t('nodeDetail.routing.ssUserPsk')
                                : t('nodeDetail.routing.relayPassword')}
                            </Label>
                            <Input
                              value={ob.password ?? ''}
                              onChange={(e) => {
                                updateOutbound(idx, { password: e.target.value })
                              }}
                            />
                          </div>
                        )}
                        {ob.type === 'shadowsocks' && (
                          <>
                            <div className="space-y-1">
                              <Label>{t('nodeDetail.routing.ssMethod')}</Label>
                              <Input
                                value={ob.method ?? ''}
                                onChange={(e) => {
                                  updateOutbound(idx, { method: e.target.value || undefined })
                                }}
                                placeholder="2022-blake3-aes-128-gcm"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label>{t('nodeDetail.routing.ssServerPsk')}</Label>
                              <Input
                                value={ob.server_psk ?? ''}
                                onChange={(e) => {
                                  updateOutbound(idx, { server_psk: e.target.value || undefined })
                                }}
                              />
                            </div>
                          </>
                        )}
                        {ob.type === 'vless' && (
                          <>
                            <div className="space-y-1">
                              <Label>{t('nodeDetail.routing.vlessFlow')}</Label>
                              <Input
                                value={ob.flow ?? ''}
                                onChange={(e) => {
                                  updateOutbound(idx, { flow: e.target.value || undefined })
                                }}
                                placeholder="xtls-rprx-vision"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label>{t('nodeDetail.routing.utlsFingerprint')}</Label>
                              <Input
                                value={ob.fingerprint ?? ''}
                                onChange={(e) => {
                                  updateOutbound(idx, { fingerprint: e.target.value || undefined })
                                }}
                                placeholder="chrome"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label>{t('nodeDetail.routing.realityPublicKey')}</Label>
                              <Input
                                value={ob.public_key ?? ''}
                                onChange={(e) => {
                                  updateOutbound(idx, { public_key: e.target.value || undefined })
                                }}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label>{t('nodeDetail.routing.realityShortId')}</Label>
                              <Input
                                value={ob.short_id ?? ''}
                                onChange={(e) => {
                                  updateOutbound(idx, { short_id: e.target.value || undefined })
                                }}
                                placeholder="0123456789abcdef"
                              />
                            </div>
                          </>
                        )}
                        {ob.type === 'hysteria2' && (
                          <div className="space-y-1">
                            <Label>{t('nodeDetail.routing.serverPorts')}</Label>
                            <Input
                              value={(ob.server_ports ?? []).join(',')}
                              onChange={(e) => {
                                const parts = e.target.value
                                  .split(',')
                                  .map((s) => s.trim())
                                  .filter((s) => s.length > 0)
                                updateOutbound(idx, { server_ports: parts.length > 0 ? parts : undefined })
                              }}
                              placeholder="42000:42999"
                            />
                          </div>
                        )}
                        {ob.type === 'tuic' && (
                          <>
                            <div className="space-y-1">
                              <Label>{t('nodeDetail.routing.congestionControl')}</Label>
                              <Input
                                value={ob.congestion_control ?? ''}
                                onChange={(e) => {
                                  updateOutbound(idx, { congestion_control: e.target.value || undefined })
                                }}
                                placeholder="bbr"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label>{t('nodeDetail.routing.udpRelayMode')}</Label>
                              <Input
                                value={ob.udp_relay_mode ?? ''}
                                onChange={(e) => {
                                  updateOutbound(idx, { udp_relay_mode: e.target.value || undefined })
                                }}
                                placeholder="native"
                              />
                            </div>
                            <div className="space-y-1">
                              <Label>{t('nodeDetail.routing.heartbeat')}</Label>
                              <Input
                                value={ob.heartbeat ?? ''}
                                onChange={(e) => {
                                  updateOutbound(idx, { heartbeat: e.target.value || undefined })
                                }}
                                placeholder="10s"
                              />
                            </div>
                          </>
                        )}
                        {(ob.type === 'hysteria2' || ob.type === 'tuic' || ob.type === 'anytls') && (
                          <div className="space-y-1">
                            <Label>{t('nodeDetail.routing.alpn')}</Label>
                            <Input
                              value={(ob.alpn ?? []).join(',')}
                              onChange={(e) => {
                                const parts = e.target.value
                                  .split(',')
                                  .map((s) => s.trim())
                                  .filter((s) => s.length > 0)
                                updateOutbound(idx, { alpn: parts.length > 0 ? parts : undefined })
                              }}
                              placeholder="h3"
                            />
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-6 md:col-span-4">
                          <label className="flex items-center gap-2 text-sm">
                            <Switch
                              checked={ob.insecure ?? false}
                              onCheckedChange={(checked) => {
                                updateOutbound(idx, { insecure: checked })
                              }}
                            />
                            <span>{t('nodeDetail.routing.insecureTls')}</span>
                          </label>
                          {ob.type === 'tuic' && (
                            <label className="flex items-center gap-2 text-sm">
                              <Switch
                                checked={ob.zero_rtt_handshake ?? false}
                                onCheckedChange={(checked) => {
                                  updateOutbound(idx, { zero_rtt_handshake: checked })
                                }}
                              />
                              <span>{t('nodeDetail.routing.zeroRtt')}</span>
                            </label>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <Button
                disabled={saveRoutingMutation.isPending}
                onClick={() => {
                  saveRoutingMutation.mutate()
                }}
              >
                <Save className="size-4" />
                <span>{t('nodeDetail.routing.saveBtn')}</span>
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="agent">
          <Card>
            <CardHeader>
              <CardTitle>{t('nodeDetail.agent.title')}</CardTitle>
              <CardDescription>{t('nodeDetail.agent.desc')}</CardDescription>
            </CardHeader>
            <CardContent>
              <AgentConfigSnippet
                nodeId={node.id}
                hmacSecret={node.hmac_secret}
                isRotating={rotateSecretMutation.isPending}
                onRotateSecret={() => {
                  setRotateOpen(true)
                }}
              />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={rotateOpen}
        onOpenChange={setRotateOpen}
        title={t('nodes.rotateConfirmTitle', { name: node.name })}
        desc={t('nodes.rotateConfirmDesc')}
        confirmText={t('nodes.rotateSecret')}
        destructive
        isLoading={rotateSecretMutation.isPending}
        handleConfirm={() => {
          rotateSecretMutation.mutate()
        }}
      />

      <NodeBasicDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        node={node}
        allNodes={allNodes}
      />
    </div>
  )
}
