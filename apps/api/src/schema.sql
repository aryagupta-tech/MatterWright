-- Migration 001. Applied once, in order, inside a transaction.
create table users (id text primary key, email text unique, name text not null, password_hash text, guest boolean not null default false, created_at timestamptz not null default now());
create table orgs (id text primary key, name text not null, ai_budget_inr numeric not null default 25, created_at timestamptz not null default now());
create table memberships (org_id text not null references orgs on delete cascade, user_id text not null references users on delete cascade, role text not null check (role in ('owner','engineer','reviewer','viewer')), primary key (org_id, user_id));
create table sessions (token_hash text primary key, user_id text not null references users on delete cascade, org_id text not null references orgs on delete cascade, expires_at timestamptz not null);
create table api_keys (id text primary key, org_id text not null references orgs on delete cascade, user_id text not null references users on delete cascade, name text not null, key_hash text unique not null, scopes text[] not null, created_at timestamptz not null default now(), last_used_at timestamptz);

create table projects (
  id text primary key, org_id text not null references orgs on delete cascade, name text not null, stage text not null, stage_detail text,
  intent jsonb not null, extraction jsonb, envelope jsonb, spec jsonb, questions jsonb not null default '[]', device jsonb, candidates jsonb not null default '[]',
  selected_candidate_id text, head_revision_id text, copied_from text, created_by text not null references users, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index projects_org on projects (org_id, updated_at desc);
create table project_members (project_id text not null references projects on delete cascade, user_id text not null references users on delete cascade, role text not null check (role in ('engineer','reviewer','viewer')), primary key (project_id, user_id));

create table revisions (
  id text primary key, project_id text not null references projects on delete cascade, number int not null, hash text not null, parent_id text references revisions,
  design jsonb not null, reason text not null, author text not null, created_at timestamptz not null default now(), build_state text not null default 'active' check (build_state in ('active','done','cancelled')), unique (project_id, number));
create index revisions_active on revisions (build_state) where build_state = 'active';

create table nodes (
  revision_id text not null references revisions on delete cascade, kind text not null, status text not null, input_key text, reused boolean not null default false, attempts int not null default 0,
  engine_job_id text, progress jsonb, tools jsonb not null default '[]', metrics jsonb not null default '{}', error jsonb, queued_at timestamptz, started_at timestamptz, finished_at timestamptz, primary key (revision_id, kind));
create table node_cache (org_id text not null references orgs on delete cascade, input_key text not null, kind text not null, result jsonb not null, created_at timestamptz not null default now(), primary key (org_id, input_key));

create table artifacts (id text primary key, org_id text not null references orgs on delete cascade, project_id text not null references projects on delete cascade, revision_id text references revisions on delete cascade, node text not null, name text not null, kind text not null, media_type text not null, sha256 text not null, size bigint not null, created_at timestamptz not null default now(), unique (revision_id, node, name));
create index artifacts_sha on artifacts (sha256);
create table evidence (id text primary key, revision_id text not null references revisions on delete cascade, node text not null, check_id text not null, record jsonb not null, created_at timestamptz not null default now());
create index evidence_rev on evidence (revision_id);

create table proposals (id text primary key, project_id text not null references projects on delete cascade, base_revision_id text not null references revisions on delete cascade, source text not null, status text not null default 'open', summary text not null, rationale text not null default '', operations jsonb not null, body jsonb not null, created_by text not null, created_at timestamptz not null default now());
create table messages (id text primary key, project_id text not null references projects on delete cascade, role text not null, text text not null, english text, language text, proposal_id text references proposals on delete set null, created_at timestamptz not null default now());

create table approvals (id text primary key, revision_id text not null references revisions on delete cascade, revision_hash text not null, level text not null, reviewer_id text not null references users, reviewer_name text not null, statement text not null, scope text not null, by_human boolean not null, created_at timestamptz not null default now());
create table prototypes (id text primary key, project_id text not null references projects on delete cascade, revision_id text not null references revisions on delete cascade, revision_hash text not null, serial text not null, firmware_sha256 text not null, created_by text not null, created_at timestamptz not null default now(), unique (project_id, serial));
create table test_results (id text primary key, prototype_id text not null references prototypes on delete cascade, procedure_id text not null, origin text not null check (origin in ('physical','synthetic')), body jsonb not null, pass boolean not null, exclusion_reason text, operator text not null, created_at timestamptz not null default now());

create table quotes (id text primary key, project_id text not null references projects on delete cascade, revision_id text not null references revisions on delete cascade, revision_hash text not null, quantity int not null, status text not null, provider jsonb not null, body jsonb not null, created_by text not null, created_at timestamptz not null default now());
create table orders (id text primary key, quote_id text unique not null references quotes on delete cascade, project_id text not null references projects on delete cascade, status text not null, synthetic boolean not null, package_sha256 text not null, created_at timestamptz not null default now());
create table order_events (id bigint generated always as identity primary key, order_id text not null references orders on delete cascade, status text not null, note text not null, actor text not null, at timestamptz not null default now());

create table ai_calls (id bigint generated always as identity primary key, org_id text not null references orgs on delete cascade, project_id text, service text not null, model text not null, cost_inr numeric not null, cached boolean not null, ok boolean not null, latency_ms int not null, units jsonb not null, request_id text, error text, created_at timestamptz not null default now());
create index ai_calls_org on ai_calls (org_id);
create table ai_cache (key text primary key, service text not null, value jsonb not null, created_at timestamptz not null default now());

create table datasheets (id text primary key, org_id text not null references orgs on delete cascade, part_id text, name text not null, sha256 text not null, status text not null, result jsonb, error text, created_by text not null, created_at timestamptz not null default now());
create table idempotency (key text primary key, status int not null, body text not null, created_at timestamptz not null default now());
create table audit_log (id bigint generated always as identity primary key, org_id text not null, actor text not null, action text not null, subject text not null, detail jsonb not null default '{}', at timestamptz not null default now());
create index audit_org on audit_log (org_id, at desc);

-- A revision's content can never change, whatever code asks for it.
create function forbid_revision_edit() returns trigger language plpgsql as $$
begin
  if new.design is distinct from old.design or new.hash <> old.hash or new.number <> old.number or new.project_id <> old.project_id then raise exception 'revisions are immutable'; end if;
  return new;
end $$;
create trigger revisions_immutable before update on revisions for each row execute function forbid_revision_edit();
create function forbid_change() returns trigger language plpgsql as $$ begin raise exception '% is append-only', tg_table_name; end $$;
create trigger evidence_append_only before update on evidence for each row execute function forbid_change();
create trigger approvals_append_only before update on approvals for each row execute function forbid_change();
create trigger audit_append_only before update or delete on audit_log for each row execute function forbid_change();
