-- A fresh install needs only the unique bucket index. Keep a live database's
-- optional accelerator through the API rollout. Remove it separately after
-- checking production plans (see apps/api/README.md). Drizzle runs this in
-- a transaction, where DROP INDEX CONCURRENTLY is not available.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.usage_model_stats LIMIT 1) THEN
    DROP INDEX IF EXISTS public.usage_model_stats_user_minute;
  END IF;
END $$;
