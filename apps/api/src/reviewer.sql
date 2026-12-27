-- Only the installation operator can record an independently verified qualification.
-- Existing approvals have no package binding and must be reviewed afresh.
create table reviewer_credentials (
  user_id text primary key references users on delete cascade,
  verified_by text not null check (length(trim(verified_by)) > 0),
  evidence_ref text not null check (length(trim(evidence_ref)) > 0),
  verified_at timestamptz not null default now(),
  expires_at timestamptz not null check (expires_at > verified_at)
);
alter table approvals add column package_sha256 text;
alter table quotes add column package_sha256 text;
alter table test_results add column operator_id text references users on delete set null;
