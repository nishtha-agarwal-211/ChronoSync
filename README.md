# ChronoSync

Local-first deterministic time-travel debugger, Copy-on-Write (CoW) execution sandbox, and AST/VFS anti-bloat engine for multi-agent AI workflows.

## Architecture

1. **Interceptor & Guardrails (`interceptor/`, Python 3.12+)**
   - Deterministic Lamport logical clock (`time.time()`, `datetime.now()`), locked 64-bit PRNG seeds (`random`, LLM sampling params), and `httpx` / `requests` / filesystem read interception & offline replay.
   - In-memory Copy-on-Write VFS jail (`CowVfsOverlay`) blocking unauthorized file creations and host writes/unlinks (`os.unlink`, `open(..., 'w')`) before touching physical disk.
   - Python `ast` dead-code & net-LOC guardrail gate (`AstAnalyzer`, `GuardrailController`), 1536-dim embeddings (`OpenAIEmbedder` with offline `HashEmbedder` fallback), and LangGraph / CrewAI hooks.
2. **Database & API (`prisma/`, `src/`, Node.js + Express + Prisma + PostgreSQL 16 / pgvector)**
   - 9-table 3NF schema with content-addressed SHA-256 `state_snapshots` deduplication, transactional CoW pointer forking (`POST /api/branches/fork`), step commits (`POST /api/steps/commit`), state loader (`GET /api/branches/:branchId/state/:tick`), timeline + SSE stream (`GET /api/branches/:id/timeline`, `GET /api/branches/:id/events`), and RFC 6902 + pgvector cosine diffing (`POST /api/diffs/compare`).
3. **Visual Debugger UI (`web/`, Next.js + React 19 + React Flow + Monaco)**
   - Interactive DAG canvas highlighting guardrail failures in red and CoW-cached steps in gray.
   - Sub-16ms timeline scrubber with keyboard navigation, IndexedDB offline cache, and `.chronosync.json` fixture import/export.
   - Fork Panel (Monaco prompt/JSON state editor) and Diff Inspector (Monaco `DiffEditor`, RFC 6902 patch list, semantic drift gauge).

## Quickstart

### 1. Start PostgreSQL 16 + pgvector
```bash
cp .env.example .env
docker compose up -d
```

### 2. Install dependencies, migrate, and seed
```bash
npm install
npm run migrate
npm run seed

cd web && npm install && cd ..
```

### 3. Run API & Web UI
```bash
# Terminal 1 — Express API on http://localhost:8000
npm run dev

# Terminal 2 — Next.js UI on http://localhost:3000
cd web && npm run dev
```

## Verification & Benchmarks

```bash
# Python interceptor unit + KPI tests (offline)
pytest interceptor/tests -v

# Python offline demo scenarios
python3 -m interceptor.examples.demo_scenarios

# Backend typecheck + unit/integration tests (requires PostgreSQL)
npm run typecheck
npm test

# Full Python Interceptor -> Express/Prisma/Postgres -> Timeline/Diff E2E test
npm run test:e2e

# Database KPI checks (<10ms fork, 0-byte snapshot duplication, 1MB payload)
npm run check

# Web tests, typecheck, and production build
npx tsx --tsconfig web/tsconfig.json --test web/scripts/person3.test.ts
cd web && npx next typegen && npx tsc --noEmit && npm run build

# Microbenchmarks
npx tsx src/routes/jsonPatch.bench.ts
cd web && npx tsx scripts/bench-scrub.ts
```

## Documentation

- [PRD (`docs/PRD.pdf`)](docs/PRD.pdf)
- [Schema & Endpoints (`docs/schema.md`)](docs/schema.md)
- [Work Distribution (`docs/Detailed Work Distribution.docx`)](docs/Detailed%20Work%20Distribution.docx)
- [Blueprint (`docs/Blueprint.pdf`)](docs/Blueprint.pdf)
- [Web Demo Script (`web/DEMO.md`)](web/DEMO.md)
