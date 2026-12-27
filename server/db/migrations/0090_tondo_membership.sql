CREATE TABLE "whop_access" (
	"user_id" text PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"workspace_id" text,
	"product" text,
	"capacity" integer DEFAULT 0 NOT NULL,
	"expires_at" bigint DEFAULT 0 NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"selected" text,
	CONSTRAINT "whop_access_subject_unique" UNIQUE("subject"),
	CONSTRAINT "whop_access_workspace_id_unique" UNIQUE("workspace_id")
);
--> statement-breakpoint
CREATE TABLE "whop_connections" (
	"user_id" text NOT NULL,
	"credential" text NOT NULL,
	"workspace_id" text NOT NULL,
	CONSTRAINT "whop_connections_user_id_credential_pk" PRIMARY KEY("user_id","credential")
);
--> statement-breakpoint
CREATE TABLE "whop_events" (
	"id" text PRIMARY KEY NOT NULL,
	"received_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whop_invitations" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"subject" text NOT NULL,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whop_shared" (
	"canvas_id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "whop_reservation" ON "whop_invitations" USING btree ("workspace_id","subject");