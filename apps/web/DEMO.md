# ChronoSync Debugger — 3–4 Minute Demo Script

## Setup (0:00 – 0:30)

1. Start the backend API on port `8000` (if Postgres + pgvector is running) and start the web debugger from `web/`:
   ```bash
   cd web && npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).
2. Point out the **source badge** and **branch selector** in the top toolbar:
   - **Live API** (green): loaded from `GET /api/branches/:id/timeline` (proxied to `http://localhost:8000`) and paired with the green **Live** SSE dot when `/api/branches/:id/events` is connected.
   - **Cached** (blue): loaded from the browser's IndexedDB cache (or an imported / demo fixture) when the API is unreachable.
   - **Mock data** (slate): bundled fallback (`src/mocks/timeline.json`) on cold offline start so the DAG renders immediately without flashing blank.
   - Use the **branch selector dropdown** to switch between `main` and any forked branch (e.g. `fork-1`).

## 1. Timeline Scrubbing, Keyboard Shortcuts & Latency Timing (0:30 – 1:05)

3. Drag the **Timeline scrubber** slider across ticks (`0` through `11` on the bundled mock/demo fixtures, or `1` through `12` on the seeded PostgreSQL database), or use **keyboard scrubbing**: `ArrowLeft` / `ArrowRight` move by 1 tick and `Home` / `End` jump to the first / last tick (keys are ignored while typing in inputs or the Monaco editor).
4. On the **Details** tab in the side panel, show the blue node highlight moving along the active branch while `lamport_tick`, `agent_id`, `state_hash`, `token_cost`, `gate_passed`, and `llm_output` update synchronously.
5. Highlight the **`Scrub: X.X ms`** badge in the toolbar (measured via `performance.now()`, targeting `< 16 ms`).
   - **In-app timings tip:** Drag the timeline scrubber (or press `ArrowLeft`/`ArrowRight`) to update the **`Scrub: X.X ms`** badge in the top toolbar, and click **Compare** (or click two DAG nodes) on the **Diff** tab to update the **`Diff: X.X ms`** badge in the Diff Inspector header.

## 2. Guardrail Failure Banner at T8 (1:05 – 1:40)

6. Scrub to (or click) **`T8`** (rendered in red because `gate_passed === false`).
7. Point out the red alert banner above the DAG:
   `Execution paused at T8: guardrail failed` followed by the node's `llm_output`.
8. Click **Resume** to dismiss the banner for `T8` only; note that the `T8` node stays red and other ticks remain unaffected.

## 3. Forking from a Step & Branch Switching (1:40 – 2:20)

9. Switch to the **Fork** tab in the side panel, select a step (e.g. `T5` or `T6`), choose **Edit Prompt** (`edited_prompt`) or **Edit State (JSON)** (`edited_state`), enter a branch name, and click **Fork from this step**.
10. Show the response summary (`steps cached, cost $...`) and the **Source** line (`Live API` when backed by `POST /api/branches/fork`, or `Mock fallback` with reason when offline). When backed by the database, the branch selector automatically switches to and loads the new branch (when offline, the UI stays on the current branch and displays a clear error banner).

## 4. Click-to-Compare Diff Inspector & Drift Gauge (2:20 – 3:05)

11. Click one DAG node to set **LEFT** (shows the `LEFT` badge on the node and in the toolbar), then click a second DAG node to set **RIGHT** (clicking a third node starts over).
12. Switch to the **Diff** tab to inspect the **Diff Inspector** (the Left/Right tick dropdowns remain available as a fallback):
    - Side-by-side Monaco `DiffEditor` output comparing `memory_blob_json` state snapshots (notice the distinct state diffs when comparing `main` vs `fork-1`).
    - Ordered RFC 6902 patch list (`add`, `remove`, `replace`) — computed on the backend via `POST /api/diffs/compare` when online, or computed locally from the loaded snapshots' `memory_blob_json` when offline.
    - **`Diff: X.X ms`** timing badge (targeting `< 50 ms`) and **`Live API`** / **`Offline`** source badge.
    - **Semantic Drift** gauge (`0.00`–`1.00`, or `Distance unavailable` when offline or when embeddings are missing).

## 5. Load Demo, Offline Export & Import (3:05 – 3:45)

13. Click **Load demo** in the toolbar to fetch `/samples/demo.chronosync.json` (12 `main` steps, failed gate at `T8`, and `fork-1` from tick `6` with distinct `llm_output`) and cache it in IndexedDB.
14. Click **Export** to download `<branch_name>.chronosync.json`.
15. Stop the backend API (or switch to offline), click **Import**, and select the exported `.chronosync.json` file (optionally demonstrate an invalid file first to show the inline validation error).
16. Show that the imported timeline loads immediately, updates the badge to **Cached**, and persists across a full page reload.

## Known Limitations

- **Live API, branch listing & SSE stream require a running backend and PostgreSQL database**: `GET /api/branches`, `GET /api/branches/:id/timeline`, `GET /api/branches/:id/events`, `POST /api/branches/fork`, and `POST /api/diffs/compare` all query PostgreSQL via Prisma on `localhost:8000`. Without a running database, the UI falls back to IndexedDB or bundled mock data (with real offline RFC 6902 structural diffs), and switching to a newly mocked fork branch cannot load from the server.
- **Cosine distance requires stored pgvector embeddings and live API**: When offline or when `state_snapshots.embedding_vector` is `NULL` for either compared snapshot, semantic distance is `null` and the Diff Inspector displays `Distance unavailable`.
- **StateDiff / DiffPatch persistence when embeddings are missing**: `POST /api/diffs/compare` persists `StateDiff` (`vector_cosine_distance: null`) and `DiffPatch` rows atomically (via migration `20261201134617_allow_null_diff_distance` in PostgreSQL). On the client-side identical-hash fast path (`left_state_hash === right_state_hash`), `compareStates()` short-circuits before calling the API and returns `diff_id: null` (direct `POST /api/diffs/compare` calls persist and return a `diff_id`).
- **Live updates use SSE rather than WebSockets**, and **browser caching uses IndexedDB rather than SQLite WAL** (see `web/README.md`).
- **Fork execution replay**: `POST /api/branches/fork` performs copy-on-write step mapping in PostgreSQL; re-running an agent from the forked step requires the Python interceptor runtime alongside the database.
