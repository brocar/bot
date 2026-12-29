-- Earlier migrations can end the runner transaction, so every statement tolerates replay.
ALTER TABLE "worker" ADD COLUMN IF NOT EXISTS "last_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "worker" ADD COLUMN IF NOT EXISTS "capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'worker_capabilities_check' AND conrelid = 'worker'::regclass
  ) THEN
    ALTER TABLE "worker" ADD CONSTRAINT "worker_capabilities_check" CHECK ("worker"."capabilities" IN ('[]'::jsonb, '["sandbox"]'::jsonb)) NOT VALID;
  END IF;
END $$;