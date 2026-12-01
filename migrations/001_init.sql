create table if not exists users (
  telegram_id bigint primary key,
  first_name text not null,
  last_name text,
  username text,
  photo_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists libraries (
  telegram_id bigint primary key references users (telegram_id) on delete cascade,
  playlists jsonb not null default '[]'::jsonb,
  tracks jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
