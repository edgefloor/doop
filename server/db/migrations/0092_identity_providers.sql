-- Never merge accounts on a conflict. A pre-existing duplicate must be resolved by its operator.
CREATE UNIQUE INDEX "account_provider_subject" ON "account" ("provider_id", "account_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "account_whop_owner" ON "account" ("user_id") WHERE "provider_id" = 'whop';
--> statement-breakpoint
CREATE TABLE "auth_issuer" (
  "provider_id" text PRIMARY KEY NOT NULL,
  "issuer" text NOT NULL
);
