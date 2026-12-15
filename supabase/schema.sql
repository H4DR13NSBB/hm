-- =====================================================================
-- Duo: a shared daily board for two people
-- Run this whole file in Supabase: Dashboard > SQL Editor > New query.
-- It's safe to run again after any change: it only adds or updates, never
-- deletes your data. Keep it that way (create ... if not exists,
-- drop ... if exists before re-adding, and one definition per constraint).
-- =====================================================================

-- ---------------------------------------------------------------------
-- Members: the only users allowed to use the app (you add both by hand)
-- ---------------------------------------------------------------------
create table if not exists public.members (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 40)
);
alter table public.members enable row level security;

create or replace function public.is_member()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.members where user_id = auth.uid());
$$;

drop policy if exists "members can see members" on public.members;
create policy "members can see members"
  on public.members for select to authenticated
  using (public.is_member());

-- ---------------------------------------------------------------------
-- Settings: one row. The timezone decides when "midnight" is for both of you.
-- Change it in add-members.sql (e.g. 'Europe/Paris', 'America/New_York').
-- ---------------------------------------------------------------------
create table if not exists public.settings (
  id       boolean primary key default true check (id),
  timezone text not null default 'UTC' check (now() at time zone timezone is not null)
);
insert into public.settings default values on conflict do nothing;
alter table public.settings enable row level security;

drop policy if exists "members read settings" on public.settings;
create policy "members read settings"
  on public.settings for select to authenticated
  using (public.is_member());

-- Today's date in the board's timezone. Only today's section is editable.
create or replace function public.board_today()
returns date
language sql stable security definer set search_path = ''
as $$
  select (now() at time zone (select timezone from public.settings limit 1))::date;
$$;

-- ---------------------------------------------------------------------
-- Board items: notes and photos placed freely on a day's section.
-- Coordinates are in "board units": the board is 1000 units wide,
-- so the layout looks the same on every screen size.
-- ---------------------------------------------------------------------
create table if not exists public.items (
  id         bigint generated always as identity primary key,
  day        date not null default public.board_today(),
  author_id  uuid not null default auth.uid() references public.members(user_id) on delete cascade,
  kind       text not null check (kind in ('text', 'photo')),
  x          real not null check (x between 0 and 1000),
  y          real not null check (y between 0 and 100000),
  w          real check (w between 50 and 1000),        -- photo width
  aspect     real check (aspect between 0.1 and 10),    -- photo width / height
  size       real check (size between 10 and 200),      -- text size
  body       text check (char_length(body) <= 2000),
  image_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint item_content check (
    (kind = 'text'  and body is not null and char_length(btrim(body)) > 0)
    or
    (kind = 'photo' and image_path is not null and w is not null and aspect is not null)
  )
);
create index if not exists items_day_idx on public.items (day desc);

-- Kinds added later, as changes that are safe to re-run on an existing database.
-- This is the one place the rules for each kind live: to add a kind, edit
-- these two constraints here (never add a second copy further down).
--   gif, sticker   from GIPHY; the link is kept in body
--   audio, video   voice notes and videos; the file is in image_path like a
--                  photo, duration in seconds. Voice notes are a fixed-shape
--                  pill, so they keep a width and aspect too.
--   Drawings need nothing here: they're photos stored as transparent PNGs.
alter table public.items add column if not exists duration real check (duration between 0 and 600);
alter table public.items drop constraint if exists items_kind_check;
alter table public.items add constraint items_kind_check
  check (kind in ('text', 'photo', 'gif', 'sticker', 'audio', 'video'));
alter table public.items drop constraint if exists item_content;
alter table public.items add constraint item_content check (
  (kind = 'text'  and body is not null and char_length(btrim(body)) > 0)
  or
  (kind in ('photo', 'audio', 'video') and image_path is not null and w is not null and aspect is not null)
  or
  (kind in ('gif', 'sticker') and body ~ '^https://(media[0-9]*|i)\.giphy\.com/'
    and w is not null and aspect is not null)
);

alter table public.items enable row level security;

drop policy if exists "members read items" on public.items;
create policy "members read items"
  on public.items for select to authenticated
  using (public.is_member());

drop policy if exists "add to today only" on public.items;
create policy "add to today only"
  on public.items for insert to authenticated
  with check (
    public.is_member()
    and author_id = auth.uid()
    and day = public.board_today()
    and (image_path is null or image_path like auth.uid()::text || '/%')
  );

drop policy if exists "edit own items today only" on public.items;
create policy "edit own items today only"
  on public.items for update to authenticated
  using (author_id = auth.uid() and day = public.board_today())
  with check (
    author_id = auth.uid()
    and day = public.board_today()
    and (image_path is null or image_path like auth.uid()::text || '/%')
  );

drop policy if exists "delete own items today only" on public.items;
create policy "delete own items today only"
  on public.items for delete to authenticated
  using (author_id = auth.uid() and day = public.board_today());

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists items_touch on public.items;
create trigger items_touch before update on public.items
  for each row execute function public.touch_updated_at();

-- The N most recent days that have something on them, before a given day.
-- Used to load the board page by page as you scroll back in time.
create or replace function public.board_days(before date, n int default 7)
returns table (day date)
language sql stable set search_path = ''
as $$
  select distinct i.day from public.items i
   where i.day < before
   order by i.day desc
   limit least(n, 60);
$$;

-- ---------------------------------------------------------------------
-- Lists: shared checklists (call topics, groceries, ...). Both people can
-- add, tick, edit and delete anything. No day locking here.
-- ---------------------------------------------------------------------
create table if not exists public.lists (
  id         bigint generated always as identity primary key,
  name       text not null check (char_length(btrim(name)) between 1 and 60),
  created_by uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.list_items (
  id         bigint generated always as identity primary key,
  list_id    bigint not null references public.lists(id) on delete cascade,
  body       text not null check (char_length(btrim(body)) between 1 and 500),
  done       boolean not null default false,
  done_at    timestamptz,
  added_by   uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists list_items_list_idx on public.list_items (list_id);

alter table public.lists enable row level security;
alter table public.list_items enable row level security;

drop policy if exists "members manage lists" on public.lists;
create policy "members manage lists"
  on public.lists for all to authenticated
  using (public.is_member())
  with check (public.is_member());

drop policy if exists "members manage list items" on public.list_items;
create policy "members manage list items"
  on public.list_items for all to authenticated
  using (public.is_member())
  with check (public.is_member());

-- A first list to start with
insert into public.lists (name)
select 'Call topics' where not exists (select 1 from public.lists);

-- ---------------------------------------------------------------------
-- Trips: plan, ideas (entries with no day), map pins, packing list, money.
-- Both people can edit everything.
-- ---------------------------------------------------------------------
create table if not exists public.trips (
  id          bigint generated always as identity primary key,
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  destination text check (char_length(destination) <= 120),
  start_date  date not null,
  end_date    date not null,
  created_by  uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint trip_dates check (end_date >= start_date and end_date - start_date <= 90)
);

create table if not exists public.trip_entries (
  id           bigint generated always as identity primary key,
  trip_id      bigint not null references public.trips(id) on delete cascade,
  day          date,                -- null = idea, not scheduled yet
  time         time,
  kind         text not null default 'activity'
               check (kind in ('flight', 'train', 'stay', 'activity', 'food', 'transport', 'place', 'other')),
  title        text not null check (char_length(btrim(title)) between 1 and 200),
  place        text check (char_length(place) <= 300),
  url          text check (char_length(url) <= 2000),
  confirmation text check (char_length(confirmation) <= 120),
  notes        text check (char_length(notes) <= 4000),
  lat          double precision check (lat between -90 and 90),
  lng          double precision check (lng between -180 and 180),
  created_by   uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists trip_entries_trip_idx on public.trip_entries (trip_id);
alter table public.trip_entries drop constraint if exists trip_entries_kind_check;
alter table public.trip_entries add constraint trip_entries_kind_check
  check (kind in ('flight', 'train', 'stay', 'activity', 'food', 'transport', 'place', 'other'));

create table if not exists public.trip_expenses (
  id           bigint generated always as identity primary key,
  trip_id      bigint not null references public.trips(id) on delete cascade,
  kind         text not null default 'expense' check (kind in ('expense', 'settlement')),
  paid_by      uuid not null references public.members(user_id) on delete cascade,
  amount_cents integer not null check (amount_cents > 0 and amount_cents < 100000000),
  currency     text not null check (currency in ('USD', 'CHF')),
  note         text check (char_length(note) <= 200),
  spent_on     date not null default current_date,
  created_by   uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists trip_expenses_trip_idx on public.trip_expenses (trip_id);

-- How long an entry takes. Travel (flight, train, transport): `time` is the departure,
-- `end_time` the arrival and `tz_shift_min` how far the arrival clock is ahead, and
-- `duration_min` is worked out from them. Anything else picks a duration.
alter table public.trip_entries add column if not exists end_time time;
alter table public.trip_entries add column if not exists tz_shift_min smallint check (tz_shift_min between -1440 and 1440);
alter table public.trip_entries add column if not exists duration_min smallint check (duration_min between 1 and 2880);

-- Ticket: 'need' (still to buy), 'got' (bought) or 'none' (not needed); null = not said yet
alter table public.trip_entries add column if not exists ticket text check (ticket in ('need', 'got', 'none'));
-- Trains only: seat reservation, same values
alter table public.trip_entries add column if not exists seat text check (seat in ('need', 'got', 'none'));
-- Trains only: the arrival station (`place` is the departure station)
alter table public.trip_entries add column if not exists place_to text check (char_length(place_to) <= 300);
-- Stays only: the check-out day (`day` is check-in), so day 2 → day 6 = the nights of 2, 3, 4 and 5
alter table public.trip_entries add column if not exists end_day date;
alter table public.trip_entries drop constraint if exists trip_entries_end_day_check;
alter table public.trip_entries add constraint trip_entries_end_day_check
  check (end_day is null or (day is not null and end_day > day and end_day - day <= 90));

-- Card colour: the hue of its gradient (null = picked from the id)
alter table public.trips add column if not exists hue smallint check (hue between 0 and 359);

-- Dates are optional (a trip idea), but it's both or neither
alter table public.trips alter column start_date drop not null;
alter table public.trips alter column end_date drop not null;
alter table public.trips drop constraint if exists trip_dates;
alter table public.trips add constraint trip_dates check (
  (start_date is null and end_date is null)
  or (end_date >= start_date and end_date - start_date <= 90)
);

-- A trip's packing list is a normal list tied to the trip (hidden from the Lists tab)
alter table public.lists add column if not exists trip_id bigint references public.trips(id) on delete cascade;

alter table public.trips enable row level security;
alter table public.trip_entries enable row level security;
alter table public.trip_expenses enable row level security;

drop policy if exists "members manage trips" on public.trips;
create policy "members manage trips" on public.trips for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists "members manage trip entries" on public.trip_entries;
create policy "members manage trip entries" on public.trip_entries for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists "members manage trip expenses" on public.trip_expenses;
create policy "members manage trip expenses" on public.trip_expenses for all to authenticated
  using (public.is_member()) with check (public.is_member());

-- ---------------------------------------------------------------------
-- Mail: postcards. Front and back each have an optional photo and text.
-- The database picks when a card arrives (2-15 days, see below), and the
-- recipient can't read it before then. Once posted it can't be changed.
-- ---------------------------------------------------------------------
create table if not exists public.postcards (
  id          bigint generated always as identity primary key,
  from_id     uuid not null default auth.uid() references public.members(user_id) on delete cascade,
  to_id       uuid not null references public.members(user_id) on delete cascade,
  stamp       text not null check (char_length(stamp) between 1 and 30),
  front_image text,
  front_text  text check (char_length(front_text) <= 200),
  front_bg    text check (front_bg ~ '^#[0-9a-fA-F]{6}$'),
  back_image  text,
  back_text   text check (char_length(back_text) <= 500),
  back_bg     text check (back_bg ~ '^#[0-9a-fA-F]{6}$'),
  sent_at     timestamptz not null default now(),
  delivers_at timestamptz not null default now(),
  read_at     timestamptz,
  constraint postcard_to_someone_else check (to_id <> from_id),
  constraint postcard_has_front check (front_image is not null or char_length(btrim(coalesce(front_text, ''))) > 0)
);
-- A home-made stamp (stamp = 'custom'): any emoji, text and value, or a picture
alter table public.postcards add column if not exists stamp_emoji text check (char_length(stamp_emoji) <= 16);
alter table public.postcards add column if not exists stamp_label text check (char_length(stamp_label) <= 16);
alter table public.postcards add column if not exists stamp_value text check (char_length(stamp_value) <= 6);
alter table public.postcards add column if not exists stamp_color text check (stamp_color ~ '^#[0-9a-fA-F]{6}$');
alter table public.postcards add column if not exists stamp_image text;
create index if not exists postcards_to_idx on public.postcards (to_id, delivers_at);
create index if not exists postcards_from_idx on public.postcards (from_id);

-- Posting: the server stamps it and decides the delivery date.
-- Days in the post follow a normal distribution (mean 8.5, sd 2.2, Box-Muller),
-- redrawn until it lands in 2..15, so most cards take about a week.
create or replace function public.postcard_post()
returns trigger language plpgsql set search_path = '' as $$
declare d int;
begin
  new.from_id := auth.uid();
  new.sent_at := now();
  new.read_at := null;
  loop
    d := round(8.5 + 2.2 * sqrt(-2 * ln(1 - random())) * cos(2 * pi() * random()));
    exit when d between 2 and 15;
  end loop;
  new.delivers_at := now() + make_interval(days => d);
  return new;
end $$;

drop trigger if exists postcards_post on public.postcards;
create trigger postcards_post before insert on public.postcards
  for each row execute function public.postcard_post();

alter table public.postcards enable row level security;

drop policy if exists "read sent and arrived postcards" on public.postcards;
create policy "read sent and arrived postcards"
  on public.postcards for select to authenticated
  using (from_id = auth.uid() or (to_id = auth.uid() and delivers_at <= now()));

drop policy if exists "post postcards" on public.postcards;
create policy "post postcards"
  on public.postcards for insert to authenticated
  with check (
    public.is_member()
    and from_id = auth.uid()
    and exists (select 1 from public.members m where m.user_id = to_id)
    and (front_image is null or front_image like auth.uid()::text || '/%')
    and (back_image is null or back_image like auth.uid()::text || '/%')
    and (stamp_image is null or stamp_image like auth.uid()::text || '/%')
  );
-- no update/delete policies: once it's in the post, it's in the post

-- How many cards are on their way to me (just the number, not the cards)
create or replace function public.mail_in_transit()
returns int
language sql stable security definer set search_path = ''
as $$
  select count(*)::int from public.postcards where to_id = auth.uid() and delivers_at > now();
$$;

-- The recipient opened an arrived card
create or replace function public.mark_postcard_read(card_id bigint)
returns void
language sql security definer set search_path = ''
as $$
  update public.postcards set read_at = now()
   where id = card_id and to_id = auth.uid() and delivers_at <= now() and read_at is null;
$$;

-- ---------------------------------------------------------------------
-- Questions: conversation cards. The built-in deck lives in the app
-- (questions-data.js, ids "b1", "b2", ...). The database holds the questions
-- you add yourselves (ids "c<id>"), and which questions you've answered or
-- saved for later, shared between you both.
-- ---------------------------------------------------------------------
create table if not exists public.questions (
  id         bigint generated always as identity primary key,
  depth      text not null check (depth in ('surface', 'current', 'undertow', 'deepend', 'trench', 'riptide')),
  body       text not null check (char_length(btrim(body)) between 1 and 300),
  added_by   uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.question_marks (
  id           bigint generated always as identity primary key,
  question_key text not null unique check (question_key ~ '^[bc][0-9]+$'),
  status       text not null check (status in ('answered', 'saved')),
  marked_by    uuid default auth.uid() references public.members(user_id) on delete set null,
  marked_at    timestamptz not null default now(),
  created_at   timestamptz not null default now()
);

alter table public.questions enable row level security;
alter table public.question_marks enable row level security;

drop policy if exists "members manage questions" on public.questions;
create policy "members manage questions" on public.questions for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists "members manage question marks" on public.question_marks;
create policy "members manage question marks" on public.question_marks for all to authenticated
  using (public.is_member()) with check (public.is_member());

-- ---------------------------------------------------------------------
-- Games: Tic-tac-toe and Connect Four between the two of you. One row per
-- game; cells is the board row by row ('-' empty, 'x', 'o'). Only the person
-- whose turn it is can play, one mark at a time. A new game is a new row, so
-- finished games stay as the score.
-- ---------------------------------------------------------------------
create table if not exists public.games (
  id         bigint generated always as identity primary key,
  kind       text not null check (kind in ('tictactoe', 'connect4')),
  cells      text not null check (cells ~ '^[-xo]+$'),
  x_id       uuid not null references public.members(user_id) on delete cascade,
  o_id       uuid not null references public.members(user_id) on delete cascade,
  next_id    uuid not null references public.members(user_id) on delete cascade,
  moves      smallint not null default 0 check (moves >= 0),
  winner     text check (winner in ('x', 'o', 'draw')),
  created_by uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint game_size check (char_length(cells) = case kind when 'tictactoe' then 9 else 42 end),
  constraint game_players check (x_id <> o_id and next_id in (x_id, o_id))
);

alter table public.games enable row level security;

drop policy if exists "members read games" on public.games;
create policy "members read games" on public.games for select to authenticated
  using (public.is_member());

drop policy if exists "members start games" on public.games;
create policy "members start games" on public.games for insert to authenticated
  with check (public.is_member() and moves = 0 and winner is null and cells !~ '[xo]');

drop policy if exists "play on your turn" on public.games;
create policy "play on your turn" on public.games for update to authenticated
  using (public.is_member() and next_id = auth.uid() and winner is null)
  with check (public.is_member());

-- A move is exactly one new mark of your own, on an empty cell
create or replace function public.check_game_move()
returns trigger language plpgsql as $$
declare
  mark char := case when auth.uid() = old.x_id then 'x' else 'o' end;
  changed int := 0;
begin
  if new.kind <> old.kind or new.x_id <> old.x_id or new.o_id <> old.o_id or new.created_by is distinct from old.created_by then
    raise exception 'can''t change who is playing';
  end if;
  if new.moves <> old.moves + 1 or new.next_id = auth.uid() then
    raise exception 'one move at a time';
  end if;
  for i in 1..char_length(old.cells) loop
    if substr(new.cells, i, 1) <> substr(old.cells, i, 1) then
      if substr(old.cells, i, 1) <> '-' or substr(new.cells, i, 1) <> mark then
        raise exception 'not a valid move';
      end if;
      changed := changed + 1;
    end if;
  end loop;
  if changed <> 1 then raise exception 'one move at a time'; end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists games_check_move on public.games;
create trigger games_check_move before update on public.games
  for each row execute function public.check_game_move();

-- ---------------------------------------------------------------------
-- Draw & Guess: one of you draws a word, the other guesses it. The drawing
-- is kept as pen strokes (JSON), so it can be replayed and put on the board.
-- ---------------------------------------------------------------------
create table if not exists public.sketches (
  id          bigint generated always as identity primary key,
  word        text not null check (char_length(btrim(word)) between 1 and 40),
  strokes     jsonb not null check (jsonb_typeof(strokes) = 'array' and pg_column_size(strokes) < 200000),
  drawer_id   uuid not null default auth.uid() references public.members(user_id) on delete cascade,
  guesser_id  uuid not null references public.members(user_id) on delete cascade,
  guesses     text[] not null default '{}' check (cardinality(guesses) <= 100),
  status      text not null default 'guessing' check (status in ('guessing', 'guessed', 'gave_up')),
  pinned      boolean not null default false,   -- put on the board already
  created_at  timestamptz not null default now(),
  finished_at timestamptz,
  constraint sketch_two_people check (drawer_id <> guesser_id)
);

alter table public.sketches enable row level security;

drop policy if exists "members read sketches" on public.sketches;
create policy "members read sketches" on public.sketches for select to authenticated
  using (public.is_member());

drop policy if exists "draw for the other one" on public.sketches;
create policy "draw for the other one" on public.sketches for insert to authenticated
  with check (public.is_member() and drawer_id = auth.uid() and status = 'guessing' and guesses = '{}');

drop policy if exists "members play sketches" on public.sketches;
create policy "members play sketches" on public.sketches for update to authenticated
  using (public.is_member()) with check (public.is_member());

-- ---------------------------------------------------------------------
-- Pets (Cats): Battleship, but you pet the other one's cats. Each of you hides five
-- cats in an 8x8 garden (kitten 1x2, cat 1x3, loaf 2x2, long 1x4, longer 1x5).
-- cat_games is what both of you see: whose turn, where each one has petted
-- ('-' not tried, 'm' just grass, 'h' petted), and the cats petted all over.
-- cat_hides is where the cats are: only their owner can read it until the
-- game is over. Hiding and petting go through cat_hide() and cat_pet().
-- Pet a cat and you go again; pet all five and you win.
-- Once both have hidden their cats, three toys are dropped at random on
-- empty squares of each garden (cat_toys: you can read the toys in your own
-- garden, and the other garden's only once the game is over). Finding one gives you another go, and: the yarn ball rolls
-- to a cat (one of its squares gets petted), the feather pets the four
-- squares around it, the mouse is just the other go. In the pets string a
-- found toy is its letter: 'y' yarn, 'f' feather, 'r' mouse.
-- ---------------------------------------------------------------------
create table if not exists public.cat_games (
  id         bigint generated always as identity primary key,
  a_id       uuid not null references public.members(user_id) on delete cascade,  -- pets first
  b_id       uuid not null references public.members(user_id) on delete cascade,
  next_id    uuid not null references public.members(user_id) on delete cascade,
  a_ready    boolean not null default false,   -- has hidden their cats
  b_ready    boolean not null default false,
  a_pets     text not null default repeat('-', 64) check (a_pets ~ '^[-mhyfr]{64}$'),  -- where a has petted, in b's garden
  b_pets     text not null default repeat('-', 64) check (b_pets ~ '^[-mhyfr]{64}$'),
  a_found    jsonb not null default '[]',     -- b's cats that a has petted all over
  b_found    jsonb not null default '[]',
  moves      smallint not null default 0 check (moves >= 0),
  winner     uuid references public.members(user_id) on delete cascade,
  last_by    uuid references public.members(user_id) on delete set null,
  created_by uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint cat_players check (a_id <> b_id and next_id in (a_id, b_id))
);

create table if not exists public.cat_hides (
  game_id  bigint not null references public.cat_games(id) on delete cascade,
  owner_id uuid not null references public.members(user_id) on delete cascade,
  cats     jsonb not null,   -- [{ k, r, c, v }]: kind, top row, left column, lying vertically
  primary key (game_id, owner_id)
);

create table if not exists public.cat_toys (
  game_id  bigint not null references public.cat_games(id) on delete cascade,
  owner_id uuid not null references public.members(user_id) on delete cascade,  -- whose garden
  toys     jsonb not null,   -- [{ k, r, c, v }] like the cats, k = yarn / feather / mouse
  primary key (game_id, owner_id)
);

-- Toys came after the first version of this table: let the pets strings hold them
alter table public.cat_games drop constraint if exists cat_games_a_pets_check;
alter table public.cat_games drop constraint if exists cat_games_b_pets_check;
alter table public.cat_games add constraint cat_games_a_pets_check check (a_pets ~ '^[-mhyfr]{64}$');
alter table public.cat_games add constraint cat_games_b_pets_check check (b_pets ~ '^[-mhyfr]{64}$');

alter table public.cat_games enable row level security;
alter table public.cat_hides enable row level security;
alter table public.cat_toys enable row level security;

drop policy if exists "members read cat games" on public.cat_games;
create policy "members read cat games" on public.cat_games for select to authenticated
  using (public.is_member());

drop policy if exists "members start cat games" on public.cat_games;
create policy "members start cat games" on public.cat_games for insert to authenticated
  with check (public.is_member() and auth.uid() in (a_id, b_id) and not a_ready and not b_ready
    and moves = 0 and winner is null and a_pets !~ '[mh]' and b_pets !~ '[mh]'
    and a_found = '[]'::jsonb and b_found = '[]'::jsonb);

drop policy if exists "see your own cats, or all once it's over" on public.cat_hides;
create policy "see your own cats, or all once it's over" on public.cat_hides for select to authenticated
  using (owner_id = auth.uid() or exists (
    select 1 from public.cat_games g where g.id = game_id and g.winner is not null));

drop policy if exists "see the toys once it's over" on public.cat_toys;
drop policy if exists "see your own toys, or all once it's over" on public.cat_toys;
create policy "see your own toys, or all once it's over" on public.cat_toys for select to authenticated
  using (owner_id = auth.uid() or exists (
    select 1 from public.cat_games g where g.id = game_id and g.winner is not null));
-- no update/insert policies: games move on through cat_hide() and cat_pet()

-- The squares a cat lies on (row * 8 + column)
create or replace function public.cat_cells(cat jsonb)
returns int[] language plpgsql immutable set search_path = '' as $$
declare
  len int := case cat->>'k' when 'kitten' then 2 when 'cat' then 3 when 'long' then 4 when 'longer' then 5 when 'loaf' then 2
                 when 'yarn' then 1 when 'feather' then 1 when 'mouse' then 1 end;
  r int := (cat->>'r')::int;
  c int := (cat->>'c')::int;
  h int;
  w int;
  out int[] := '{}';
begin
  if len is null or r is null or c is null then raise exception 'that''s not a cat'; end if;
  if cat->>'k' = 'loaf' then h := 2; w := 2;
  elsif len = 1 then h := 1; w := 1;
  elsif coalesce((cat->>'v')::boolean, false) then h := len; w := 1;
  else h := 1; w := len;
  end if;
  if r < 0 or c < 0 or r + h > 8 or c + w > 8 then raise exception 'a cat is sticking out of the garden'; end if;
  for i in 0..h - 1 loop
    for j in 0..w - 1 loop
      out := out || ((r + i) * 8 + c + j);
    end loop;
  end loop;
  return out;
end $$;

-- Hide your cats in a game (once; then they stay put)
create or replace function public.cat_hide(g_id bigint, g_cats jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  g public.cat_games;
  x jsonb;
  cells int[];
  seen int[] := '{}';
  free int[];
  owner uuid;
begin
  select * into g from public.cat_games where id = g_id for update;
  if g.id is null or auth.uid() is null or auth.uid() not in (g.a_id, g.b_id) then raise exception 'not your game'; end if;
  if g.winner is not null then raise exception 'this game is over'; end if;
  if (auth.uid() = g.a_id and g.a_ready) or (auth.uid() = g.b_id and g.b_ready) then raise exception 'your cats are already hidden'; end if;
  if jsonb_typeof(g_cats) <> 'array' or jsonb_array_length(g_cats) <> 5
     or (select array_agg(e->>'k' order by e->>'k') from jsonb_array_elements(g_cats) e)
        is distinct from array['cat', 'kitten', 'loaf', 'long', 'longer'] then
    raise exception 'hide one of each cat';
  end if;
  for x in select * from jsonb_array_elements(g_cats) loop
    cells := public.cat_cells(x);
    if seen && cells then raise exception 'two cats can''t lie on the same square'; end if;
    seen := seen || cells;
  end loop;
  insert into public.cat_hides (game_id, owner_id, cats) values (g_id, auth.uid(), g_cats);
  update public.cat_games set
    a_ready = a_ready or auth.uid() = a_id,
    b_ready = b_ready or auth.uid() = b_id,
    last_by = auth.uid(), updated_at = now()
   where id = g_id
  returning * into g;

  -- both have hidden their cats: drop the toys on empty squares of each garden
  if g.a_ready and g.b_ready then
    foreach owner in array array[g.a_id, g.b_id] loop
      select array(select unnest(public.cat_cells(e.value)) from public.cat_hides h, jsonb_array_elements(h.cats) e
                    where h.game_id = g_id and h.owner_id = owner) into seen;
      free := array(select n from generate_series(0, 63) n where not (n = any(seen)) order by random() limit 3);
      insert into public.cat_toys (game_id, owner_id, toys) values (g_id, owner, jsonb_build_array(
        jsonb_build_object('k', 'yarn',    'r', free[1] / 8, 'c', free[1] % 8, 'v', false),
        jsonb_build_object('k', 'feather', 'r', free[2] / 8, 'c', free[2] % 8, 'v', false),
        jsonb_build_object('k', 'mouse',   'r', free[3] / 8, 'c', free[3] % 8, 'v', false)));
    end loop;
  end if;
end $$;

-- Pet one square of the other garden. Returns 'miss', 'pet' (part of a cat), 'whole'
-- (that finished a cat), or the toy found ('yarn', 'feather', 'mouse').
create or replace function public.cat_pet(g_id bigint, cell int)
returns text language plpgsql security definer set search_path = '' as $$
declare
  g public.cat_games;
  me uuid := auth.uid();
  rival uuid;
  pets text;
  got jsonb;
  hidden jsonb;
  x jsonb;
  y jsonb;
  cs int[];
  left_ int[];
  i int;
  toy text;
  result text;
  toys constant text[] := array['yarn', 'feather', 'mouse'];
begin
  select * into g from public.cat_games where id = g_id for update;
  if g.id is null or me is null or me not in (g.a_id, g.b_id) then raise exception 'not your game'; end if;
  if not (g.a_ready and g.b_ready) then raise exception 'the cats aren''t hidden yet'; end if;
  if g.winner is not null then raise exception 'this game is over'; end if;
  if g.next_id <> me then raise exception 'not your turn'; end if;
  if cell is null or cell < 0 or cell > 63 then raise exception 'that''s outside the garden'; end if;
  rival := case when me = g.a_id then g.b_id else g.a_id end;
  pets  := case when me = g.a_id then g.a_pets else g.b_pets end;
  got   := case when me = g.a_id then g.a_found else g.b_found end;
  if substr(pets, cell + 1, 1) <> '-' then raise exception 'already tried there'; end if;

  -- everything in their garden: the cats, then the toys
  select h.cats || coalesce(t.toys, '[]'::jsonb) into hidden
    from public.cat_hides h left join public.cat_toys t on t.game_id = h.game_id and t.owner_id = h.owner_id
   where h.game_id = g_id and h.owner_id = rival;

  select e.value into x from jsonb_array_elements(hidden) e where cell = any(public.cat_cells(e.value)) limit 1;
  if x is null then
    pets := overlay(pets placing 'm' from cell + 1 for 1);
    result := 'miss';
  elsif x->>'k' = any(toys) then
    toy := x->>'k';
    result := toy;
    pets := overlay(pets placing (case toy when 'yarn' then 'y' when 'feather' then 'f' else 'r' end) from cell + 1 for 1);
    if toy = 'yarn' then
      -- rolls to a cat: one of the cats' squares nobody has tried yet
      left_ := array(select n from jsonb_array_elements(hidden) e, unnest(public.cat_cells(e.value)) n
                      where not (e.value->>'k' = any(toys)) and substr(pets, n + 1, 1) = '-');
      if cardinality(left_) > 0 then
        i := left_[1 + floor(random() * cardinality(left_))::int];
        pets := overlay(pets placing 'h' from i + 1 for 1);
      end if;
    elsif toy = 'feather' then
      foreach i in array array[cell - 8, cell + 8, case when cell % 8 > 0 then cell - 1 else -1 end, case when cell % 8 < 7 then cell + 1 else -1 end] loop
        continue when i < 0 or i > 63 or substr(pets, i + 1, 1) <> '-';
        y := null;
        select e.value into y from jsonb_array_elements(hidden) e where i = any(public.cat_cells(e.value)) limit 1;
        if y is null then pets := overlay(pets placing 'm' from i + 1 for 1);
        elsif not (y->>'k' = any(toys)) then pets := overlay(pets placing 'h' from i + 1 for 1);
        end if; -- a toy next to it stays hidden
      end loop;
    end if;
  else
    pets := overlay(pets placing 'h' from cell + 1 for 1);
    result := 'pet';
  end if;

  -- cats that are now petted all over
  for x in select e.value from jsonb_array_elements(hidden) e loop
    continue when x->>'k' = any(toys) or got @> jsonb_build_array(x);
    cs := public.cat_cells(x);
    if not exists (select 1 from unnest(cs) as u(n) where substr(pets, u.n + 1, 1) <> 'h') then
      got := got || jsonb_build_array(x);
      if result = 'pet' then result := 'whole'; end if;
    end if;
  end loop;

  update public.cat_games set
    a_pets  = case when me = a_id then pets else a_pets end,
    b_pets  = case when me = b_id then pets else b_pets end,
    a_found = case when me = a_id then got else a_found end,
    b_found = case when me = b_id then got else b_found end,
    next_id = case when result = 'miss' then rival else me end,
    winner  = case when jsonb_array_length(got) = 5 then me end,
    moves = moves + 1, last_by = me, updated_at = now()
   where id = g_id;
  return result;
end $$;

-- Live updates
do $$
begin
  alter publication supabase_realtime add table public.sketches;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.games;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.cat_games;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.questions;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.question_marks;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.postcards;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.items;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.lists;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.list_items;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.trips;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.trip_entries;
exception when duplicate_object then null;
end $$;
do $$
begin
  alter publication supabase_realtime add table public.trip_expenses;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------
-- Storage: private bucket for photos, files stored as <user_id>/<id>.jpg
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

drop policy if exists "members view photos" on storage.objects;
create policy "members view photos"
  on storage.objects for select to authenticated
  using (bucket_id = 'photos' and public.is_member());

drop policy if exists "members upload to own folder" on storage.objects;
create policy "members upload to own folder"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'photos'
    and public.is_member()
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "members delete own photos" on storage.objects;
create policy "members delete own photos"
  on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------------
-- Gifts: a box with something hidden inside (a note, plus a photo,
-- drawing, GIF, sticker, voice note or video), opened by the other person.
-- Boxes exist on special days only (see gift_occasion):
--   1-24 December    advent: one box from each of you, every day
--   a birthday       only the other person gives one
--   the anniversary  one from each of you
-- Boxes can be filled ahead of time. The recipient doesn't see a box until
-- its day, and can't read what's inside until they've opened it (the
-- contents live in their own table, readable only then). Opening is only
-- possible on the day or later.
-- Birthdays and the anniversary are dates without a year, 'MM-DD'. Set them
-- in add-members.sql, not here (this file is public).
-- ---------------------------------------------------------------------
alter table public.members add column if not exists birthday text check (birthday ~ '^[01][0-9]-[0-3][0-9]$');
alter table public.settings add column if not exists anniversary text check (anniversary ~ '^[01][0-9]-[0-3][0-9]$');

create table if not exists public.gifts (
  id         bigint generated always as identity primary key,
  day        date not null,
  from_id    uuid not null default auth.uid() references public.members(user_id) on delete cascade,
  to_id      uuid not null references public.members(user_id) on delete cascade,
  occasion   text not null check (occasion in ('advent', 'birthday', 'anniversary')),
  opened_at  timestamptz,
  created_at timestamptz not null default now(),
  constraint gift_one_per_day unique (day, from_id),
  constraint gift_to_someone_else check (to_id <> from_id)
);

create table if not exists public.gift_contents (
  gift_id    bigint primary key references public.gifts(id) on delete cascade,
  note       text check (char_length(note) <= 500),
  kind       text check (kind in ('photo', 'gif', 'sticker', 'audio', 'video')), -- null = just the note
  body       text check (char_length(body) <= 2000),                             -- GIPHY link
  media_path text,                                                                -- photo, drawing, audio, video
  aspect     real check (aspect between 0.1 and 10),
  duration   real check (duration between 0 and 600),
  constraint gift_has_something check (kind is not null or char_length(btrim(coalesce(note, ''))) > 0),
  constraint gift_content_fields check (
    (kind is null and media_path is null and body is null)
    or (kind in ('photo', 'audio', 'video') and media_path is not null)
    or (kind in ('gif', 'sticker') and body ~ '^https://(media[0-9]*|i)\.giphy\.com/')
  )
);

-- What kind of box (if any) `giver` can give `receiver` on day `d`
create or replace function public.gift_occasion(d date, giver uuid, receiver uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select case
    when to_char(d, 'MM-DD') = (select birthday from public.members where user_id = receiver) then 'birthday'
    when to_char(d, 'MM-DD') = (select birthday from public.members where user_id = giver) then null
    when to_char(d, 'MM-DD') = (select anniversary from public.settings) then 'anniversary'
    when extract(month from d) = 12 and extract(day from d) <= 24 then 'advent'
  end;
$$;

-- Fill (or refill) your box for a day. Replaces your unopened box for that day.
create or replace function public.create_gift(
  g_day date, g_note text, g_kind text, g_body text, g_path text, g_aspect real, g_duration real
)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare receiver uuid; occ text; gid bigint;
begin
  if not public.is_member() then raise exception 'Not a member'; end if;
  if g_day < public.board_today() then raise exception 'That day is over'; end if;
  if g_day > public.board_today() + 400 then raise exception 'That''s too far ahead'; end if;
  select user_id into receiver from public.members where user_id <> auth.uid() limit 1;
  if receiver is null then raise exception 'There''s nobody to give it to'; end if;
  occ := public.gift_occasion(g_day, auth.uid(), receiver);
  if occ is null then raise exception 'There''s no box to fill on that day'; end if;
  if g_path is not null and g_path not like auth.uid()::text || '/%' then raise exception 'Not your file'; end if;
  if exists (select 1 from public.gifts where day = g_day and from_id = auth.uid() and opened_at is not null) then
    raise exception 'That box has already been opened';
  end if;
  delete from public.gifts where day = g_day and from_id = auth.uid();
  insert into public.gifts (day, from_id, to_id, occasion)
    values (g_day, auth.uid(), receiver, occ) returning id into gid;
  insert into public.gift_contents (gift_id, note, kind, body, media_path, aspect, duration)
    values (gid, nullif(btrim(g_note), ''), g_kind, g_body, g_path, g_aspect, g_duration);
  return gid;
end $$;

-- The recipient opens a box (its day or later)
create or replace function public.open_gift(gift_id bigint)
returns void
language sql security definer set search_path = ''
as $$
  update public.gifts set opened_at = now()
   where id = gift_id and to_id = auth.uid() and day <= public.board_today() and opened_at is null;
$$;

alter table public.gifts enable row level security;
alter table public.gift_contents enable row level security;

drop policy if exists "see own boxes, and boxes for me from their day" on public.gifts;
create policy "see own boxes, and boxes for me from their day"
  on public.gifts for select to authenticated
  using (from_id = auth.uid() or (to_id = auth.uid() and day <= public.board_today()));

drop policy if exists "take back unopened boxes" on public.gifts;
create policy "take back unopened boxes"
  on public.gifts for delete to authenticated
  using (from_id = auth.uid() and opened_at is null);

drop policy if exists "see inside own boxes, or once opened" on public.gift_contents;
create policy "see inside own boxes, or once opened"
  on public.gift_contents for select to authenticated
  using (exists (
    select 1 from public.gifts g
     where g.id = gift_id
       and (g.from_id = auth.uid() or (g.to_id = auth.uid() and g.opened_at is not null))
  ));
-- no insert/update policies: boxes are filled through create_gift()

do $$
begin
  alter publication supabase_realtime add table public.gifts;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------
-- AR photos (ar.js): something saved "on" a photo (a note, plus a photo,
-- drawing, GIF, sticker, voice note, video or link). Scanning the photo with
-- the camera brings it up. `mind` is MindAR's fingerprint of the photo
-- (base64), worked out on the phone that made it. Both of you see all of
-- them (except hidden ones, below); only the one who made it can delete it.
-- ---------------------------------------------------------------------
create table if not exists public.ar_photos (
  id           bigint generated always as identity primary key,
  author_id    uuid not null default auth.uid() references public.members(user_id) on delete cascade,
  image_path   text not null,                                   -- the photo you scan
  aspect       real not null check (aspect between 0.1 and 10),
  mind         text not null check (char_length(mind) < 4000000),
  note         text check (char_length(note) <= 500),
  kind         text check (kind in ('photo', 'gif', 'sticker', 'audio', 'video', 'link')), -- null = just the note
  body         text check (char_length(body) <= 2000),          -- GIPHY or link URL
  media_path   text,                                            -- photo, drawing, audio, video
  media_aspect real check (media_aspect between 0.1 and 10),
  duration     real check (duration between 0 and 600),
  created_at   timestamptz not null default now(),
  constraint ar_has_something check (kind is not null or char_length(btrim(coalesce(note, ''))) > 0),
  constraint ar_content_fields check (
    (kind is null and media_path is null and body is null)
    or (kind in ('photo', 'audio', 'video') and media_path is not null)
    or (kind in ('gif', 'sticker') and body ~ '^https://(media[0-9]*|i)\.giphy\.com/')
    or (kind = 'link' and body ~ '^https?://')
  )
);
create index if not exists ar_photos_created_idx on public.ar_photos (created_at desc);

-- hidden: a surprise. The other one doesn't see it in their list until they
-- find it by scanning the photo (found_at, set by ar_found()). The row is
-- still readable (the scan needs its fingerprint); the app keeps it out of view.
alter table public.ar_photos add column if not exists hidden boolean not null default false;
alter table public.ar_photos add column if not exists found_at timestamptz;

-- The other one scanned a hidden AR photo: it shows in their list from now on
create or replace function public.ar_found(ar_id bigint)
returns void
language sql security definer set search_path = ''
as $$
  update public.ar_photos set found_at = now()
   where id = ar_id and hidden and found_at is null
     and author_id <> auth.uid() and public.is_member();
$$;

alter table public.ar_photos enable row level security;

drop policy if exists "members read ar photos" on public.ar_photos;
create policy "members read ar photos" on public.ar_photos for select to authenticated
  using (public.is_member());

drop policy if exists "members add own ar photos" on public.ar_photos;
create policy "members add own ar photos" on public.ar_photos for insert to authenticated
  with check (
    public.is_member()
    and author_id = auth.uid()
    and image_path like auth.uid()::text || '/%'
    and (media_path is null or media_path like auth.uid()::text || '/%')
  );

drop policy if exists "delete own ar photos" on public.ar_photos;
create policy "delete own ar photos" on public.ar_photos for delete to authenticated
  using (author_id = auth.uid());

-- ---------------------------------------------------------------------
-- Notifications: push messages to your phones, sent by the duo-photos
-- Worker (cloudflare/photos-worker.js). Every minute it calls push_due(),
-- which works out what's new for each of you and moves its bookmarks on,
-- so nothing is sent twice. What each of you wants is in push_prefs.
--   board        new things on the board (batched, at most every
--                board_every minutes, 10 by default)
--   games        your turn, game over, Draw & Guess
--   mail         a postcard arrived
--   gifts        a box waiting for you today, at gifts_at (8:00 by default)
--                on your phone's own clock
--   trip_next    the next step of a trip: 3 h before a flight, 1 h before
--                a train or transport, 30 min before anything else
--   trip_arrive  20 min before a flight, train or transport arrives
-- Trip times are on the local clock, read in the phone's own timezone.
-- Board and game pushes are skipped while you have Duo open.
-- ---------------------------------------------------------------------
create table if not exists public.push_subscriptions (
  endpoint   text primary key check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  user_id    uuid not null references public.members(user_id) on delete cascade,
  p256dh     text not null check (char_length(p256dh) <= 200),
  auth       text not null check (char_length(auth) <= 100),
  timezone   text check (timezone is null or now() at time zone timezone is not null),
  lang       text not null default 'en' check (lang in ('en', 'fr')),
  updated_at timestamptz not null default now()
);

create table if not exists public.push_prefs (
  user_id     uuid primary key default auth.uid() references public.members(user_id) on delete cascade,
  board       boolean not null default true,
  games       boolean not null default true,
  mail        boolean not null default true,
  gifts       boolean not null default true,
  trip_next   boolean not null default true,
  trip_arrive boolean not null default true,
  active_at   timestamptz                       -- last seen with Duo open
);
alter table public.push_prefs add column if not exists board_every smallint not null default 10 check (board_every between 0 and 1440);
alter table public.push_prefs add column if not exists gifts_at time not null default '08:00';

-- Where push_due() got to, per person and topic (only the server reads it)
create table if not exists public.push_cursors (
  user_id uuid not null references public.members(user_id) on delete cascade,
  topic   text not null,
  at      timestamptz not null,
  primary key (user_id, topic)
);

alter table public.push_subscriptions enable row level security;
alter table public.push_prefs enable row level security;
alter table public.push_cursors enable row level security;

drop policy if exists "see own phones" on public.push_subscriptions;
create policy "see own phones" on public.push_subscriptions for select to authenticated
  using (user_id = auth.uid());
drop policy if exists "remove own phones" on public.push_subscriptions;
create policy "remove own phones" on public.push_subscriptions for delete to authenticated
  using (user_id = auth.uid());
-- adding goes through save_push_subscription()

drop policy if exists "manage own push prefs" on public.push_prefs;
create policy "manage own push prefs" on public.push_prefs for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.is_member());

-- Register this phone (or refresh it). A phone belongs to whoever signed in last.
create or replace function public.save_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_timezone text, p_lang text
)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.is_member() then raise exception 'Not a member'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id <> auth.uid();
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth, timezone, lang)
    values (p_endpoint, auth.uid(), p_p256dh, p_auth,
            case when exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then p_timezone end,
            case when p_lang = 'fr' then 'fr' else 'en' end)
  on conflict (endpoint) do update
    set p256dh = excluded.p256dh, auth = excluded.auth, timezone = excluded.timezone,
        lang = excluded.lang, updated_at = now();
  insert into public.push_prefs (user_id) values (auth.uid()) on conflict do nothing;
end $$;

-- Duo is open on screen (called every minute while it is)
create or replace function public.push_seen()
returns void
language sql security definer set search_path = ''
as $$
  insert into public.push_prefs (user_id, active_at)
  select auth.uid(), now() where public.is_member()
  on conflict (user_id) do update set active_at = now();
$$;

-- Moves a bookmark of push_due() on
create or replace function public.push_mark(uid uuid, t text, ts timestamptz)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.push_cursors (user_id, topic, at) values (uid, t, ts)
  on conflict (user_id, topic) do update set at = excluded.at;
$$;

-- What to send now: one row per notification, for the Worker to word and send.
create or replace function public.push_due()
returns table (user_id uuid, topic text, tag text, data jsonb)
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  t_now   timestamptz := now();
  t_rows  timestamptz := now() - interval '20 seconds'; -- a row saved this instant may not be visible yet
  bz      text := coalesce((select s.timezone from public.settings s limit 1), 'UTC');
  b_today date := (now() at time zone bz)::date;
  u_today date;
  at_gift timestamptz;
  m       record;
  r       record;
  other   text;
  active  boolean;
  uz      text;
  c       timestamptz;
  n       int;
  k       text;
begin
  for m in
    select p.* from public.push_prefs p
     where exists (select 1 from public.push_subscriptions s where s.user_id = p.user_id)
  loop
    select mb.display_name into other from public.members mb where mb.user_id <> m.user_id limit 1;
    active := coalesce(m.active_at > t_now - interval '2 minutes', false);
    -- This person's own clock (their phone's timezone), for gifts and trips
    uz := coalesce((select s.timezone from public.push_subscriptions s
                     where s.user_id = m.user_id and s.timezone is not null
                     order by s.updated_at desc limit 1), bz);

    -- Board: batched, at most every board_every minutes. While waiting, the bookmark stays put.
    c := greatest(coalesce((select pc.at from public.push_cursors pc where pc.user_id = m.user_id and pc.topic = 'board'), t_rows), t_rows - interval '1 hour');
    if not m.board then
      perform public.push_mark(m.user_id, 'board', t_rows);
    elsif coalesce((select pc.at from public.push_cursors pc where pc.user_id = m.user_id and pc.topic = 'board_sent'), '-infinity') <= t_now - make_interval(mins => m.board_every) then
      select count(*), min(i.kind) into n, k
        from public.items i where i.author_id <> m.user_id and i.created_at > c and i.created_at <= t_rows;
      if n > 0 and not active then
        user_id := m.user_id; topic := 'board'; tag := 'board';
        data := jsonb_build_object('from', other, 'n', n, 'kind', case when n = 1 then k end);
        return next;
        perform public.push_mark(m.user_id, 'board_sent', t_now);
      end if;
      perform public.push_mark(m.user_id, 'board', t_rows);
    end if;

    -- Games: the other one just played (your turn, or the game's over), or started one with you first
    c := greatest(coalesce((select pc.at from public.push_cursors pc where pc.user_id = m.user_id and pc.topic = 'games'), t_rows), t_rows - interval '1 hour');
    if m.games and not active then
      for r in
        select g.id, g.kind, g.winner, g.moves from public.games g
         where g.next_id = m.user_id and g.updated_at > c and g.updated_at <= t_rows
           and not (g.moves = 0 and g.created_by = m.user_id)
      loop
        user_id := m.user_id; topic := 'games'; tag := 'game-' || r.id;
        data := jsonb_build_object('from', other, 'game', r.kind, 'winner', r.winner, 'new', r.moves = 0);
        return next;
      end loop;
      for r in
        select sk.id, sk.word, sk.status, sk.guesser_id = m.user_id as for_me from public.sketches sk
         where (sk.guesser_id = m.user_id and sk.created_at > c and sk.created_at <= t_rows)
            or (sk.drawer_id = m.user_id and sk.status <> 'guessing' and sk.finished_at > c and sk.finished_at <= t_rows)
      loop
        user_id := m.user_id; topic := 'games'; tag := 'sketch-' || r.id;
        data := jsonb_build_object('from', other, 'sketch', case when r.for_me then 'new' else r.status end,
          'word', case when not r.for_me then r.word end);
        return next;
      end loop;
      -- Cats: they've hidden theirs and wait for yours, it's your turn, or they won
      for r in
        select g.id, g.winner, case when g.a_id = m.user_id then g.a_ready else g.b_ready end as ready from public.cat_games g
         where m.user_id in (g.a_id, g.b_id) and coalesce(g.last_by, g.created_by) <> m.user_id
           and g.updated_at > c and g.updated_at <= t_rows
           and (g.winner is not null
                or not (case when g.a_id = m.user_id then g.a_ready else g.b_ready end)
                or (g.next_id = m.user_id and g.a_ready and g.b_ready))
      loop
        user_id := m.user_id; topic := 'games'; tag := 'cats-' || r.id;
        data := jsonb_build_object('from', other, 'game', 'cats', 'winner', case when r.winner is not null then 'won' end, 'new', not r.ready);
        return next;
      end loop;
    end if;
    perform public.push_mark(m.user_id, 'games', t_rows);

    -- Mail: postcards whose delivery time has just passed
    c := greatest(coalesce((select pc.at from public.push_cursors pc where pc.user_id = m.user_id and pc.topic = 'mail'), t_now), t_now - interval '3 days');
    if m.mail then
      select count(*) into n from public.postcards p
       where p.to_id = m.user_id and p.delivers_at > c and p.delivers_at <= t_now;
      if n > 0 then
        user_id := m.user_id; topic := 'mail'; tag := 'mail';
        data := jsonb_build_object('from', other, 'n', n);
        return next;
      end if;
    end if;
    perform public.push_mark(m.user_id, 'mail', t_now);

    -- Gifts: from gifts_at on the phone's clock on their day (and any box filled
    -- for today after that). Never before the box's day has started on the board.
    u_today := (t_now at time zone uz)::date;
    at_gift := (u_today + m.gifts_at) at time zone uz;
    if t_now >= at_gift and b_today >= u_today then
      c := coalesce((select pc.at from public.push_cursors pc where pc.user_id = m.user_id and pc.topic = 'gifts'), '-infinity');
      if m.gifts then
        select count(*), max(g.occasion) into n, k from public.gifts g
         where g.to_id = m.user_id and g.day = u_today and g.opened_at is null
           and (c < at_gift or g.created_at > c);
        if n > 0 then
          user_id := m.user_id; topic := 'gifts'; tag := 'gift-' || u_today;
          data := jsonb_build_object('from', other, 'occasion', k, 'day', extract(day from u_today)::int);
          return next;
        end if;
      end if;
      perform public.push_mark(m.user_id, 'gifts', t_now);
    end if;

    -- Trips: times are on the local clock, so read them in this person's phone timezone (uz)
    c := greatest(coalesce((select pc.at from public.push_cursors pc where pc.user_id = m.user_id and pc.topic = 'trips'), t_now), t_now - interval '20 minutes');
    if m.trip_next or m.trip_arrive then
      for r in
        select e.id, e.kind, e.title, e.place, e.time, e.end_time, e.duration_min, e.tz_shift_min, t.name as trip,
               (e.day + e.time) at time zone uz as starts,
               case e.kind when 'flight' then 180 when 'train' then 60 when 'transport' then 60 else 30 end as lead
          from public.trip_entries e join public.trips t on t.id = e.trip_id
         where e.time is not null
           and e.day between (t_now at time zone uz)::date - 2 and (t_now at time zone uz)::date + 1
      loop
        if m.trip_next and r.starts - make_interval(mins => r.lead) > c
           and r.starts - make_interval(mins => r.lead) <= t_now then
          user_id := m.user_id; topic := 'trip_next'; tag := 'trip-' || r.id;
          data := jsonb_build_object('kind', r.kind, 'title', r.title, 'place', r.place, 'trip', r.trip,
            'time', left(r.time::text, 5), 'mins', r.lead);
          return next;
        end if;
        if m.trip_arrive and r.kind in ('flight', 'train', 'transport') and r.duration_min > 20
           and r.starts + make_interval(mins => r.duration_min - 20) > c
           and r.starts + make_interval(mins => r.duration_min - 20) <= t_now then
          user_id := m.user_id; topic := 'trip_arrive'; tag := 'trip-' || r.id;
          data := jsonb_build_object('kind', r.kind, 'title', r.title, 'place', r.place, 'trip', r.trip,
            'time', left(coalesce(r.end_time, r.time + make_interval(mins => r.duration_min + coalesce(r.tz_shift_min, 0)))::text, 5),
            'mins', 20);
          return next;
        end if;
      end loop;
    end if;
    perform public.push_mark(m.user_id, 'trips', t_now);
  end loop;
end $$;

-- Only the Worker (with the secret key) may run these
revoke execute on function public.push_due() from public, anon, authenticated;
revoke execute on function public.push_mark(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.push_due() to service_role;
grant execute on function public.push_mark(uuid, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------
-- Together bar (under the top bar, together.js): each person's local time,
-- and a countdown to the next visit that fills in from both ends.
-- members.timezone is each phone's own zone, saved when Duo opens.
-- together is one row: next_at is when you see each other, until_at when
-- the visit ends (optional), since is when next_at was last set (the bar
-- starts empty there).
-- ---------------------------------------------------------------------
alter table public.members add column if not exists timezone text
  check (timezone is null or now() at time zone timezone is not null);

create or replace function public.set_my_timezone(tz text)
returns void
language sql volatile security definer set search_path = ''
as $$
  update public.members set timezone = tz
  where user_id = auth.uid()
    and exists (select 1 from pg_catalog.pg_timezone_names where name = tz);
$$;

create table if not exists public.together (
  id         boolean primary key default true check (id),
  next_at    timestamptz,
  until_at   timestamptz check (until_at is null or until_at > next_at),
  since      timestamptz not null default now(),
  updated_by uuid references public.members(user_id) on delete set null
);
insert into public.together default values on conflict do nothing;
alter table public.together enable row level security;

drop policy if exists "members read together" on public.together;
create policy "members read together" on public.together for select to authenticated
  using (public.is_member());

-- last_at: when you last saw each other (optional). The bar fills from there,
-- or from `since` (when the date was set) if it's empty.
alter table public.together add column if not exists last_at timestamptz
  check (last_at is null or next_at is null or last_at < next_at);

-- Set (or clear, with nulls) the next visit. `since` restarts only when the date moves.
drop function if exists public.set_visit(timestamptz, timestamptz);
create or replace function public.set_visit(v_at timestamptz, v_until timestamptz, v_last timestamptz default null)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if not public.is_member() then raise exception 'Not a member'; end if;
  update public.together
     set since = case when next_at is distinct from v_at then now() else since end,
         next_at = v_at,
         until_at = case when v_at is null then null else v_until end,
         last_at = case when v_at is null then null else v_last end,
         updated_by = auth.uid()
   where id = true;  -- Supabase refuses an update without a where clause
end $$;

do $$
begin
  alter publication supabase_realtime add table public.together;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------
-- Idea box (ideas.js): suggestions for later, by topic. Both people can
-- add, edit, heart and delete anything. hearts = who'd like to do it.
-- ---------------------------------------------------------------------
create table if not exists public.ideas (
  id         bigint generated always as identity primary key,
  topic      text not null default 'other'
             check (topic in ('date', 'movie', 'trip', 'food', 'gift', 'app', 'other')),
  body       text not null check (char_length(btrim(body)) between 1 and 200),
  note       text check (char_length(note) <= 1000),
  url        text check (char_length(url) <= 500),
  hearts     uuid[] not null default '{}',
  done_at    timestamptz,
  created_by uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.ideas enable row level security;

drop policy if exists "members manage ideas" on public.ideas;
create policy "members manage ideas"
  on public.ideas for all to authenticated
  using (public.is_member())
  with check (public.is_member());

do $$
begin
  alter publication supabase_realtime add table public.ideas;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------
-- Drinks (drinks.js): drinks logged by hand (beer / wine / other, with a
-- name, a label photo and/or an Untappd or Vivino link), plus a beer counter
-- fed by Untappd. Untappd check-ins aren't stored one by one: the app reports
-- the profile's total check-ins and every increase since last time adds to
-- `beers`. The total only ever goes up here, so a stale copy (the Worker
-- caches per city) can't count the same check-ins twice.
-- ---------------------------------------------------------------------
create table if not exists public.drinks (
  id         bigint generated always as identity primary key,
  kind       text not null default 'beer' check (kind in ('beer', 'wine', 'other')),
  name       text check (char_length(name) <= 120),
  url        text check (char_length(url) <= 500),
  photo_path text check (char_length(photo_path) <= 200),
  created_by uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at timestamptz not null default now()
);
-- (a drink logged offline with only a photo arrives before its photo, so no
-- "name, link or photo" rule here: the app checks that)
alter table public.drinks drop constraint if exists drinks_check;
-- 0 to 5 stars in quarters; empty = not rated
alter table public.drinks add column if not exists rating numeric(3, 2)
  check (rating between 0 and 5 and rating * 4 = floor(rating * 4));

alter table public.drinks enable row level security;

drop policy if exists "members manage drinks" on public.drinks;
create policy "members manage drinks"
  on public.drinks for all to authenticated
  using (public.is_member())
  with check (public.is_member());

do $$
begin
  alter publication supabase_realtime add table public.drinks;
exception when duplicate_object then null;
end $$;

create table if not exists public.drink_untappd (
  user_id    uuid primary key references public.members(user_id) on delete cascade,
  last_total integer not null,                -- Untappd's total check-ins when last seen
  beers      integer not null default 0,      -- new check-ins counted since we started
  updated_at timestamptz not null default now()
);

alter table public.drink_untappd enable row level security;

drop policy if exists "members see untappd counts" on public.drink_untappd;
create policy "members see untappd counts"
  on public.drink_untappd for select to authenticated
  using (public.is_member());

-- The first call only remembers the total (counting starts from then).
create or replace function public.drinks_untappd_seen(p_user uuid, p_total integer)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  counted integer;
begin
  if not public.is_member() then raise exception 'Not a member'; end if;
  if p_total is null or p_total < 0 then raise exception 'Bad total'; end if;
  if not exists (select 1 from public.members where user_id = p_user) then raise exception 'Unknown member'; end if;
  insert into public.drink_untappd as d (user_id, last_total) values (p_user, p_total)
  on conflict (user_id) do update
    set beers = d.beers + greatest(excluded.last_total - d.last_total, 0),
        last_total = greatest(d.last_total, excluded.last_total),
        updated_at = now()
  returning d.beers into counted;
  return counted;
end $$;

revoke all on function public.drinks_untappd_seen(uuid, integer) from public, anon;
grant execute on function public.drinks_untappd_seen(uuid, integer) to authenticated;

-- ---------------------------------------------------------------------
-- Sticker (stickers.js): a map of the stickers you've put up together.
-- One row per sticker: where, when it went up, and whether it's still
-- there (status, and the day it last changed or was checked).
-- ---------------------------------------------------------------------
create table if not exists public.stickers (
  id         bigint generated always as identity primary key,
  lat        double precision not null check (lat between -90 and 90),
  lng        double precision not null check (lng between -180 and 180),
  placed_on  date not null default current_date,
  place      text check (char_length(place) <= 120),
  note       text check (char_length(note) <= 500),
  status     text not null default 'up' check (status in ('up', 'damaged', 'covered', 'gone')),
  status_on  date,
  created_by uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.stickers enable row level security;

drop policy if exists "members manage stickers" on public.stickers;
create policy "members manage stickers"
  on public.stickers for all to authenticated
  using (public.is_member())
  with check (public.is_member());

do $$
begin
  alter publication supabase_realtime add table public.stickers;
exception when duplicate_object then null;
end $$;

-- ---------------------------------------------------------------------
-- Tic Tac (tictac.js): countdowns. A start, an optional end, and how it
-- repeats (the next one is worked out in the app, in the time zone "tz"
-- of whoever made it). private = only its maker sees it. Trips with dates
-- get a countdown in the app without a row here.
-- ---------------------------------------------------------------------
create table if not exists public.countdowns (
  id           bigint generated always as identity primary key,
  title        text not null check (char_length(btrim(title)) between 1 and 80),
  emoji        text check (char_length(emoji) <= 16),
  starts_at    timestamptz not null,
  ends_at      timestamptz,
  tz           text not null default 'UTC' check (char_length(tz) <= 64),
  repeat       text not null default 'none'
               check (repeat in ('none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly')),
  repeat_every smallint not null default 1 check (repeat_every between 1 and 99),
  repeat_days  smallint[] check (repeat_days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]), -- 0 = Sunday
  repeat_until date,
  private      boolean not null default false,
  created_by   uuid default auth.uid() references public.members(user_id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint countdown_end check (ends_at is null or ends_at > starts_at)
);

alter table public.countdowns enable row level security;

drop policy if exists "members manage countdowns" on public.countdowns;
create policy "members manage countdowns"
  on public.countdowns for all to authenticated
  using (public.is_member() and (not private or created_by = auth.uid()))
  with check (public.is_member() and (not private or created_by = auth.uid()));

do $$
begin
  alter publication supabase_realtime add table public.countdowns;
exception when duplicate_object then null;
end $$;

-- Countdowns someone hid just for themselves: "c:<countdown id>" or "t:<trip id>"
create table if not exists public.countdown_hides (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references public.members(user_id) on delete cascade,
  ref        text not null check (char_length(ref) <= 40),
  created_at timestamptz not null default now(),
  unique (user_id, ref)
);

alter table public.countdown_hides enable row level security;

drop policy if exists "own countdown hides" on public.countdown_hides;
create policy "own countdown hides"
  on public.countdown_hides for all to authenticated
  using (public.is_member() and user_id = auth.uid())
  with check (public.is_member() and user_id = auth.uid());
