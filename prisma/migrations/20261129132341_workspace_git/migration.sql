-- Spec 8 ("Owned tables"; plan WP3: webhook_events.parked_at and the coding worker's claim index): the event status
-- WAITING_WORKSPACE, the workspace lease (one row, made by its first claim: no seeded row, plan WP15) and one row
-- per coding job. Adds only; no existing row changes.

-- AlterEnum
ALTER TYPE "webhook_event_status" ADD VALUE 'WAITING_WORKSPACE';

-- AlterTable
ALTER TABLE "webhook_events" ADD COLUMN     "parked_at" TIMESTAMPTZ;

-- CreateTable
CREATE TABLE "workspace" (
    "id" TEXT NOT NULL,
    "holder_event_id" UUID,
    "holder_task_id" UUID,
    "taken_at" TIMESTAMPTZ,
    "expires_at" TIMESTAMPTZ,

    CONSTRAINT "workspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "workspace_jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "task_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "queued_at" TIMESTAMPTZ,
    "waited_for_run_id" UUID,
    "waited_for" TEXT,
    "ahead" INTEGER,
    "queued_body" TEXT,
    "queued_post_state" TEXT,
    "queued_comment_id" TEXT,
    "started_at" TIMESTAMPTZ,
    "folder" TEXT NOT NULL,
    "base_branch" TEXT,
    "base_commit" TEXT,
    "fetch_ms" INTEGER,
    "worktree_ms" INTEGER,
    "setup_ms" INTEGER,
    "env_file" BOOLEAN NOT NULL DEFAULT false,
    "setup_command" TEXT,
    "setup_exit_code" INTEGER,
    "setup_output" TEXT,
    "ended_at" TIMESTAMPTZ,
    "outcome" TEXT,
    "cause" TEXT,
    "worktree" TEXT,

    CONSTRAINT "workspace_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workspace_jobs_event_id_idx" ON "workspace_jobs"("event_id");

-- CreateIndex
CREATE INDEX "workspace_jobs_task_id_created_at_idx" ON "workspace_jobs"("task_id", "created_at");

-- CreateIndex
CREATE INDEX "workspace_jobs_run_id_idx" ON "workspace_jobs"("run_id");

-- CreateIndex
CREATE INDEX "webhook_events_status_parked_at_available_at_received_at_idx" ON "webhook_events"("status", "parked_at", "available_at", "received_at");

-- AddForeignKey
ALTER TABLE "workspace_jobs" ADD CONSTRAINT "workspace_jobs_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "workspace_jobs" ADD CONSTRAINT "workspace_jobs_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
