create table if not exists lyrics_cache (
  cache_key text primary key,
  artist text not null,
  title text not null,
  duration_sec integer,
  status text not null,
  synced_lyrics text,
  plain_lyrics text,
  lrclib_id integer,
  matched_artist text,
  matched_title text,
  matched_duration_sec integer,
  source text not null default 'lrclib',
  fetched_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists lyrics_cache_expires_at_idx on lyrics_cache (expires_at);
