-- Lab records are corrected by recording another reading. The serial and
-- firmware a reading belongs to must never be reassigned after the fact.
create trigger prototypes_append_only before update on prototypes
  for each row execute function forbid_change();
create trigger results_append_only before update on test_results
  for each row when (
    (to_jsonb(new) - 'operator_id') is distinct from (to_jsonb(old) - 'operator_id')
    or (new.operator_id is distinct from old.operator_id and new.operator_id is not null)
  ) execute function forbid_change();
create index results_prototype on test_results (prototype_id, created_at, id);
