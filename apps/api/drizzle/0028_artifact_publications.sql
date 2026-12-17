CREATE TABLE "artifact_publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"artifact_id" text NOT NULL,
	"revision" text NOT NULL,
	"title" text NOT NULL,
	"html" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "artifact_publications" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "artifact_publications_owner_idx" ON "artifact_publications" USING btree ("user_id","artifact_id");