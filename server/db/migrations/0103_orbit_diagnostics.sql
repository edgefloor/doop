CREATE TABLE "orbit_diagnostics" (
	"id" text PRIMARY KEY NOT NULL,
	"started" bigint NOT NULL,
	"provider" text NOT NULL,
	"events" text NOT NULL
);
