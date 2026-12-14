CREATE TABLE "artifact_object_cleanup" (
	"key" text PRIMARY KEY NOT NULL,
	"uploading" boolean DEFAULT false NOT NULL,
	"delete_after" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "artifact_object_cleanup" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "artifact_publications" ALTER COLUMN "html" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "artifact_publications" ADD COLUMN "object_key" text;--> statement-breakpoint
ALTER TABLE "artifact_publications" ADD COLUMN "storage_attempt_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "artifact_object_cleanup_due_idx" ON "artifact_object_cleanup" USING btree ("delete_after");--> statement-breakpoint
CREATE INDEX "artifact_publications_pending_idx" ON "artifact_publications" USING btree ("storage_attempt_at","id") WHERE "artifact_publications"."html" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "artifact_publications" ADD CONSTRAINT "artifact_publications_has_body" CHECK ("artifact_publications"."html" IS NOT NULL OR "artifact_publications"."object_key" IS NOT NULL);
--> statement-breakpoint
-- Preserve older SQL writers during the copy phase. Updates from an older
-- container know nothing about object_key and must invalidate stale copies.
-- This also covers administrative takedowns and transactional account erasure.
CREATE FUNCTION retire_artifact_object() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.html IS NOT NULL AND NEW.html IS DISTINCT FROM OLD.html
       AND NEW.object_key IS NOT DISTINCT FROM OLD.object_key THEN
      NEW.object_key := NULL;
      NEW.storage_attempt_at := NULL;
    END IF;
    IF NEW.object_key IS NOT DISTINCT FROM OLD.object_key THEN
      RETURN NEW;
    END IF;
  END IF;
  IF OLD.object_key IS NOT NULL THEN
    -- A viewer may have received the old reference moments before a
    -- replacement. Give that request time to finish. DELETE revokes now.
    INSERT INTO public.artifact_object_cleanup(key, delete_after)
    VALUES (OLD.object_key, CASE WHEN TG_OP = 'UPDATE' THEN now() + interval '2 minutes' ELSE now() END);
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER retire_artifact_object BEFORE UPDATE OR DELETE ON "artifact_publications"
FOR EACH ROW EXECUTE FUNCTION retire_artifact_object();
