-- Inline the generated foreign keys so replay after an earlier migration's COMMIT is safe.
CREATE TABLE IF NOT EXISTS "issue" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL CONSTRAINT "issue_workspace_id_workspace_id_fk" REFERENCES "workspace"("id") ON DELETE cascade,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"priority" text,
	"assignee_id" text CONSTRAINT "issue_assignee_id_user_id_fk" REFERENCES "user"("id") ON DELETE set null,
	"label_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"due_date" date,
	"parent_id" text CONSTRAINT "issue_parent_id_issue_id_fk" REFERENCES "issue"("id") ON DELETE set null,
	"creator_id" text CONSTRAINT "issue_creator_id_user_id_fk" REFERENCES "user"("id") ON DELETE set null,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"deleted_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "issue_activity" (
	"id" text PRIMARY KEY NOT NULL,
	"issue_id" text NOT NULL CONSTRAINT "issue_activity_issue_id_issue_id_fk" REFERENCES "issue"("id") ON DELETE cascade,
	"user_id" text CONSTRAINT "issue_activity_user_id_user_id_fk" REFERENCES "user"("id") ON DELETE set null,
	"body" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "issue_comment" (
	"id" text PRIMARY KEY NOT NULL,
	"issue_id" text NOT NULL CONSTRAINT "issue_comment_issue_id_issue_id_fk" REFERENCES "issue"("id") ON DELETE cascade,
	"user_id" text CONSTRAINT "issue_comment_user_id_user_id_fk" REFERENCES "user"("id") ON DELETE set null,
	"body" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "issue_label" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL CONSTRAINT "issue_label_workspace_id_workspace_id_fk" REFERENCES "workspace"("id") ON DELETE cascade,
	"name" text NOT NULL,
	"color" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "issue_workspace_number_unique" ON "issue" USING btree ("workspace_id","number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issue_workspace_updated_idx" ON "issue" USING btree ("workspace_id","updated_at","id") WHERE "issue"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issue_parent_idx" ON "issue" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issue_assignee_idx" ON "issue" USING btree ("assignee_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issue_creator_idx" ON "issue" USING btree ("creator_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issue_activity_issue_created_idx" ON "issue_activity" USING btree ("issue_id","created_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issue_activity_user_idx" ON "issue_activity" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issue_comment_issue_created_idx" ON "issue_comment" USING btree ("issue_id","created_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "issue_comment_user_idx" ON "issue_comment" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "issue_label_workspace_name_unique" ON "issue_label" USING btree ("workspace_id",lower("name"));
--> statement-breakpoint
-- The API's string limits count UTF-16 units. Each supplementary character costs two.
CREATE OR REPLACE FUNCTION pg_temp.clip_issue_text(input text, max_units integer)
RETURNS text LANGUAGE plpgsql STRICT AS $$
DECLARE
  clipped text := left(input, max_units);
  excess integer;
BEGIN
  LOOP
    excess := length(clipped) + regexp_count(clipped, '[\U00010000-\U0010ffff]') - max_units;
    EXIT WHEN excess <= 0;
    clipped := left(clipped, -((excess + 1) / 2));
  END LOOP;
  RETURN clipped;
END $$;
--> statement-breakpoint
-- Archive and copy atomically, including empty trackers. A replay skips completed trackers.
-- Keep the original rows intact: trackers could have arbitrary extra columns or renamed options.
DO $$
DECLARE
  tracker_id text;
  tracker record;
  columns_by_name jsonb;
  trim_chars constant text := E' \t\n\u000b\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
  label_option jsonb;
  label_name text;
  label_id text;
  label_count integer;
  label_map jsonb;
  last_number integer;
  source record;
  assigned_user text;
BEGIN
  FOR tracker_id IN
    SELECT id FROM user_table_definitions
    WHERE archived_at IS NULL AND metadata->>'issueTrackerId' = id
    ORDER BY workspace_id, created_at, id
  LOOP
    -- Match withLockedTable and wait for in-flight row writes before reading the live schema.
    PERFORM pg_advisory_xact_lock(hashtextextended('user_table_schema:' || tracker_id, 0));
    UPDATE user_table_definitions
    SET archived_at = now(), updated_at = now()
    WHERE id = tracker_id AND archived_at IS NULL AND metadata->>'issueTrackerId' = id
    RETURNING workspace_id, schema INTO tracker;
    CONTINUE WHEN NOT FOUND;

    SELECT jsonb_object_agg(lower(col->>'name'), col) INTO columns_by_name
    FROM jsonb_array_elements(tracker.schema->'columns') col;

    -- Select cells store option ids, which are unique only within their own column.
    label_map := '{}'::jsonb;
    SELECT count(*) INTO label_count FROM issue_label WHERE workspace_id = tracker.workspace_id;
    FOR label_option IN SELECT value FROM jsonb_array_elements(columns_by_name #> '{labels,options}')
    LOOP
      label_name := btrim(pg_temp.clip_issue_text(btrim(label_option->>'name', trim_chars), 64), trim_chars);
      CONTINUE WHEN nullif(label_name, '') IS NULL OR label_option->>'id' IS NULL;
      SELECT id INTO label_id FROM issue_label
      WHERE workspace_id = tracker.workspace_id AND lower(name) = lower(label_name);
      IF NOT FOUND THEN
        CONTINUE WHEN label_count >= 100;
        INSERT INTO issue_label (id, workspace_id, name, color)
        VALUES (gen_random_uuid()::text, tracker.workspace_id, label_name,
          CASE lower(label_name)
            WHEN 'bug' THEN '#ef4444'
            WHEN 'feature' THEN '#8b5cf6'
            ELSE '#3b82f6'
          END)
        RETURNING id INTO label_id;
        label_count := label_count + 1;
      END IF;
      label_map := label_map || jsonb_build_object(label_option->>'id', label_id);
    END LOOP;

    SELECT coalesce(max(number), 0) INTO last_number FROM issue WHERE workspace_id = tracker.workspace_id;
    -- The cursor streams one tracker's rows in creation order, bounded by its table id.
    FOR source IN
      SELECT id, created_at, updated_at, created_by,
        secret_provenance_version IS NULL OR (secret_provenance_version = 1 AND EXISTS (
          SELECT 1 FROM user_table_row_secret_provenance p
          WHERE p.row_id = r.id AND p.content_updated_at = r.updated_at
            AND p.status = 'exact' AND p.entries = '[]'::jsonb
        )) AS safe_to_copy,
        btrim(data ->> coalesce(columns_by_name #>> '{title,id}', 'title'), trim_chars) AS title,
        data ->> coalesce(columns_by_name #>> '{description,id}', 'description') AS description,
        nullif(data ->> coalesce(columns_by_name #>> '{status,id}', 'status'), '') AS status,
        nullif(data ->> coalesce(columns_by_name #>> '{priority,id}', 'priority'), '') AS priority,
        nullif(btrim(data ->> coalesce(columns_by_name #>> '{assignee,id}', 'assignee')), '') AS assignee,
        data -> coalesce(columns_by_name #>> '{labels,id}', 'labels') AS labels,
        left(data ->> coalesce(columns_by_name #>> '{due_date,id}', 'due_date'), 10) AS due_date
      FROM user_table_rows r
      WHERE table_id = tracker_id AND workspace_id = tracker.workspace_id
      ORDER BY created_at, id
    LOOP
      IF NOT source.safe_to_copy THEN
        RAISE EXCEPTION 'Cannot migrate issue tracker %, row %: tracked rows require current, exact, empty v1 secret provenance', tracker_id, source.id;
      END IF;

      -- The prototype used enum ids, but recreated select options can have opaque ids.
      IF source.status NOT IN ('open', 'in_progress', 'done') THEN
        source.status := coalesce((
          SELECT replace(lower(btrim(opt->>'name')), ' ', '_')
          FROM jsonb_array_elements(columns_by_name #> '{status,options}') opt
          WHERE opt->>'id' = source.status
        ), source.status);
      END IF;
      IF source.priority NOT IN ('low', 'medium', 'high', 'urgent') THEN
        source.priority := coalesce((
          SELECT lower(btrim(opt->>'name'))
          FROM jsonb_array_elements(columns_by_name #> '{priority,options}') opt
          WHERE opt->>'id' = source.priority
        ), source.priority);
      END IF;

      -- A stale grant cannot give a Search-only member access to their organization's workspace.
      SELECT u.id INTO assigned_user
      FROM "user" u JOIN permissions p ON p.user_id = u.id
      WHERE p.entity_type = 'workspace' AND p.entity_id = tracker.workspace_id
        AND (u.id = source.assignee OR lower(btrim(u.email)) = lower(source.assignee))
        AND NOT EXISTS (
          SELECT 1 FROM workspace w JOIN member m ON m.organization_id = w.organization_id
          WHERE w.id = tracker.workspace_id AND m.user_id = u.id AND m.seat_class = 'search'
        )
      ORDER BY (u.id = source.assignee) DESC, u.id LIMIT 1;

      last_number := last_number + 1;
      INSERT INTO issue (
        id, workspace_id, number, title, description, status, priority, assignee_id,
        label_ids, due_date, creator_id, created_at, updated_at
      ) VALUES (
        source.id, tracker.workspace_id, last_number,
        coalesce(nullif(rtrim(pg_temp.clip_issue_text(source.title, 500), trim_chars), ''), 'Untitled issue'),
        pg_temp.clip_issue_text(concat_ws(E'\n\n', nullif(source.description, ''),
          CASE WHEN assigned_user IS NULL THEN 'Assignee: ' || source.assignee END,
          CASE WHEN source.status NOT IN ('open', 'in_progress', 'done') THEN 'Status: ' || source.status END,
          CASE WHEN source.priority NOT IN ('low', 'medium', 'high', 'urgent') THEN 'Priority: ' || source.priority END), 50000),
        CASE WHEN source.status IN ('in_progress', 'done') THEN source.status ELSE 'open' END,
        CASE WHEN source.priority IN ('low', 'medium', 'high', 'urgent') THEN source.priority END,
        assigned_user,
        ARRAY(SELECT label_map->>value FROM jsonb_array_elements_text(
          CASE WHEN jsonb_typeof(source.labels) = 'array' THEN source.labels ELSE jsonb_build_array(source.labels) END
        ) WITH ORDINALITY WHERE label_map ? value GROUP BY label_map->>value ORDER BY min(ordinality)),
        CASE WHEN source.due_date ~ '^\d{4}-\d{2}-\d{2}$' AND pg_input_is_valid(source.due_date, 'date')
          THEN source.due_date::date END,
        source.created_by, source.created_at, source.updated_at
      );
    END LOOP;
  END LOOP;
END $$;
