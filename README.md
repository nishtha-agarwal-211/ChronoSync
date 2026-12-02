<div align="center">

# ⏱️ ChronoSync

**Time-travel debugging, copy-on-write branching, and deterministic guardrails for AI agents.**

[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?style=flat-square&logo=python&logoColor=white)](https://www.python.org/)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs&logoColor=white)](https://nextjs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL_16-pgvector-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://github.com/pgvector/pgvector)
[![Prisma](https://img.shields.io/badge/Prisma-ORM-2D3748?style=flat-square&logo=prisma&logoColor=white)](https://www.prisma.io/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white)](https://www.docker.com/)

[Quick Start](#-quick-start) · [Architecture](#-architecture) · [Core Pillars](#-core-pillars) · [Benchmarks](#-benchmarks) · [API & Schema](#-api--schema-reference)

</div>

---

AI agent runs are notoriously hard to debug: non-deterministic clocks and sampling, irreversible disk writes, and expensive re-runs when a multi-step workflow fails at step 8.

**ChronoSync** turns agent execution into a **content-addressed, git-like DAG**. Every step is deterministically recorded, guarded by an in-memory Copy-on-Write VFS and AST analyzer, and inspectable in real time—letting you **fork from any tick with zero replay token cost** for cached prefix steps.

---

## ✨ Core Pillars

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🔒 Deterministic Replay</h3>
      <p>Replaces <code>time.time()</code> and <code>datetime.now()</code> with monotonic Lamport ticks (<code>L0, L1, ...</code>), locks a 64-bit PRNG seed across RNGs and LLM sampling, and records HTTP/FS reads by <code>io_seq_no</code> for exact offline replay.</p>
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ CoW VFS & AST Guardrails</h3>
      <p>Routes agent file writes into an in-memory Copy-on-Write overlay and runs <code>ast.parse</code> checks (<code>net_loc_delta</code>, <code>dead_ast_nodes</code>, <code>files_created_delta</code>). Contract violations pause execution before bad code touches disk.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🌿 Zero-Cost Copy-on-Write Forking</h3>
      <p>Forking at tick <code>K</code> copies <code>branch_step_map</code> pointers (<code>is_cached_cow = true</code>) for all ticks <code>&lt; K</code> in a single PostgreSQL transaction—creating <strong>0</strong> duplicate snapshots or execution nodes.</p>
    </td>
    <td width="50%" valign="top">
      <h3>🔍 Visual DAG & Semantic Diffs</h3>
      <p>Scrub across execution ticks in a React Flow DAG, inspect RFC 6902 structural patches + <code>pgvector</code> cosine drift in Monaco <code>DiffEditor</code>, and export/import <code>.chronosync.json</code> fixtures offline via IndexedDB.</p>
    </td>
  </tr>
</table>

---

## 🏗️ Architecture

```mermaid
flowchart LR
  subgraph Interceptor["packages/interceptor · Python SDK"]
    direction TB
    LC["Lamport Clock & Locked PRNG"]
    IO["HTTP / FS I/O Recorder & Replay"]
    VFS["CoW VFS Jail & AST Anti-Bloat Gate"]
  end

  subgraph API["apps/api · Express + Prisma + pgvector"]
    direction TB
    COMMIT["POST /api/steps/commit"]
    FORK["POST /api/branches/fork"]
    DIFF["POST /api/diffs/compare"]
    SSE["GET /api/branches/:id/events (SSE)"]
    DB[("PostgreSQL 16 + pgvector")]
  end

  subgraph Web["apps/web · Next.js 16 + React 19"]
    direction TB
    DAG["React Flow Timeline DAG"]
    MONACO["Monaco State Diff Inspector"]
    FORKUI["Fork & Guardrail Panel"]
    IDB[("IndexedDB Offline Cache")]
  end

  Interceptor -->|"Commit / Fork"| API
  API <--> DB
  Web <-->|"Next.js /api proxy + SSE"| API
  Web <--> IDB
```

---

## 🚀 Quick Start

### 🐳 Docker Compose (Full Stack)

Spin up PostgreSQL (`pgvector:pg16`), the Express API, and the Next.js debugger in one command:

```bash
cp .env.example .env
docker compose up --build
```

| Service | URL | Description |
| :--- | :--- | :--- |
| **Web Debugger** | `http://localhost:3000` | Interactive React Flow DAG, Monaco Diff Inspector & Fork Panel |
| **Backend API** | `http://localhost:8000` | Express + Prisma REST & SSE server |
| **PostgreSQL** | `localhost:5433` | PostgreSQL 16 with `pgvector` extension |

### 💻 Local Development

> **Prerequisites:** Node.js 20+, Python 3.11+, and Docker (for PostgreSQL + `pgvector`).

```bash
# 1. Configure environment & install workspace dependencies
cp .env.example .env
npm install
npm run generate

# 2. Start PostgreSQL, apply migrations & seed demo data
docker compose up -d db
npm run migrate
npm run seed

# 3. Run API & Web Debugger in separate terminals
npm run dev:api   # http://localhost:8000
npm run dev:web   # http://localhost:3000
```

> [!TIP]
> `apps/web/next.config.ts` proxies `/api/*` to `API_URL` (defaulting to `http://localhost:8000`). If the backend is offline, the debugger seamlessly falls back to IndexedDB or its bundled mock timeline.

---

## 📦 Repository Structure

```text
chronosync/
├── apps/
│   ├── api/                     # Express + TypeScript + Prisma backend (port 8000)
│   │   ├── Dockerfile
│   │   ├── prisma/              # PostgreSQL + pgvector schema, migrations, seed
│   │   ├── scripts/             # KPI verification script (check-kpis.ts)
│   │   └── src/                 # Routes, services, canonical hasher, tests
│   └── web/                     # Next.js 16 + React 19 visual debugger (port 3000)
│       ├── Dockerfile
│       ├── public/samples/      # Demo fixture (demo.chronosync.json)
│       ├── scripts/             # SSR/logic tests & scrub benchmark
│       └── src/                 # App Router, React Flow DAG, Monaco DiffInspector
├── packages/
│   └── interceptor/             # Python deterministic runtime, VFS/AST guardrails & hooks
│       ├── pyproject.toml
│       └── interceptor/         # Models, controllers, adapters (LangGraph/CrewAI), tests
├── docs/                        # Schema contract, PRD, Blueprint & work distribution
├── docker-compose.yml           # Full-stack deployment (db, api, web)
├── .env.example                 # Shared environment template
└── package.json                 # npm workspaces coordinator
```

---

## ⚡ Benchmarks

Measured pure-logic microbenchmarks (see [`apps/web/README.md`](file:///Users/nishtha/Desktop/chronosync/apps/web/README.md) for methodology):

| Operation | Workload | Measured Latency | Target |
| :--- | :--- | :--- | :--- |
| **RFC 6902 Diff (`computePatches`)** | 1.02 MB JSON payload, 147 patches | **2.43 ms** median (`3.88 ms` p95) | `< 50 ms` |
| **Scrub Tick Lookup (`getTickDetails`)** | 1,000 nodes, 10,000 random lookups | **0.000113 ms** avg (`0.000208 ms` p95) | `< 16 ms` |

Re-run benchmarks locally:

```bash
npx tsx apps/api/src/routes/jsonPatch.bench.ts   # 1 MB JSON Patch benchmark
npx tsx apps/web/scripts/bench-scrub.ts           # 1,000-node scrub lookup benchmark
```

---

## 🔌 API & Schema Reference

<details>
<summary><strong>REST & SSE Endpoints (<code>apps/api</code>)</strong></summary>

<br />

| Method | Endpoint | Success Response | Purpose |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/agents` | `201 { agent_id }` | Register an agent model & temperature config |
| `POST` | `/api/branches` | `201 { branch_id }` | Create a root branch with a `locked_prng_seed` |
| `GET` | `/api/branches` | `200 Branch[]` | List all branches |
| `POST` | `/api/steps/commit` | `201 { node_id, state_hash, gate_passed, cumulative_cost }` | Atomically commit step, snapshot, I/O logs & guardrail metrics |
| `POST` | `/api/branches/fork` | `201 { new_branch_id, cached_steps_copied, replay_token_cost: 0 }` | Copy-on-write fork from tick `K` with `edited_prompt` or `edited_state` |
| `GET` | `/api/branches/:branchId/state/:tick` | `200 StateBlob` | Load the state blob at a specific Lamport tick |
| `GET` | `/api/branches/:id/timeline` | `200 { branch_info, nodes, edges, snapshots_by_tick }` | Load full branch DAG & snapshots for the UI |
| `GET` | `/api/branches/:id/events` | `SSE timeline-updated` | Stream live branch updates to the debugger |
| `POST` | `/api/diffs/compare` | `200 { diff_id, vector_cosine_distance, rfc6902_patches }` | Compute & cache RFC 6902 patches and semantic cosine drift |

</details>

<details>
<summary><strong>PostgreSQL 16 + pgvector Tables & Invariants</strong></summary>

<br />

| Table | Primary Key | Purpose |
| :--- | :--- | :--- |
| `agents` | `agent_id` | Model name + temperature config |
| `state_snapshots` | `state_hash` (`CHAR(64)`) | Deduplicated state blob + 1536-d `pgvector` embedding |
| `execution_nodes` | `node_id` | Individual LLM step referencing a snapshot |
| `branches` | `branch_id` | Branch tree (`parent_branch_id`, `fork_lamport_tick`, `locked_prng_seed`, edits) |
| `branch_step_map` | `(branch_id, lamport_tick)` | Pointer from branch+tick to node (`is_cached_cow` marks forked prefix) |
| `intercepted_io` | `(node_id, io_seq_no)` | Recorded HTTP/filesystem reads for deterministic replay |
| `ast_vfs_guardrails` | `guardrail_id` (unique `node_id`) | Per-node AST/VFS metrics and `gate_passed` status |
| `state_diffs` | `diff_id` (unique left+right hash) | Cached `vector_cosine_distance` (nullable when embeddings are `NULL`) |
| `diff_patches` | `(diff_id, patch_idx)` | Ordered RFC 6902 patches for a diff |

**Key Invariants:**
- `state_hash` is the SHA-256 of canonical JSON (sorted keys, no whitespace), verified for Python ↔ Node.js parity.
- Forks copy pointers for ticks `< K` only; no snapshot or execution node rows are duplicated.
- Commit and fork operations execute inside a single ACID transaction.

</details>

---

## 🧪 Testing & Verification

```bash
# Typecheck API and Web workspaces
npm run typecheck

# Run API unit & integration tests (requires PostgreSQL for DB tests)
npm run test:api

# Run Python interceptor test suite
npm run test:interceptor

# Run Web logic & SSR tests
npx tsx --tsconfig apps/web/tsconfig.json --test apps/web/scripts/person3.test.ts

# Verify DB deduplication & CoW fork latency KPIs (requires running PostgreSQL)
npm run check
```

---

## 📚 Documentation

- **[Schema & API Contract](file:///Users/nishtha/Desktop/chronosync/docs/schema.md)** — Tables, invariants, and endpoint error codes
- **[3–4 Minute Demo Script](file:///Users/nishtha/Desktop/chronosync/apps/web/DEMO.md)** — Guided walkthrough of scrubbing, T8 guardrail pause, forking, and offline diffing
- **[Web Debugger Notes](file:///Users/nishtha/Desktop/chronosync/apps/web/README.md)** — Architecture decisions (SSE, IndexedDB) and benchmark details
