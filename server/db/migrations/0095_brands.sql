CREATE TABLE "brand_versions" (
  "id" text NOT NULL,
  "version" integer NOT NULL,
  "name" text NOT NULL,
  "visibility" text NOT NULL,
  "owner_id" text NOT NULL,
  "workspace_id" text,
  "content" jsonb NOT NULL,
  CONSTRAINT "brand_versions_id_version_pk" PRIMARY KEY ("id", "version")
);
--> statement-breakpoint
CREATE INDEX "brand_scope" ON "brand_versions" ("workspace_id", "visibility", "owner_id");
--> statement-breakpoint
CREATE TABLE "brand_links" (
  "canvas_id" text PRIMARY KEY NOT NULL,
  "kit_id" text NOT NULL,
  "version" integer NOT NULL,
  "components" jsonb NOT NULL,
  "guide_hash" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brand_asset_refs" (
  "asset_id" text NOT NULL REFERENCES "assets" ("id") ON DELETE RESTRICT,
  "resource_id" text NOT NULL,
  "version" integer NOT NULL,
  CONSTRAINT "brand_asset_refs_asset_id_resource_id_version_pk" PRIMARY KEY ("asset_id", "resource_id", "version")
);
--> statement-breakpoint
CREATE TABLE "brand_uploads" (
  "asset_id" text PRIMARY KEY NOT NULL REFERENCES "assets" ("id") ON DELETE CASCADE,
  "workspace_id" text,
  "name" text NOT NULL
);
