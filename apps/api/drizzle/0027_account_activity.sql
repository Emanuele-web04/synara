CREATE TABLE "account_activity" (
	"account_key" text PRIMARY KEY NOT NULL,
	"last_opened_hour" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account_activity" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "account_activity_opened_hour_idx" ON "account_activity" USING btree ("last_opened_hour");