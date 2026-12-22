<div align="center">
  <img src="frontend/public/logo.svg" alt="Æthergate Logo" width="144" height="144" />
  <h1>Æthergate</h1>
  <p>Centralized <code>sing-box</code> multi-node proxy control plane and agent supervisor</p>
  <p>
    <img src="https://img.shields.io/badge/Rust-18181B?style=flat-square&logo=rust&logoColor=white" alt="Rust" />
    <img src="https://img.shields.io/badge/React_19-18181B?style=flat-square&logo=react&logoColor=61DAFB" alt="React 19" />
    <img src="https://img.shields.io/badge/PostgreSQL-18181B?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL" />
    <img src="https://img.shields.io/badge/sing--box-1.14+-18181B?style=flat-square" alt="sing-box" />
  </p>
  <p>
    <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
  </p>
  <p>
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/epigraph-en-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="docs/assets/epigraph-en-light.svg" />
      <img src="docs/assets/epigraph-en-light.svg" alt="I know for certain it is in our nature to harbor hope for the future. We serve as anchors for one another in this hollow sea of stars. — Priestess" width="720" />
    </picture>
    <br />
    <sub>“I know for certain it is in our nature to harbor hope for the future. We serve as anchors for one another in this hollow sea of stars.” — Priestess</sub>
  </p>
</div>

---

## Features

* **Unified Multi-Protocol Orchestration**: Serve **VLESS + REALITY**, **Hysteria 2**, **TUIC v5**, **AnyTLS**, and **Shadowsocks 2022** concurrently on a single node, with relay outbound chaining and per-inbound controls.
* **Zero-Trust Identity & Access**: Native OIDC integration (e.g., Logto) supporting self-service sign-up, administrator approval, and fine-grained proxy permissions by node or node group.
* **Real-Time Traffic & Session Control**: Monthly traffic accounting across users, nodes, and user-node cross dimensions alongside live bandwidth monitoring, active session inspection, offline WAL buffering, and instant session kick.
* **Ready-to-Use Subscriptions & Routing**: Built-in Clash / Mihomo, `sing-box`, and generic URI subscription generation, paired with a visual routing-rule builder and live config preview.
* **Minimal Footprint & Lightweight Delivery**: Fully static Rust binaries — the control plane container runs at **~5–9 MiB** RSS, and the full agent Docker container (including `sing-box`) is **~36–73 MiB** (with the supervisor daemon taking only **6–8 MiB**). Ships as a single binary with embedded frontend assets and SQLx migrations, plus multi-arch `amd64 / arm64` `scratch` images.

## Architecture

```mermaid
flowchart LR
    IdP["OIDC IdP (Logto)"] <-->|PKCE| Server["aethergate-server<br/>(Axum + React SPA)"]
    User["Admin / User"] <-->|HTTPS / WS / /sub| Server
    Server <--> DB[("PostgreSQL")]
    Agent["aethergate-agent<br/>(Supervisor + WAL)"] <-->|"/api/open/v1/* (HMAC + SSE)"| Server
    Agent <-->|"v2ray_api / clash_api"| SingBox["sing-box"]
```

## Repository Structure

```text
├── Cargo.toml                     # Rust Workspace
├── config.server.example.toml     # Example server configuration
├── config.agent.example.toml      # Example node agent configuration
├── crates/
│   ├── aethergate-protocol/       # Shared protocol models, config compiler & HMAC auth
│   ├── aethergate-server/         # Control plane service, SQLx migrations & embedded UI
│   └── aethergate-agent/          # Node supervisor, gRPC sampling & WAL
├── frontend/                      # React 19 + Vite + shadcn/ui
├── deploy/                        # Server & agent Dockerfiles and Compose manifests
└── scripts/                       # check.ps1 and container verification scripts
```

## Quick Deployment

### Control Plane (`aethergate-server`)

```bash
mkdir -p config
cp config.server.example.toml config/config.server.toml
# Edit database connection, public_base_url, master_key_hex, and [oidc]

docker compose -f deploy/server/compose.yaml pull aethergate-server
docker compose -f deploy/server/compose.yaml up -d
```

Supported environment variable overrides: `AETHERGATE_DATABASE_URL`, `AETHERGATE_MASTER_KEY_HEX`, `AETHERGATE_PUBLIC_BASE_URL`, `AETHERGATE_LISTEN_ADDR`, `AETHERGATE_STATS_TIMEZONE`, `AETHERGATE_OIDC_ENABLED`, `AETHERGATE_OIDC_ISSUER`, `AETHERGATE_OIDC_CLIENT_ID`, `AETHERGATE_OIDC_CLIENT_SECRET`.

### Node Agent (`aethergate-agent`)

```bash
cp config.agent.example.toml config.agent.toml
# Fill in node_id, hmac_secret, and server_url generated in the control panel

docker compose -f deploy/agent/compose.yaml pull aethergate-agent
docker compose -f deploy/agent/compose.yaml up -d
```

## Development & Verification

```bash
# Frontend dev server (proxies /api, /sub, /healthz -> 127.0.0.1:8080)
cd frontend && npm ci && npm run dev

# Start control plane server (requires an initial frontend build)
cargo run --bin aethergate-server -- --config config.server.toml
```

Full verification suite:

```powershell
pwsh -NoProfile -File scripts/check.ps1   # Windows
```

```bash
just check                                 # Linux / macOS
```

## License

Released under the [AGPL-3.0](LICENSE) license.
