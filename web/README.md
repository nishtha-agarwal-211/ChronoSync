This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Running the debugger

1. Start the Next.js web app from the `web/` directory:

```bash
cd web && npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

2. **API port & proxy:** The ChronoSync backend API runs on port `8000` (`http://localhost:8000`). Requests to `/api/*` from the web app are automatically proxied to `http://localhost:8000/api/*` via `next.config.ts`.
3. **Timeline source badge:** The toolbar badge shows where the displayed timeline came from:
   - **Live API**: Loaded from `GET /api/branches/main/timeline` and saved to IndexedDB.
   - **Cached**: Loaded from the browser's IndexedDB cache (or an imported fixture) when the API is unavailable.
   - **Mock data**: Fallback bundled fixture (`src/mocks/timeline.json`) when neither the API nor cached data is available.
4. **Export / Import fixtures:**
   - Click **Export** in the toolbar to download the active timeline as `<branch_name>.chronosync.json`.
   - Click **Import** and choose a `.chronosync.json` (or `.json`) fixture file to validate and load it into the DAG immediately; valid imports are also saved to IndexedDB so they persist across reloads and can be diffed offline.
5. **Diff & Fork alignment:**
   - **Diff Inspector** compares `memory_blob_json` state snapshots in the Monaco `DiffEditor`, the RFC 6902 patch list, and `POST /api/diffs/compare`. When the API is unreachable, real RFC 6902 structural patches are computed offline from the loaded snapshots' state blobs and semantic drift displays `Distance unavailable` (no fabricated distance). Identical state hashes return `{ diff_id: null, vector_cosine_distance: 0.0, rfc6902_patches: [] }` immediately without querying blobs.
   - **Fork Panel** lets you toggle between **Edit Prompt** (`edited_prompt`) and **Edit State (JSON)** (`edited_state`).
6. **Architecture notes & accepted deviations:**
   - **Live updates (SSE vs WebSockets):** Uses Server-Sent Events (`GET /api/branches/:id/events` + `EventSource`) rather than WebSockets to avoid shared server/package changes; switching to WebSockets is a team decision.
   - **Browser cache (IndexedDB vs SQLite WAL):** Uses browser IndexedDB (`src/lib/timelineCache.ts`) rather than bundling SQLite WASM/WAL in Next.js; Postgres remains the backend store.
   - **Diff persistence schema:** `state_diffs.vector_cosine_distance` is nullable (`Float?`, migration `20261201185600_nullable_state_diff_distance`) so structural diffs and patches persist atomically even when embeddings are `NULL`.

## Testing

```bash
# Backend Person 3 tests (from repo root)
npx tsx --test src/routes/diffs.test.ts src/routes/timelineBuilder.test.ts src/routes/jsonPatch.test.ts

# Web Person 3 logic & SSR tests (from repo root)
npx tsx --tsconfig web/tsconfig.json --test web/scripts/person3.test.ts

# Web typecheck & production build
cd web && npx tsc --noEmit && npm run build
```

## Performance

Measured microbenchmark numbers (pure logic only, not full browser/DOM/Monaco rendering):

- **Diff computation (`computePatches`, 1.02 MB JSON payload, 147 patches across 20 runs)**: `min=2.31 ms`, `median=2.43 ms`, `p95=3.88 ms`, `max=4.01 ms` (PRD target: `< 50 ms`).
- **Scrub tick lookup (`buildTickMap` + `getTickDetails`, 1,000 nodes/snapshots, 10,000 random lookups)**: `avg=0.000113 ms`, `p95=0.000208 ms`, `max=0.105250 ms` (`TickMap` build: `0.822 ms`; PRD target: `< 16 ms`).

Re-run both benchmarks:

```bash
# From repo root: 1 MB JSON patch benchmark
npx tsx src/routes/jsonPatch.bench.ts

# From web/: 1,000-node scrub lookup benchmark
cd web && npx tsx scripts/bench-scrub.ts
```

*Note: These scripts measure the pure TypeScript patch and lookup functions in Node (`tsx`) and exclude browser layout, ReactFlow canvas painting, and Monaco Editor rendering time.*

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
