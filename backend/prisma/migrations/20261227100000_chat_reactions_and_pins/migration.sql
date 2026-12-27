-- Add persistent message reactions and pin metadata.
-- Safe to apply more than once in a preview environment.
ALTER TABLE "ChatMessage"
  ADD COLUMN IF NOT EXISTS "reactions" JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "is_pinned" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "pinned_by" TEXT,
  ADD COLUMN IF NOT EXISTS "pinned_at" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "ChatMessage_room_pinned_created_idx"
  ON "ChatMessage" ("room_id", "is_pinned", "created_at");
