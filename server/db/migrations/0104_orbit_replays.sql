CREATE TABLE "orbit_replays" (
  "attempt" text NOT NULL,
  "part" integer NOT NULL,
  "canvas_id" text NOT NULL REFERENCES "canvases" ("id") ON DELETE CASCADE,
  "started" bigint NOT NULL,
  "payload" text NOT NULL,
  PRIMARY KEY ("attempt", "part")
);
--> statement-breakpoint
CREATE INDEX "orbit_replays_started" ON "orbit_replays" ("started");
--> statement-breakpoint
CREATE INDEX "orbit_replays_canvas" ON "orbit_replays" ("canvas_id");
