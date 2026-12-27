CREATE TABLE "learn_instructors" (
  "workspace_id" text NOT NULL,
  "user_id" text NOT NULL,
  PRIMARY KEY ("workspace_id", "user_id"),
  FOREIGN KEY ("workspace_id", "user_id") REFERENCES "workspace_members" ("workspace_id", "user_id") ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE "learn_lessons" (
  "slug" text PRIMARY KEY,
  "workspace_id" text,
  "draft" jsonb NOT NULL,
  "published_version" integer
);
--> statement-breakpoint
CREATE INDEX "learn_workspace" ON "learn_lessons" ("workspace_id");
--> statement-breakpoint
CREATE TABLE "learn_versions" (
  "slug" text NOT NULL REFERENCES "learn_lessons" ("slug"),
  "version" integer NOT NULL,
  "content" jsonb NOT NULL,
  PRIMARY KEY ("slug", "version")
);
--> statement-breakpoint
CREATE TABLE "learn_attempts" (
  "id" serial PRIMARY KEY,
  "user_id" text NOT NULL,
  "destination" text NOT NULL,
  "slug" text NOT NULL,
  "version" integer NOT NULL,
  "request_key" text NOT NULL UNIQUE,
  "started_at" bigint NOT NULL,
  "canvas_id" text UNIQUE,
  "checked" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "completed" boolean NOT NULL DEFAULT false,
  FOREIGN KEY ("slug", "version") REFERENCES "learn_versions" ("slug", "version")
);
--> statement-breakpoint
CREATE INDEX "learn_by_member" ON "learn_attempts" ("user_id", "destination", "slug", "id");
--> statement-breakpoint
CREATE INDEX "learn_by_lesson" ON "learn_attempts" ("slug", "user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "learn_pending" ON "learn_attempts" ("user_id", "destination", "slug") WHERE "canvas_id" IS NULL;
