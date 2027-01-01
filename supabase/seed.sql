-- Self-host seed. Not a migration, and not applied by the hosted migration path.
-- Idempotent. supabase start and supabase db reset run this file.
-- Domains and the actors land on that first run.
-- The default project needs the first admin, so the setup command runs this
-- file again after it creates that person. Until then it notices and skips the
-- project.
--   node scripts/setup.mjs --email you@example.com

INSERT INTO public.domains (code, label, initial, color, archived, is_system, sort_order)
VALUES
  ('ld', 'LD', 'LD', '#c4a35a', false, false, 10),
  ('cb', 'CB', 'CB', '#5eb8e0', false, false, 20),
  ('shared', 'Shared', 'SH', '#9a8fd4', false, true, 30)
ON CONFLICT (code) DO NOTHING;

INSERT INTO ops.agent_actors (actor, kind, match_mode, job_name, notes)
VALUES (
  'projects_creation_gate',
  'service',
  'exact',
  NULL,
  'Self-host project creation gate'
)
ON CONFLICT (actor) DO NOTHING;

-- Actors the MCP server writes approval cards as. approval_create refuses a
-- requested_by that is not registered here, so without these rows an agent can
-- create a task but cannot open any card (task_request_promote, approval_create,
-- and the four propose/confirm tools below all fail with "is not a registered
-- actor").
INSERT INTO ops.agent_actors (actor, kind, match_mode, job_name, notes)
VALUES
  ('mcp', 'service', 'exact', NULL, 'approval_create default when a caller passes no requested_by'),
  ('mcp:charter_propose_version', 'service', 'exact', NULL, 'MCP charter_propose_version cards'),
  ('mcp:icp_propose_version', 'service', 'exact', NULL, 'MCP icp_propose_version cards'),
  ('mcp:outcome_confirm', 'service', 'exact', NULL, 'MCP outcome_confirm cards'),
  ('mcp:product_upsert', 'service', 'exact', NULL, 'MCP product_upsert cards')
ON CONFLICT (actor) DO NOTHING;

-- The actor a meeting check-in (meeting_graph_checkin) writes its follow-up
-- cards as. Without this row the meeting is saved but every follow-up card is
-- skipped with "is not a registered actor", and no task is proposed.
INSERT INTO ops.agent_actors (actor, kind, match_mode, job_name, notes)
VALUES ('actor:meeting-ingest-note', 'agent', 'exact', NULL, 'Meeting check-in follow-up cards')
ON CONFLICT (actor) DO NOTHING;

-- New installs start on the New UI (Home, Inbox, Work, Organization) with the
-- fuller Home. Each user can switch back from the account menu. Only owners and
-- admins can read app_settings, so a member starts on the old sidebar until they
-- turn the New UI on for themselves. Delete either row to change the default.
INSERT INTO public.app_settings (key, value)
VALUES
  ('feature.cockpit_four_destinations', 'true'),
  ('feature.cockpit_task_first', 'true')
ON CONFLICT (key) DO NOTHING;

DO $$
DECLARE
  v_owner uuid;
  v_project uuid := '00000000-0000-4000-a000-000000000010';
BEGIN
  SELECT u.id INTO v_owner
  FROM auth.users u
  WHERE u.id = (
    SELECT NULLIF(btrim(value), '')::uuid
    FROM public.app_settings
    WHERE key = 'owner_user_id'
  );

  IF v_owner IS NULL THEN
    RAISE NOTICE 'self-host seed: there is no first admin yet. Run: node scripts/setup.mjs --email <address>';
    RETURN;
  END IF;

  PERFORM set_config('app.project_gate_bypass', 'on', true);

  INSERT INTO public.projects (
    id, name, slug, project_type, parent_id, kind, classification, status, domain, owner_user_id
  ) VALUES (
    v_project, 'Default', 'default', 'root', NULL, 'system', 'internal', 'active', 'shared', v_owner
  )
  ON CONFLICT (id) DO NOTHING;

  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = v_project) THEN
    RAISE EXCEPTION 'self-host seed: default project was not created';
  END IF;

  INSERT INTO public.app_settings (key, value)
  VALUES ('default_project_id', v_project::text)
  ON CONFLICT (key) DO NOTHING;
END
$$;

-- The actor the app closes tasks as, and the pull request check gate workflow,
-- switched off. Without that row a task assigned to an agent cannot be closed.
-- An upgrade gets both from its migration.
SELECT public.install_task_close_setup();
