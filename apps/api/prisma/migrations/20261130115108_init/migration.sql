CREATE EXTENSION IF NOT EXISTS vector;

-- CreateTable
CREATE TABLE "agents" (
    "agent_id" TEXT NOT NULL,
    "model_name" TEXT NOT NULL,
    "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agents_pkey" PRIMARY KEY ("agent_id")
);

-- CreateTable
CREATE TABLE "state_snapshots" (
    "state_hash" CHAR(64) NOT NULL,
    "memory_blob_json" JSONB NOT NULL,
    "embedding_vector" vector(1536),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "state_snapshots_pkey" PRIMARY KEY ("state_hash")
);

-- CreateTable
CREATE TABLE "execution_nodes" (
    "node_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "state_hash" CHAR(64) NOT NULL,
    "lamport_tick" INTEGER NOT NULL,
    "prompt_input" TEXT NOT NULL,
    "llm_output" TEXT NOT NULL,
    "token_cost" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "execution_nodes_pkey" PRIMARY KEY ("node_id")
);

-- CreateTable
CREATE TABLE "branches" (
    "branch_id" TEXT NOT NULL,
    "name" TEXT,
    "parent_branch_id" TEXT,
    "fork_lamport_tick" INTEGER,
    "locked_prng_seed" BIGINT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "edited_prompt" TEXT,
    "edited_state" JSONB,

    CONSTRAINT "branches_pkey" PRIMARY KEY ("branch_id")
);

-- CreateTable
CREATE TABLE "branch_step_map" (
    "branch_id" TEXT NOT NULL,
    "lamport_tick" INTEGER NOT NULL,
    "node_id" TEXT NOT NULL,
    "is_cached_cow" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "branch_step_map_pkey" PRIMARY KEY ("branch_id","lamport_tick")
);

-- CreateTable
CREATE TABLE "intercepted_io" (
    "node_id" TEXT NOT NULL,
    "io_seq_no" INTEGER NOT NULL,
    "io_type" TEXT NOT NULL,
    "req_payload" JSONB NOT NULL,
    "res_payload" JSONB,

    CONSTRAINT "intercepted_io_pkey" PRIMARY KEY ("node_id","io_seq_no")
);

-- CreateTable
CREATE TABLE "ast_vfs_guardrails" (
    "guardrail_id" TEXT NOT NULL,
    "node_id" TEXT NOT NULL,
    "files_created_delta" INTEGER NOT NULL DEFAULT 0,
    "max_allowed_files" INTEGER NOT NULL DEFAULT 0,
    "net_loc_delta" INTEGER NOT NULL DEFAULT 0,
    "dead_ast_nodes" INTEGER NOT NULL DEFAULT 0,
    "gate_passed" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ast_vfs_guardrails_pkey" PRIMARY KEY ("guardrail_id")
);

-- CreateTable
CREATE TABLE "state_diffs" (
    "diff_id" TEXT NOT NULL,
    "left_state_hash" CHAR(64) NOT NULL,
    "right_state_hash" CHAR(64) NOT NULL,
    "vector_cosine_distance" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "state_diffs_pkey" PRIMARY KEY ("diff_id")
);

-- CreateTable
CREATE TABLE "diff_patches" (
    "diff_id" TEXT NOT NULL,
    "patch_idx" INTEGER NOT NULL,
    "op" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "old_value" JSONB,
    "new_value" JSONB,

    CONSTRAINT "diff_patches_pkey" PRIMARY KEY ("diff_id","patch_idx")
);

-- CreateIndex
CREATE INDEX "execution_nodes_state_hash_idx" ON "execution_nodes"("state_hash");

-- CreateIndex
CREATE INDEX "execution_nodes_agent_id_idx" ON "execution_nodes"("agent_id");

-- CreateIndex
CREATE INDEX "branches_parent_branch_id_idx" ON "branches"("parent_branch_id");

-- CreateIndex
CREATE INDEX "branch_step_map_node_id_idx" ON "branch_step_map"("node_id");

-- CreateIndex
CREATE UNIQUE INDEX "ast_vfs_guardrails_node_id_key" ON "ast_vfs_guardrails"("node_id");

-- CreateIndex
CREATE INDEX "state_diffs_right_state_hash_idx" ON "state_diffs"("right_state_hash");

-- CreateIndex
CREATE UNIQUE INDEX "state_diffs_left_state_hash_right_state_hash_key" ON "state_diffs"("left_state_hash", "right_state_hash");

-- AddForeignKey
ALTER TABLE "execution_nodes" ADD CONSTRAINT "execution_nodes_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("agent_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "execution_nodes" ADD CONSTRAINT "execution_nodes_state_hash_fkey" FOREIGN KEY ("state_hash") REFERENCES "state_snapshots"("state_hash") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branches" ADD CONSTRAINT "branches_parent_branch_id_fkey" FOREIGN KEY ("parent_branch_id") REFERENCES "branches"("branch_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_step_map" ADD CONSTRAINT "branch_step_map_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("branch_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_step_map" ADD CONSTRAINT "branch_step_map_node_id_fkey" FOREIGN KEY ("node_id") REFERENCES "execution_nodes"("node_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "intercepted_io" ADD CONSTRAINT "intercepted_io_node_id_fkey" FOREIGN KEY ("node_id") REFERENCES "execution_nodes"("node_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ast_vfs_guardrails" ADD CONSTRAINT "ast_vfs_guardrails_node_id_fkey" FOREIGN KEY ("node_id") REFERENCES "execution_nodes"("node_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "state_diffs" ADD CONSTRAINT "state_diffs_left_state_hash_fkey" FOREIGN KEY ("left_state_hash") REFERENCES "state_snapshots"("state_hash") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "state_diffs" ADD CONSTRAINT "state_diffs_right_state_hash_fkey" FOREIGN KEY ("right_state_hash") REFERENCES "state_snapshots"("state_hash") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diff_patches" ADD CONSTRAINT "diff_patches_diff_id_fkey" FOREIGN KEY ("diff_id") REFERENCES "state_diffs"("diff_id") ON DELETE RESTRICT ON UPDATE CASCADE;


CREATE INDEX IF NOT EXISTS "state_snapshots_embedding_hnsw_idx"
ON "state_snapshots" USING hnsw ("embedding_vector" vector_cosine_ops);
