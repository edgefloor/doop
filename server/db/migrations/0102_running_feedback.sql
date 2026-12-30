CREATE INDEX "feedback_running_idx" ON "feedback" ("canvas_id")
  WHERE "claimed_by_resident" IS TRUE AND "delivered_at" IS NOT NULL AND "completed_at" IS NULL AND "failed_at" IS NULL;
