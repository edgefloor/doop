CREATE TABLE "tondo_template_versions" (
  "id" text NOT NULL,
  "version" integer NOT NULL,
  "publisher" text NOT NULL,
  "workspace_id" text,
  "visibility" text NOT NULL,
  "name" text NOT NULL,
  "details" jsonb NOT NULL,
  "design" jsonb NOT NULL,
  "files" jsonb NOT NULL,
  PRIMARY KEY ("id", "version")
);
--> statement-breakpoint
CREATE INDEX "tondo_template_scope" ON "tondo_template_versions" ("visibility", "workspace_id", "publisher");
--> statement-breakpoint
CREATE TABLE "tondo_template_copies" (
  "user_id" text NOT NULL,
  "workspace" text NOT NULL,
  "request_id" text NOT NULL,
  "input" text NOT NULL,
  "canvas_id" text NOT NULL,
  "ready" boolean DEFAULT false NOT NULL,
  PRIMARY KEY ("user_id", "workspace", "request_id")
);
