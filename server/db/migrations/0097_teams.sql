CREATE TABLE "whop_seat_priorities" (
  "workspace_id" text NOT NULL,
  "user_id" text NOT NULL,
  PRIMARY KEY ("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "whop_ownership_offers" (
  "workspace_id" text PRIMARY KEY NOT NULL,
  "owner_id" text NOT NULL,
  "user_id" text NOT NULL,
  "expires_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whop_team_activity" (
  "id" text PRIMARY KEY NOT NULL,
  "workspace_id" text NOT NULL,
  "actor_id" text NOT NULL,
  "action" text NOT NULL,
  "detail" text NOT NULL,
  "created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "whop_activity_by_team" ON "whop_team_activity" ("workspace_id","created_at");
