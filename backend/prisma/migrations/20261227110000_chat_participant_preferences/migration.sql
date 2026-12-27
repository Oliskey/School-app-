-- Per-user chat list controls: pin, archive and mute.
ALTER TABLE "ChatParticipant"
  ADD COLUMN IF NOT EXISTS "is_pinned" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "muted_until" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "ChatParticipant_user_pinned_idx"
  ON "ChatParticipant" ("user_id", "is_pinned");
