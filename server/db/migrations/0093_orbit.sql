ALTER TABLE "tasks" ADD COLUMN "orbit_context" jsonb;
--> statement-breakpoint
CREATE TABLE "orbit_project_instructions" (
  "canvas_id" text PRIMARY KEY REFERENCES "canvases"("id") ON DELETE CASCADE,
  "workspace_id" text REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orbit_organization_instructions" (
  "workspace_id" text PRIMARY KEY REFERENCES "workspaces"("id") ON DELETE CASCADE,
  "text" text NOT NULL
);
