-- Additive device identity only; no existing table shape or user authority changes.
-- Earlier migrations can end the runner transaction, so every statement tolerates replay.
CREATE TABLE IF NOT EXISTS "worker" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"platform" text NOT NULL,
	"credential_hash" text NOT NULL,
	"credential_expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "worker_id_workspace_unique" UNIQUE("id","workspace_id"),
	CONSTRAINT "worker_credential_hash_check" CHECK ("worker"."credential_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "worker_credential_lifetime_check" CHECK ("worker"."credential_expires_at" > "worker"."created_at"),
	CONSTRAINT "worker_revoked_at_check" CHECK ("worker"."revoked_at" IS NULL OR "worker"."revoked_at" >= "worker"."created_at"),
	CONSTRAINT "worker_platform_check" CHECK ("worker"."platform" IN ('linux', 'win32')),
	CONSTRAINT "worker_name_check" CHECK (char_length(btrim("worker"."name")) >= 1 AND char_length("worker"."name") <= 128)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "worker_enrollment" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"issued_by" text,
	"code_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"redeemed_worker_id" uuid,
	CONSTRAINT "worker_enrollment_code_hash_check" CHECK ("worker_enrollment"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "worker_enrollment_lifetime_check" CHECK ("worker_enrollment"."expires_at" > "worker_enrollment"."created_at"),
	CONSTRAINT "worker_enrollment_revoked_at_check" CHECK ("worker_enrollment"."revoked_at" IS NULL OR "worker_enrollment"."revoked_at" >= "worker_enrollment"."created_at"),
	CONSTRAINT "worker_enrollment_consumption_check" CHECK (("worker_enrollment"."consumed_at" IS NULL AND "worker_enrollment"."redeemed_worker_id" IS NULL) OR
        ("worker_enrollment"."consumed_at" IS NOT NULL AND "worker_enrollment"."redeemed_worker_id" IS NOT NULL
          AND "worker_enrollment"."consumed_at" >= "worker_enrollment"."created_at" AND "worker_enrollment"."consumed_at" < "worker_enrollment"."expires_at"
          AND ("worker_enrollment"."revoked_at" IS NULL OR "worker_enrollment"."consumed_at" < "worker_enrollment"."revoked_at")))
);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'worker_workspace_id_workspace_id_fk' AND conrelid = 'worker'::regclass) THEN
    ALTER TABLE "worker" ADD CONSTRAINT "worker_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'worker_enrollment_workspace_id_workspace_id_fk' AND conrelid = 'worker_enrollment'::regclass) THEN
    ALTER TABLE "worker_enrollment" ADD CONSTRAINT "worker_enrollment_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'worker_enrollment_issued_by_user_id_fk' AND conrelid = 'worker_enrollment'::regclass) THEN
    ALTER TABLE "worker_enrollment" ADD CONSTRAINT "worker_enrollment_issued_by_user_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'worker_enrollment_redeemed_worker_workspace_fk' AND conrelid = 'worker_enrollment'::regclass) THEN
    ALTER TABLE "worker_enrollment" ADD CONSTRAINT "worker_enrollment_redeemed_worker_workspace_fk" FOREIGN KEY ("redeemed_worker_id","workspace_id") REFERENCES "public"."worker"("id","workspace_id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "worker_credential_hash_unique" ON "worker" USING btree ("credential_hash");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "worker_workspace_created_id_idx" ON "worker" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "worker_enrollment_code_hash_unique" ON "worker_enrollment" USING btree ("code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "worker_enrollment_redeemed_worker_unique" ON "worker_enrollment" USING btree ("redeemed_worker_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "worker_enrollment_workspace_created_id_idx" ON "worker_enrollment" USING btree ("workspace_id","created_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "worker_enrollment_issued_by_idx" ON "worker_enrollment" USING btree ("issued_by");