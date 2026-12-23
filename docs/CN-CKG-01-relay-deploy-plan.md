# CN-CKG-01 部署 Æthergate 节点 + 原样提供 CN-SHA-02 的中转 —— 实施计划

> 状态：计划（未执行任何变更）
> 取证时间：2026-12-23 20:15–20:35（本地）
> 数据来源：Pi 会话记录 + 面板 API（cookie 只读）+ 两台路由器只读 SSH

---

## 0. 先说清楚"中转"的两种口径（需你确认一句）

Pi 记录里 "CN-SHA-02 的中转" 有两种可能，本计划**默认按 A 执行**，B 作为附录：

| | 口径 | 证据 | 现状 |
|---|---|---|---|
| **A（默认）** | **面板 Æthergate 中继节点**：CN-SHA-02 上承载 `JP/US/DE via CN-SHA-02` 三个逻辑中转节点 + `CN-SHA-02 CERNET`，客户端连 50000/51000/52000/53000/54000 段，出口落到 JP/US/DE | 会话 `--D--Code Library-Æthergate--\2026-12-22T16-12-30-632Z_01a29e86…jsonl`：CN-SHA-02 出站改 `bind_interface: pppoe-wan` 的 `jp-anytls/us-anytls/de-anytls`，中转入站 tag 切换，hy2/tuic 停用保留配置 | **在线、在用** |
| B | **Tailscale peer relay**（`--relay-server-port=40000`） | 会话 `--C--Users-preca--\2026-12-04T09-06-50-285Z_01a2404e…jsonl`：当时给你加 SHA-02 的 peer relay，并提到"可以把 jp-hnd-01、**cn-ckg-01** 等也加成 relay"，你只让我加了 JP | **SHA-02 已关闭**：`tailscaled` 只有 `--port 41641`，UDP 40000 未监听，UCI `enable_relay='0'`；当前实际生效的 peer-relay 是 **JP 140.235.37.46:40000**（`tailscale status` 里客户端显示 `peer-relay 140.235.37.46:40000:vni:948`） |

**A 的语义**：把 CKG-01 变成第二个"国内中转入口"，与 SHA-02 同构（同样的 VLESS-REALITY / AnyTLS / SS2022 入站 + 指向 3 台父节点的 AnyTLS 出站 + 3 个 `via` 逻辑节点）。

---

## 1. 现状盘点（已实测）

### 1.1 面板节点（`GET /api/v1/nodes`，8 个）

| 名称 | 类型 | host | rev | 端口段 |
|---|---|---|---|---|
| CN-SHA-02 | 物理 | arts-cn-sha-02.proxy.restart.org.cn | 118 | 50000–50009 |
| CN-SHA-02 CERNET | 逻辑（父=SHA-02） | 同上 | – | 54000–54009 → `direct-campus` |
| JP-HND-01 via CN-SHA-02 | 逻辑（父=SHA-02） | 同上 | – | 51000–51009 → `jp-anytls` |
| US-DLS-01 via CN-SHA-02 | 逻辑（父=SHA-02） | 同上 | – | 52000–52009 → `us-anytls` |
| DE-FRA-01 via CN-SHA-02 | 逻辑（父=SHA-02） | 同上 | – | 53000–53009 → `de-anytls` |
| DE-FRA-01 | 物理 | arts-de-fra-01… | 6 | 30000–30009 |
| JP-HND-01 | 物理 | arts-jp-hnd-01… | 8 | 40000–40009 |
| US-DLS-01 | 物理 | arts-us-dls-01… | 7 | 60000–60009 |

**CN-CKG-01 不在面板里。**

### 1.2 CN-CKG-01 主机现状

- ImmortalWRT SNAPSHOT r41103 / ipq60xx aarch64，内存 919MB（Free ~360MB），overlay 剩 1.3G
- **老式手工 sing-box 1.13.14**：`/etc/sing-box/config.json` + `/etc/init.d/sing-box`（procd），4 个入站占 30000(VLESS-REALITY, SNI ys.mihoyo.com) / 30001(hy2) / 30006(tuic) / 30008(anytls)
- 防火墙已有 `Allow-sing-box-VLESS-30000 / HY2-30001 / TUIC-30006 / AnyTLS-30008 / HY2-hop-32000-32999`
- docker 可用（现有 `ARTS-Atlas-ripe-atlas` 容器）
- 证书：`/etc/sing-box/ssl/sing-box.pem`，ZeroSSL，`CN=arts-cn-ckg-01.proxy.restart.org.cn`，**notAfter = 2026-12-29**
- 网络：
  - `br-lan` 192.168.99.1/24，`wan` 192.168.1.254/24（上联），`pppoe-wan` **10.144.248.242/32 → CGNAT 私网地址**，默认路由走 pppoe-wan
  - IPv6 全局：`240e:332:3348:9b00:9e9d:7eff:fea7:3b60/64`（br-lan）、另有一个 240e:333:… 
  - `tailscale0` 100.64.0.28
- DNS（Cloudflare，ddns-go 更新）：`arts-cn-ckg-01.proxy.restart.org.cn` **只有 AAAA**（=上面 br-lan 的地址），**没有 A 记录**；对照 `arts-cn-sha-02` 有 A `101.94.167.227`
- **已验证**：从 JP-HND-01 用 IPv6 直连 `[240e:332:…:3b60]:30000` 与 `:30008` **TCP 均可建立** → IPv6 入站链路是通的

### 1.3 CN-SHA-02 的 agent 运行方式（部署照抄这个）

```
docker: aethergate-agent  ghcr.nju.edu.cn/preca-hoshino/aethergate-agent:v0.1.0-b73-b4f688
  network_mode: host
  cap_add: NET_ADMIN, NET_BIND_SERVICE
  binds: /mnt/mmcblk0p24/containers/aethergate-agent/config.agent.toml -> /etc/aethergate/config.agent.toml:ro
         /etc/sing-box -> /etc/sing-box:ro            # external_files 证书
  sing-box 在容器内: /usr/local/bin/sing-box run -c /var/lib/aethergate/sing-box.json
tls_profile: {mode: external_files, server_name: arts-cn-sha-02…, cert_path: /etc/sing-box/sing-box.pem,
              key_path: /etc/sing-box/sing-box.key, pqc_enabled: true}
```

### 1.4 CN-SHA-02 物理节点的出站（4 条，中转的核心）

```json
{"type":"direct","tag":"direct-campus","bind_interface":"wan","routing_mark":262144}
{"type":"anytls","tag":"de-anytls","server":"arts-de-fra-01.proxy.restart.org.cn","server_port":30008,"bind_interface":"pppoe-wan"}
{"type":"anytls","tag":"jp-anytls","server":"arts-jp-hnd-01.proxy.restart.org.cn","server_port":40008,"bind_interface":"pppoe-wan"}
{"type":"anytls","tag":"us-anytls","server":"arts-us-dls-01.proxy.restart.org.cn","server_port":60008,"bind_interface":"pppoe-wan"}
```

− 物理节点自身入站（50000 段）：`in-vless-pppoe`:50000(REALITY, on) / `in-hy2-pppoe`:50001+hop 50100-50199(off) / `in-tuic-pppoe`:50006(off) / `in-anytls-pppoe`:50008(on) / `in-ss-pppoe`:50009(SS2022, on)
− 每个"via"逻辑节点入站（以 JP 为例，`outbounds: []` 继承父节点）：`in-vless-relay`:51000(REALITY, on, out=jp-anytls) / `in-hy2-relay`:51001 hop 51100-51199(off) / `in-tuic-relay`:51006(off) / `in-anytls-relay`:51008(on) / `in-ss-relay`:51009(SS2022, on)

**端口占用全景**：30xxx、40xxx、50xxx、51xxx、52xxx、53xxx、54xxx、60xxx 已用 → **CKG-01 取 55xxx（物理）+ 56/57/58xxx（三个中转）**，59xxx 留空。

---

## 2. 三个必须先确认的约束（决定成败）

1. **CKG-01 没有公网 IPv4**（pppoe-wan 是 10.144.248.242，CGNAT），域名只有 AAAA。
   → CKG 的中转入站**只对 IPv6 客户端可达**。手机流量/家宽若无 IPv6 则用不了这条中转。
   → 若要求"和 SHA-02 一样随便连"，需要额外做 IPv4 方案（电信公网 IP 申请 / 已有 Tailnet 反代 / 或仅作为 IPv6 侧冗余入口）。**建议先按 IPv6-only 上，明确标注。**
2. **证书 12/29 到期**（6 天内）。必须先把 `arts-cn-ckg-01` 的续期链路接到 `/etc/sing-box/sing-box.pem|key`（SHA-02 用的是这个路径，CKG 老配置用的是 `/etc/sing-box/ssl/`）。
3. **老 sing-box 必须让位**：agent 会独占编译并启动自己的 sing-box；老 `config.json` 的 30000/30001/30006/30008 与 55xxx 不冲突，但同机双 sing-box 会争 v2ray_api/clash_api 端口与资源。计划里老服务 `disable` 但文件保留，用于回滚。

---

## 3. 实施计划（分 6 阶段，每阶段可停）

### Phase 0 — 预检（不改动，10 分钟）
- [ ] 确认口径 A/B（见 §0）
- [ ] 确认 CKG 只做 IPv6 中转是否可接受
- [ ] 确认端口段 55xxx/56xxx/57xxx/58xxx 无异议
- [ ] 面板 `POST /api/v1/nodes/reality-keypair` 可生成新 REALITY 密钥对（每节点一套，不复用 SHA-02 的）

### Phase 1 — CKG-01 主机准备
- [ ] 备份：`tar czf /root/pre-aethergate-$(date +%F).tgz /etc/sing-box /etc/config/firewall /etc/config/network`；导出 `uci export firewall > /root/firewall.uci.bak`
- [ ] 证书落位：`/etc/sing-box/sing-box.pem` + `/etc/sing-box/sing-box.key`（600），并接好续期（Certimate/ACME 任务 → 目标路径改到这里；续期后需 `docker restart aethergate-agent` 或等 agent 重载）
- [ ] 目录：`mkdir -p /mnt/mmcblk0p24/containers/aethergate-agent`（与 SHA-02 同路径，便于对照）
- [ ] 拉镜像验证：`docker pull ghcr.nju.edu.cn/preca-hoshino/aethergate-agent:v0.1.0-b73-b4f688`
- [ ] 防火墙放行入站（TCP+UDP，按实际启用协议）：
      `55000`(VLESS/REALITY) `55008`(AnyTLS) `55009`(SS) + `56000/56008/56009` `57000/57008/57009` `58000/58008/58009`
      （hy2/tuic 本次与 SHA-02 一致保持 disabled，暂不放行 55x01/55x06 与 hop 段；如需启用再加 `55100-55199` 等 UDP 段）
- [ ] `logread`/`dmesg` 记录基线

### Phase 2 — 面板建物理节点 CN-CKG-01
- [ ] `POST /api/v1/nodes`：`name=CN-CKG-01`、`host=arts-cn-ckg-01.proxy.restart.org.cn`、`region=CN`、`location=中国 重庆`、`price_per_gb`、`fixed_fee_monthly`（对齐 SHA-02 的 0.09/40 或另定）
- [ ] 记下返回的 **hmac_secret**
- [ ] `PUT /api/v1/nodes/{id}/tls-profile`：`external_files` + `server_name=arts-cn-ckg-01…` + `cert_path=/etc/sing-box/sing-box.pem` + `key_path=/etc/sing-box/sing-box.key` + `pqc_enabled=true`
- [ ] `PATCH /api/v1/nodes/{id}` 写 outbounds（4 条）：
      - `direct-wan`：`{type:direct, bind_interface:"wan"}` ← CKG 没有校园网，用本地上联代替 `direct-campus`；**不要**带 `routing_mark:262144`（那是 SHA-02 校园网策略路由的标记）
      - `de-anytls` / `jp-anytls` / `us-anytls`：端口 30008 / 40008 / 60008，`bind_interface:"pppoe-wan"`，password 与父节点 anytls 入站一致（从 SHA-02 节点详情里取同一口令，勿新造）
- [ ] `PUT /api/v1/nodes/{id}/inbounds` 写物理节点 5 条（照 50000 段结构，端口换成 55xxx；REALITY/SS 用新密钥）
- [ ] 此时节点会显示 offline（agent 未起），属正常

### Phase 3 — 部署 agent（CKG-01）
- [ ] 写 `/mnt/mmcblk0p24/containers/aethergate-agent/config.agent.toml`：
      `node_id=…`、`hmac_secret=…`、`server_url="https://proxy.restart.org.cn"`、
      `singbox_bin="/usr/local/bin/sing-box"`、`singbox_config_path="/var/lib/aethergate/sing-box.json"`、
      `cert_dir="/etc/aethergate/certs"`、`wal_dir="/var/lib/aethergate/wal"`、
      `v2ray_api_addr="127.0.0.1:10085"`、`clash_api_addr="http://127.0.0.1:19090"`、`clash_secret=…`
- [ ] 写 compose（照 `deploy/agent/compose.yaml`，**额外加** `/etc/sing-box:/etc/sing-box:ro`）
- [ ] `docker compose up -d`，验证：
      - 面板节点变 online，`agent_version`/`singbox_version` 有值
      - `sing-box.json` 已生成，`netstat -lntup | grep 550` 有 55000/55008/55009
      - `logread | grep -i aethergate` 无 error 循环重启
- [ ] 停用老服务：`/etc/init.d/sing-box disable && /etc/init.d/sing-box stop`（文件保留）

### Phase 4 — 中转逻辑节点（"原样提供 SHA-02 的中转"）
对 JP / US / DE 各建 1 个逻辑节点，`parent_node_id = CN-CKG-01`：

| 逻辑节点名 | realm tag 前缀 | 入站端口 | 出站 |
|---|---|---|---|
| `JP-HND-01 via CN-CKG-01` | `-relay` | 56000/56001/56006/56008/56009 | `jp-anytls` |
| `US-DLS-01 via CN-CKG-01` | `-us-relay` | 57000/57001/57006/57008/57009 | `us-anytls` |
| `DE-FRA-01 via CN-CKG-01` | `-de-relay` | 58000/58001/58006/58008/58009 | `de-anytls` |

每个节点 5 条入站、结构与 SHA-02 完全一致：
- `in-vless-{relay|us-relay|de-relay}`：vless_reality，`server_name/handshake_server=sr.mihoyo.com`、`handshake_port=443`、`flow=xtls-rprx-vision`、`fingerprint=chrome`、**各自独立 private_key/public_key/short_ids**
- `in-hy2-…`：hysteria2，`masquerade` 改成 `https://arts-cn-ckg-01.proxy.restart.org.cn`，**enabled=false**（保留配置，同 SHA-02）
- `in-tuic-…`：tuic，**enabled=false**
- `in-anytls-…`：anytls，enabled=true
- `in-ss-…`：shadowsocks `2022-blake3-aes-128-gcm`，enabled=true，新 server_psk
- 逻辑节点 `outbounds` 留空 `[]`（继承父节点出站），`tls_profile` 与父节点相同（cert 指向 `/etc/sing-box/sing-box.pem`）

**不建** `CN-CKG-01 CERNET`：CKG 是电信家宽，无校园网出口；SHA-02 的 CERNET 节点是直连校园网（`direct-campus` + fwmark），CKG 无对应物。如需本地直出可另建 `CN-CKG-01 DIRECT → direct-wan`，但受 CGNAT 限制，价值有限。

### Phase 5 — 验证（逐项打勾）
- [ ] 面板：12 个节点全部 online，CKG 家族 `inbound_count` = 5（物理）/ 5×3（逻辑）
- [ ] `POST` 后 SSE 推送正常，`config_revision` 递增，agent 无重启风暴（`docker ps` 的 Up 时间稳定）
- [ ] `sing-box check`：容器内对生成配置跑一次
- [ ] 入站可达：从 JP（有 IPv6）`nc -6 -z` 打 `56000/56008/56009`、`57000…`、`58000…` 全通
- [ ] **端到端出口验证**（关键）：FlClash 导入订阅，选 `JP-HND-01 via CN-CKG-01` → 出口 IP 必须是 `140.235.37.46`；US → `35.212.247.25`；DE → `146.19.6.14`
- [ ] 订阅渲染：sing-box / Mihomo / URI 三种格式都包含新节点，mihomo 规则无报错
- [ ] 计费：单价/固定费在门户卡片正确分摊
- [ ] 老 sing-box 已停，30000/30008 不再监听（老订阅条目会失效 → 提前通知换订阅）

### Phase 6 — 回滚（任一步失败）
1. `docker compose down`（CKG-01）
2. `/etc/init.d/sing-box enable && start` → 恢复老 `config.json`（30000/30008 立即可用）
3. 删除新增防火墙规则：`uci del firewall.@rule[-1]` × N → `uci commit firewall && /etc/init.d/firewall reload`
4. 面板删除 `CN-CKG-01`（`DELETE /api/v1/nodes/{id}`，子逻辑节点 ON DELETE CASCADE 一起走）
5. 证书路径若改过：把 Cotimate 目标改回 `/etc/sing-box/ssl/`

---

## 4. 风险清单

| 风险 | 影响 | 处置 |
|---|---|---|
| CKG-01 无公网 IPv4（CGNAT） | 中转只对 IPv6 客户端可用，覆盖面远小于 SHA-02 | 明确标注"IPv6 中转入口"；或用 Tailnet/中继补齐（见附录 B） |
| 证书 2026-12-29 到期 | anytls 入站（依赖 TLS 证书）在 6 天后失败 | Phase 1 必须先接好续期，验证 `openssl x509 -enddate` |
| 内存 919MB / Free ~360MB | agent + sing-box 约 +150–200MB，ripe-atlas 常驻 | 部署后观察 `free -m` 与 OOM；必要时停 ripe-atlas |
| AAAA 指向 br-lan 地址（ddns-go 取 br-lan 的 IPv6） | 电信前缀变化时若 ddns 未更新会断 | 保留 ddns-go 现状（已证明可连）；变更后复测 |
| 老节点停用致老订阅失效 | 现有用户 30000/30008 条目断 | 提前公告 + 订阅自动包含新端口 |
| 端口段与既有 30/40/50/51/52/53/54/60xxx 冲突 | 入站无法监听 | 已选 55/56/57/58xxx，避开全部在用段 |
| 复制 SHA-02 密钥（REALITY/SS） | 密钥复用导致信任面扩大 | 每个入站独立生成（`POST /nodes/reality-keypair`、随机 16B PSK） |

---

## 附录 A：本次取证的关键命令（只读，可复现）

```bash
# 面板节点与详情
curl -sS -H "Cookie: ag_session=…" https://proxy.restart.org.cn/api/v1/nodes
curl -sS -H "Cookie: ag_session=…" https://proxy.restart.org.cn/api/v1/nodes/<id>

# CKG-01 现状
ssh ARTS-CN-CKG-01-Tailnet 'ps w | grep -E "sing-box|aethergate"; ip -4 addr; ip -6 addr show scope global;
  netstat -lntup | grep -E "3000|550"; openssl x509 -in /etc/sing-box/ssl/sing-box.pem -noout -enddate;
  uci show firewall | grep -Ei "sing-box|relay"; docker ps'

# SHA-02 agent 运行方式
ssh ARTS-CN-SHA-02-Tailent 'docker inspect aethergate-agent --format "net={{.HostConfig.NetworkMode}} binds={{json .HostConfig.Binds}} caps={{json .HostConfig.CapAdd}}"'

# IPv6 入站可达性（从 JP 打 CKG）
ssh ARTS-JP-HND-01-Tailnet 'nc -6 -z -v 240e:332:3348:9b00:9e9d:7eff:fea7:3b60 30000'
```

## 附录 B：如果"中转"指的是 Tailscale peer relay（口径 B）

1. 现状：SHA-02 的 peer relay **已关闭**（`ps` 无 `--relay-server-port`、UDP 40000 未监听、UCI `enable_relay='0'`）；正在服务客户端的是 **JP 140.235.37.46:40000**。
2. SHA-02 当时的做法（记录里可复现）：改 `/etc/init.d/tailscale` 的 `procd_append_param command --relay-server-port=40000`（UCI **没有**这个选项，只能改 init 脚本）→ 重启 tailscaled → 确认 UDP 40000 监听 → `uci add firewall rule` 放行 WAN UDP 40000 并持久化 → Headscale 策略加 grant：`autogroup:member` + `autogroup:tagged` → `dst: [cn-sha-02, cn-ckg-01]`，cap `tailscale.com/cap/relay`。
3. CKG-01 的硬约束：peer relay 需要客户端能**直连** relay 节点（UDP 40000）。CKG-01 是 CGNAT，公网只见 IPv6；IPv6 客户端可直连（已证明 IPv6 入站通），纯 IPv4 客户端不行。`tailscale status` 里出现 `peer-relay <addr>:40000:vni:…` 即为生效。
4. 该口径与面板无关，不涉及节点部署，"部署节点"一词对不上 —— 所以默认按 A。

---

## 执行记录（2026-12-23 已全量执行）

| 项 | 结果 |
|---|---|
| 物理节点 | `CN-CKG-01 IPV6`（host `arts-cn-ckg-01.proxy.restart.org.cn`，location `中国 重庆江北 （仅IPV6）`，0.09/40） |
| 物理入站 | 55000 VLESS-REALITY / 55008 AnyTLS / 55009 SS2022（enabled），55001 hy2 + 55006 tuic（disabled 保留配置，hop 55100-55199） |
| 出站 | `direct-wan`（bind wan，无 fwmark）、`de-anytls`→30008 / `jp-anytls`→40008 / `us-anytls`→60008（bind `pppoe-wan`，relay 口令与 SHA-02 相同） |
| 中转逻辑节点 | `JP-HND-01 via CN-CKG-01 IPV6`（56000/56008/56009 → jp-anytls）、`US-DLS-01 via CN-CKG-01 IPV6`（57000/57008/57009 → us-anytls）、`DE-FRA-01 via CN-CKG-01 IPV6`（58000/58008/58009 → de-anytls）；location 均为 `<父节点位置> <- 中国 重庆江北 中转` |
| Agent | `/root/aethergate-agent`（compose.yaml + config.agent.toml + .env `AETHERGATE_TAG=v0.1.0-b73-b4f688`），host 网络、NET_ADMIN + NET_BIND_SERVICE、tmpfs /var/lib/aethergate、挂载 `/etc/sing-box:/etc/sing-box:ro` |
| 证书 | 沿用 Certimate 现有写入路径 `/etc/sing-box/ssl/sing-box.pem|key`（tls_profile external_files，pqc_enabled） |
| 防火墙 | 新增 12 条 TCP ACCEPT 规则（55000/55008/55009、56000/56008/56009、57000/57008/57009、58000/58008/58009） |
| 旧 sing-box | `/etc/init.d/sing-box stop && disable`（config.json 保留，用于回滚） |
| 授权 | 24 个非 relay、未删除用户全部加入 4 个新节点（原有 node_ids/group_ids 保留） |
| 验证 | 4 节点 online；`sing-box check` 通过；12 端口 IPv6 从 JP 可连；E2E 出口：JP via CKG → 140.235.37.46，US → 35.212.247.25，DE → 146.19.6.14；订阅 singbox 格式 36 outbounds（含 12 条 CKG） |
| CI/CD | GitHub `AGENT_NODES_JSON` 追加 `{"name":"CN-CKG-01 IPV6","host":"100.64.0.28","dir":"/root/aethergate-agent","jump":true,"ssh_rsa":true,"clash_port":19090}`；`AGENT_SSH_KEYS_JSON` 追加 `CN-CKG-01 IPV6` 私钥 |

### 遗留/注意
- CKG-01 无公网 IPv4（pppoe-wan 10.144.248.242 CGNAT），`arts-cn-ckg-01` 仅 AAAA → 仅 IPv6 客户端可用。
- 证书 `/etc/sing-box/ssl/sing-box.pem` 2026-12-29 到期，续期由 PKX Certimate workflow `q8j2u64lt3glq75` 负责（写入 ssl/ 路径）。
- 回滚：`docker compose down` → `/etc/init.d/sing-box enable && start` → 删 12 条防火墙规则 → 面板删节点。
