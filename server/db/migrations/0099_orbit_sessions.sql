CREATE TABLE "orbit_sessions" (
  "task_id" text PRIMARY KEY,
  "canvas_id" text NOT NULL REFERENCES "canvases" ("id") ON DELETE CASCADE,
  "scope" text NOT NULL,
  "snapshot" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX "orbit_sessions_canvas" ON "orbit_sessions" ("canvas_id");
