ALTER TABLE "tasks" ADD COLUMN "orbit_checkpoint" text, ADD COLUMN "orbit_phase" text, ADD COLUMN "guidance" jsonb;
--> statement-breakpoint
ALTER TABLE "feedback" ADD COLUMN "orbit_checkpoint" text, ADD COLUMN "orbit_phase" text, ADD COLUMN "guidance" jsonb;
