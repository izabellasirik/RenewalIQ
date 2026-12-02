-- 0098 The AI usage log and read cache accept 'money_statement' (Income & expenses → Import statement →
-- "Read with AI", clicked by an admin; the lines are reviewed before anything is saved). Needs 0090.
-- Re-runnable. Rollback: supabase/release/rollback_0098.sql.

do $$
begin
  if to_regclass('public.ai_usage_events') is null or to_regclass('public.ai_read_cache') is null then
    raise exception '0098 needs 0082 and 0090.';
  end if;
end $$;

alter table public.ai_read_cache drop constraint if exists ai_read_cache_operation_check;
alter table public.ai_read_cache add constraint ai_read_cache_operation_check
  check (operation in ('structured_extraction', 'transcription', 'email_extraction', 'notes_summary', 'market_directory', 'money_statement'));
alter table public.ai_usage_events drop constraint if exists ai_usage_events_operation_check;
alter table public.ai_usage_events add constraint ai_usage_events_operation_check
  check (operation in ('structured_extraction', 'transcription', 'email_extraction', 'notes_summary', 'market_directory', 'money_statement'));
