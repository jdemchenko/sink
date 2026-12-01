create table if not exists import_jobs (
  id text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists import_jobs_updated_at_idx on import_jobs (updated_at desc);
