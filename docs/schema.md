# ChronoSync Schema (PostgreSQL 16 + pgvector)

| Table              | PK                               | Purpose                                                             |
| ------------------ | -------------------------------- | ------------------------------------------------------------------- |
| agents             | agent_id                         | Model + temperature config                                          |
| state_snapshots    | state_hash (SHA-256)             | Deduplicated state blob + 1536-d embedding                          |
| execution_nodes    | node_id                          | One LLM step; points at a snapshot                                  |
| branches           | branch_id                        | Branch tree (parent, fork tick, locked seed, edits)                 |
| branch_step_map    | (branch_id, lamport_tick)        | Pointer from branch+tick to node; is_cached_cow marks forked prefix |
| intercepted_io     | (node_id, io_seq_no)             | Recorded HTTP/fs reads for replay                                   |
| ast_vfs_guardrails | guardrail_id (unique node_id)    | Gate metrics per node                                               |
| state_diffs        | diff_id (unique left+right hash) | Cached cosine distance                                              |
| diff_patches       | (diff_id, patch_idx)             | RFC 6902 patches for a diff                                         |

## Key invariants

- state_hash = SHA-256 of canonical JSON (sorted keys, no whitespace).
- Fork copies pointers for ticks < K only; no snapshot/node rows created.
- Commit and fork run in one transaction; failures leave no rows.

## Endpoints

| Method | Path                                | Success                                                          | Errors                                                                                     |
| ------ | ----------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| POST   | /api/steps/commit                   | 201 `{node_id, state_hash, gate_passed, cumulative_cost}`        | 400 invalid_body, 404 unknown_branch_or_agent, 409 tick_already_committed_on_branch        |
| POST   | /api/branches/fork                  | 201 `{new_branch_id, cached_steps_copied, replay_token_cost: 0}` | 400 invalid_body / fork_tick_beyond_parent, 404 unknown_parent_branch, 422 nothing_to_fork |
| GET    | /api/branches/:branchId/state/:tick | 200 state blob                                                   | 400 invalid_tick, 404 no_step_at_tick                                                      |
| POST   | /api/agents                         | 201 `{agent_id}`                                                 | 400 model_name_required                                                                    |
| POST   | /api/branches                       | 201 `{branch_id}`                                                | 400 invalid_locked_prng_seed                                                               |
| GET    | /api/branches                       | 200 branch list                                                  | 500 failed_to_list_branches                                                                |
| GET    | /api/branches/:id/timeline          | 200 `{branch_info, nodes, edges, snapshots_by_tick}`             | 404 branch_not_found                                                                       |
| GET    | /api/branches/:id/events            | SSE `timeline-updated`                                           | 404 branch_not_found                                                                       |
| POST   | /api/diffs/compare                  | 200 `{diff_id, vector_cosine_distance, rfc6902_patches}`          | 400 invalid_body, 404 snapshot_not_found                                                   |

Notes: `fork_lamport_tick` must be ≥ 1 and ≤ the parent's last tick. Ticks below K are
pointer-copied with `is_cached_cow = true`; the edit is stored on the new branch row.
