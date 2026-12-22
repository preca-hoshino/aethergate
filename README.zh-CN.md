<div align="center">
  <img src="frontend/public/logo.svg" alt="Æthergate Logo" width="144" height="144" />
  <h1>Æthergate</h1>
  <p>集中式 <code>sing-box</code> 多节点代理控制平面与守护系统</p>
  <p>
    <img src="https://img.shields.io/badge/Rust-18181B?style=flat-square&logo=rust&logoColor=white" alt="Rust" />
    <img src="https://img.shields.io/badge/React_19-18181B?style=flat-square&logo=react&logoColor=61DAFB" alt="React 19" />
    <img src="https://img.shields.io/badge/PostgreSQL-18181B?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL" />
    <img src="https://img.shields.io/badge/sing--box-1.14+-18181B?style=flat-square" alt="sing-box" />
  </p>
  <p>
    <a href="README.md">English</a> | <strong>简体中文</strong>
  </p>
  <p>
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/epigraph-en-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="docs/assets/epigraph-en-light.svg" />
      <img src="docs/assets/epigraph-en-light.svg" alt="I know for certain it is in our nature to harbor hope for the future. We serve as anchors for one another in this hollow sea of stars. — Priestess" width="720" />
    </picture>
    <br />
    <sub>“我很确信，对未来怀有期冀是我们的秉性，我们是彼此在这片虚无的星海中的锚点。” —— 普瑞赛斯</sub>
  </p>
</div>

---

## 核心特性

* **多协议统一编排**：单节点同时承载 **VLESS + REALITY**、**Hysteria 2**、**TUIC v5**、**AnyTLS** 与 **Shadowsocks 2022**，支持中转出站与独立入站控制。
* **零信任身份准入**：原生对接 OIDC（Logto 等），支持自助注册与管理员审批，按节点或节点组精细分配代理权限。
* **实时流量与会话管控**：按自然月统计用户、节点与交叉维度流量及瞬时带宽，支持在线会话观测、断网本地缓冲与即时踢人。
* **开箱即用订阅与分流**：原生支持 Clash / Mihomo、sing-box 与通用 URI 订阅，内置可视化分流规则编排与配置预览。
* **极低占用与轻量交付**：Rust 全静态构建，控制面容器常驻约 **5–9 MiB**，节点 Docker 整容器（含 `sing-box`）约 **36–73 MiB**（其中守护进程仅 **6–8 MiB**）；单文件内嵌前端与迁移脚本，提供 `amd64 / arm64` 双架构 `scratch` 镜像。

## 系统架构

```mermaid
flowchart LR
    IdP["OIDC IdP (Logto)"] <-->|PKCE| Server["aethergate-server<br/>(Axum + React SPA)"]
    User["管理员 / 用户"] <-->|HTTPS / WS / /sub| Server
    Server <--> DB[("PostgreSQL")]
    Agent["aethergate-agent<br/>(Supervisor + WAL)"] <-->|"/api/open/v1/* (HMAC + SSE)"| Server
    Agent <-->|"v2ray_api / clash_api"| SingBox["sing-box"]
```

## 仓库结构

```text
├── Cargo.toml                     # Rust Workspace
├── config.server.example.toml     # 服务端参考配置
├── config.agent.example.toml      # 节点参考配置
├── crates/
│   ├── aethergate-protocol/       # 共享协议模型、配置编译与 HMAC 签名
│   ├── aethergate-server/         # 控制面服务、SQLx 迁移与内嵌前端
│   └── aethergate-agent/          # 节点守护、gRPC 采样与 WAL
├── frontend/                      # React 19 + Vite + shadcn/ui
├── deploy/                        # server / agent Dockerfile 与 Compose
└── scripts/                       # check.ps1 与容器验收脚本
```

## 快速部署

### 控制平面 (`aethergate-server`)

```bash
mkdir -p config
cp config.server.example.toml config/config.server.toml
# 编辑数据库连接、public_base_url、master_key_hex 与 [oidc]

docker compose -f deploy/server/compose.yaml pull aethergate-server
docker compose -f deploy/server/compose.yaml up -d
```

支持环境变量覆盖：`AETHERGATE_DATABASE_URL`、`AETHERGATE_MASTER_KEY_HEX`、`AETHERGATE_PUBLIC_BASE_URL`、`AETHERGATE_LISTEN_ADDR`、`AETHERGATE_STATS_TIMEZONE`、`AETHERGATE_OIDC_ENABLED`、`AETHERGATE_OIDC_ISSUER`、`AETHERGATE_OIDC_CLIENT_ID`、`AETHERGATE_OIDC_CLIENT_SECRET`。

### 节点守护 (`aethergate-agent`)

```bash
cp config.agent.example.toml config.agent.toml
# 填入面板生成的 node_id、hmac_secret 与 server_url

docker compose -f deploy/agent/compose.yaml pull aethergate-agent
docker compose -f deploy/agent/compose.yaml up -d
```

## 开发与验证

```bash
# 前端开发（代理 /api、/sub、/healthz -> 127.0.0.1:8080）
cd frontend && npm ci && npm run dev

# 启动服务端（需先完成一次 frontend build）
cargo run --bin aethergate-server -- --config config.server.toml
```

全量门禁：

```powershell
pwsh -NoProfile -File scripts/check.ps1   # Windows
```

```bash
just check                                 # Linux / macOS
```

## 许可证

本项目基于 [AGPL-3.0](LICENSE) 许可证发布。
