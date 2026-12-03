-- ============================================================================
-- Flattum Legesenter – admin system, core schema
--
-- Security model (enforced HERE, never in the browser):
--   * Every signed-in user is just "authenticated" to Postgres. Being staff is
--     decided per request by app.current_staff(): the Google-verified e-mail in
--     the JWT must match a row in public.staff.
--   * Row Level Security is on for every table. Default Supabase grants are
--     revoked and replaced with the minimum each role needs.
--   * Anything that changes staff, publishes content or writes machine
--     translations goes through SECURITY DEFINER functions that check the
--     caller's role first. Clients can't write those columns directly.
--   * Every change is written to an append-only audit log.
--   * This system stores public website content and opening hours only.
--     It must never hold patient information.
-- ============================================================================

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to anon, authenticated, supabase_auth_admin;

-- ----------------------------------------------------------------------------
-- 1. Languages (mirrors LANGS in the public site's script; see docs/ADMIN.md)
-- ----------------------------------------------------------------------------
create table public.languages (
  code        text primary key check (code ~ '^[a-z]{2,3}$'),
  name        text not null,
  native_name text not null,
  google_code text not null,                 -- code used by Google Translate
  dir         text not null default 'ltr' check (dir in ('ltr', 'rtl')),
  is_default  boolean not null default false,
  sort_order  int not null default 0,
  enabled     boolean not null default true
);
create unique index languages_one_default on public.languages ((true)) where is_default;

insert into public.languages (code, name, native_name, google_code, dir, is_default, sort_order) values
  ('nb', 'Bokmål',     'Bokmål',     'no', 'ltr', true,  1),
  ('en', 'English',    'English',    'en', 'ltr', false, 2),
  ('ar', 'Arabic',     'العربية',    'ar', 'rtl', false, 3),
  ('pl', 'Polish',     'Polski',     'pl', 'ltr', false, 4),
  ('uk', 'Ukrainian',  'Українська', 'uk', 'ltr', false, 5),
  ('so', 'Somali',     'Soomaali',   'so', 'ltr', false, 6),
  ('lt', 'Lithuanian', 'Lietuvių',   'lt', 'ltr', false, 7);

-- ----------------------------------------------------------------------------
-- 2. Staff and roles
-- ----------------------------------------------------------------------------
create type public.staff_role as enum ('editor', 'administrator', 'superuser');  -- ordered: editor < administrator < superuser

create table public.staff (
  id            uuid primary key default gen_random_uuid(),
  email         text not null unique
                check (email = lower(btrim(email)) and length(email) <= 254
                       and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  display_name  text check (length(display_name) <= 100),
  role          public.staff_role not null default 'editor',
  user_id       uuid unique references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  created_by    uuid references public.staff(id) on delete set null,
  updated_at    timestamptz not null default now(),
  last_login_at timestamptz
);

-- The signed-in staff member for this request, or NULL.
-- Requires: a Google sign-in, an e-mail on the staff list, and (once linked)
-- the same auth user as the first login.
create or replace function app.current_staff()
returns public.staff
language sql stable security definer set search_path = ''
as $$
  select s.*
  from public.staff s
  where auth.uid() is not null
    and coalesce(auth.jwt() -> 'app_metadata' ->> 'provider', '') = 'google'
    and s.email = lower(nullif(auth.jwt() ->> 'email', ''))
    and (s.user_id is null or s.user_id = auth.uid())
  limit 1
$$;

create or replace function app.staff_role() returns public.staff_role
language sql stable security definer set search_path = ''
as $$ select (app.current_staff()).role $$;

create or replace function app.current_staff_id() returns uuid
language sql stable security definer set search_path = ''
as $$ select (app.current_staff()).id $$;

-- Display name for "last changed by" columns (editors can't read the staff table).
create or replace function app.staff_name(p_id uuid) returns text
language sql stable security definer set search_path = ''
as $$ select coalesce(s.display_name, s.email) from public.staff s
       where s.id = p_id and app.current_staff_id() is not null $$;

create or replace function app.has_role(minimum public.staff_role) returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce(app.staff_role() >= minimum, false) $$;

-- ----------------------------------------------------------------------------
-- 3. Audit log (append-only)
-- ----------------------------------------------------------------------------
create table public.audit_log (
  id           bigint generated always as identity primary key,
  at           timestamptz not null default now(),
  actor_id     uuid,            -- staff.id at the time (kept even if the person is removed)
  actor_email  text,
  action       text not null,
  object_type  text,
  object_id    text,
  old_value    jsonb,
  new_value    jsonb
);
create index audit_log_at on public.audit_log (at desc);

create or replace function app.audit(
  p_action text, p_object_type text default null, p_object_id text default null,
  p_old jsonb default null, p_new jsonb default null, p_actor_email text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare me public.staff := app.current_staff();
begin
  insert into public.audit_log (actor_id, actor_email, action, object_type, object_id, old_value, new_value)
  values (me.id, coalesce(me.email, p_actor_email, lower(nullif(auth.jwt() ->> 'email', '')), 'system'),
          p_action, p_object_type, p_object_id, p_old, p_new);
end $$;

create or replace function app.audit_log_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log is append-only';
end $$;
create trigger audit_log_no_update before update or delete on public.audit_log
  for each row execute function app.audit_log_immutable();

-- Generic row-change auditing for content tables.
create or replace function app.audit_row() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  obj_id text;
begin
  obj_id := coalesce(
    (case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end) ->> 'id',
    (case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end) ->> 'announcement_id',
    (case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end) ->> 'entry_id');
  perform app.audit(
    tg_table_name || '.' || lower(tg_op), tg_table_name, obj_id,
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end);
  return null;
end $$;

-- ----------------------------------------------------------------------------
-- 4. Rich text validation (mirror of supabase/functions/_shared/richtext.js)
--    Content is stored as a small JSON document, never as HTML, so nothing an
--    editor types can become script on the public site.
-- ----------------------------------------------------------------------------
create or replace function app.is_valid_inline(items jsonb) returns boolean
language plpgsql immutable set search_path = ''
as $$
declare it jsonb; k text; m jsonb;
begin
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) > 500 then return false; end if;
  for it in select * from jsonb_array_elements(items) loop
    if jsonb_typeof(it) <> 'object' or jsonb_typeof(it -> 'text') <> 'string'
       or length(it ->> 'text') > 5000 then return false; end if;
    for k in select jsonb_object_keys(it) loop
      if k not in ('text', 'marks', 'href') then return false; end if;
    end loop;
    if it ? 'marks' then
      if jsonb_typeof(it -> 'marks') <> 'array' then return false; end if;
      for m in select * from jsonb_array_elements(it -> 'marks') loop
        if m not in ('"bold"'::jsonb, '"italic"'::jsonb) then return false; end if;
      end loop;
    end if;
    if it ? 'href' then
      if jsonb_typeof(it -> 'href') <> 'string' or length(it ->> 'href') > 2000
         or (it ->> 'href') !~ '^(https?://[^[:space:]"<>]+|mailto:[^[:space:]"<>]+|tel:\+?[0-9 ]+)$' then
        return false;
      end if;
    end if;
  end loop;
  return true;
end $$;

create or replace function app.is_valid_doc(doc jsonb) returns boolean
language plpgsql immutable set search_path = ''
as $$
declare b jsonb; k text; item jsonb;
begin
  if doc is null or jsonb_typeof(doc) <> 'object' or doc ->> 'type' is distinct from 'doc'
     or jsonb_typeof(doc -> 'content') <> 'array' or jsonb_array_length(doc -> 'content') > 200
     or octet_length(doc::text) > 200000 then
    return false;
  end if;
  for k in select jsonb_object_keys(doc) loop
    if k not in ('type', 'content') then return false; end if;
  end loop;
  for b in select * from jsonb_array_elements(doc -> 'content') loop
    if jsonb_typeof(b) <> 'object' then return false; end if;
    case b ->> 'type'
      when 'paragraph', 'heading' then
        for k in select jsonb_object_keys(b) loop
          if k not in ('type', 'content') then return false; end if;
        end loop;
        if not app.is_valid_inline(b -> 'content') then return false; end if;
      when 'bullet_list', 'ordered_list' then
        for k in select jsonb_object_keys(b) loop
          if k not in ('type', 'items') then return false; end if;
        end loop;
        if jsonb_typeof(b -> 'items') <> 'array' or jsonb_array_length(b -> 'items') > 100 then return false; end if;
        for item in select * from jsonb_array_elements(b -> 'items') loop
          if not app.is_valid_inline(item) then return false; end if;
        end loop;
      when 'image' then
        for k in select jsonb_object_keys(b) loop
          if k not in ('type', 'src', 'alt') then return false; end if;
        end loop;
        if jsonb_typeof(b -> 'src') <> 'string'
           or (b ->> 'src') !~ '^announcement-images/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*\.(jpg|jpeg|png|webp)$'
           or (b ? 'alt' and (jsonb_typeof(b -> 'alt') <> 'string' or length(b ->> 'alt') > 300)) then
          return false;
        end if;
      else
        return false;
    end case;
  end loop;
  return true;
end $$;

create or replace function app.content_hash(variadic parts text[]) returns text
language sql immutable set search_path = ''
as $$ select encode(sha256(convert_to(array_to_string(parts, chr(31), ''), 'UTF8')), 'hex') $$;

-- ----------------------------------------------------------------------------
-- 5. Announcements
--    * announcements          – metadata + the published snapshot shown publicly
--    * announcement_content   – working copy, one row per language
--    Editing never changes the public site until "publish" succeeds, and
--    publish refuses unless every language is translated and up to date.
-- ----------------------------------------------------------------------------
create table public.announcements (
  id                uuid primary key default gen_random_uuid(),
  source_lang       text not null references public.languages(code),
  important         boolean not null default false,
  show_from         timestamptz,
  show_until        timestamptz,
  sort_order        int not null default 0,
  source_hash       text,                     -- hash of the current source text
  published_content jsonb,                    -- { "<lang>": { "title": …, "body": doc } }
  published_hash    text,
  published_at      timestamptz,
  published_by      uuid references public.staff(id) on delete set null,
  created_at        timestamptz not null default now(),
  created_by        uuid references public.staff(id) on delete set null,
  updated_at        timestamptz not null default now(),
  updated_by        uuid references public.staff(id) on delete set null,
  check (show_from is null or show_until is null or show_until > show_from)
);

create type public.translation_status as enum ('source', 'machine', 'manual', 'failed', 'pending');

create table public.announcement_content (
  announcement_id uuid not null references public.announcements(id) on delete cascade,
  lang            text not null references public.languages(code),
  title           text not null default '' check (length(title) <= 200),
  body            jsonb not null default '{"type":"doc","content":[]}'::jsonb check (app.is_valid_doc(body)),
  status          public.translation_status not null default 'pending',
  source_hash     text,      -- source text this row was translated/reviewed against
  error           text check (length(error) <= 500),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.staff(id) on delete set null,
  primary key (announcement_id, lang)
);

-- Keeps status/source_hash honest no matter who writes:
--   * the source-language row is always 'source' and defines announcements.source_hash
--   * a direct edit by a person is 'manual' (reviewed against the current source)
--   * only the SECURITY DEFINER machine-translation function may write 'machine'/'failed'
-- SECURITY INVOKER on purpose: current_user is then the role that issued the
-- write. 'authenticated' = a person via the API; the function owner = one of
-- the checked SECURITY DEFINER functions below (machine translations).
create or replace function app.announcement_content_guard() returns trigger
language plpgsql security invoker set search_path = ''
as $$
declare a public.announcements;
begin
  select * into a from public.announcements where id = new.announcement_id;
  if a.id is null then raise exception 'announcement not found'; end if;
  new.updated_at := now();
  new.updated_by := coalesce(app.current_staff_id(), new.updated_by);
  if new.lang = a.source_lang then
    if length(btrim(new.title)) = 0 then raise exception 'title is required'; end if;
    new.status := 'source';
    new.error := null;
    new.source_hash := app.content_hash(new.title, new.body::text);
  elsif current_user in ('authenticated', 'anon') then
    new.status := 'manual';
    new.error := null;
    new.source_hash := a.source_hash;
  end if;
  return new;
end $$;
create trigger announcement_content_guard before insert or update on public.announcement_content
  for each row execute function app.announcement_content_guard();

create or replace function app.announcement_sync_source_hash() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'source' then
    update public.announcements
       set source_hash = new.source_hash, updated_at = now(), updated_by = coalesce(app.current_staff_id(), updated_by)
     where id = new.announcement_id and source_hash is distinct from new.source_hash;
  end if;
  return null;
end $$;
create trigger announcement_content_sync after insert or update on public.announcement_content
  for each row execute function app.announcement_sync_source_hash();

create or replace function app.announcement_meta_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(app.current_staff_id(), new.created_by);
    new.created_at := now();
  end if;
  new.updated_at := now();
  new.updated_by := coalesce(app.current_staff_id(), new.updated_by);
  return new;
end $$;
create trigger announcements_meta before insert or update on public.announcements
  for each row execute function app.announcement_meta_guard();

-- Admin list with per-language translation state.
create or replace view public.announcement_overview with (security_invoker = true) as
select a.id, a.source_lang, a.important, a.show_from, a.show_until, a.sort_order,
       a.created_at, a.updated_at, a.published_at,
       (a.published_content is not null) as is_published,
       (a.published_content is not null and (
          a.published_hash is distinct from a.source_hash
          or exists (select 1 from public.announcement_content c2
                     where c2.announcement_id = a.id and c2.updated_at > a.published_at))) as has_unpublished_changes,
       (select c.title from public.announcement_content c where c.announcement_id = a.id and c.lang = a.source_lang) as title,
       (select jsonb_object_agg(l.code, jsonb_build_object(
                 'status', coalesce(c.status::text, 'missing'),
                 'stale', c.status in ('machine', 'manual') and c.source_hash is distinct from a.source_hash,
                 'error', c.error))
          from public.languages l
          left join public.announcement_content c on c.announcement_id = a.id and c.lang = l.code
          where l.enabled) as translations,
       app.staff_name(a.updated_by) as updated_by_name
from public.announcements a;

-- Create (security invoker: RLS decides whether the caller may insert).
create or replace function public.announcement_create(
  p_source_lang text, p_title text, p_body jsonb,
  p_important boolean default false, p_show_from timestamptz default null, p_show_until timestamptz default null)
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare new_id uuid;
begin
  insert into public.announcements (source_lang, important, show_from, show_until)
  values (p_source_lang, coalesce(p_important, false), p_show_from, p_show_until)
  returning id into new_id;
  insert into public.announcement_content (announcement_id, lang, title, body)
  values (new_id, p_source_lang, btrim(p_title), p_body);
  return new_id;
end $$;

-- Save the source text and settings of an existing announcement.
create or replace function public.announcement_save_source(
  p_id uuid, p_title text, p_body jsonb,
  p_important boolean, p_show_from timestamptz, p_show_until timestamptz, p_sort_order int default 0)
returns void
language plpgsql security invoker set search_path = ''
as $$
declare src text;
begin
  update public.announcements
     set important = coalesce(p_important, false), show_from = p_show_from, show_until = p_show_until,
         sort_order = coalesce(p_sort_order, 0)
   where id = p_id
  returning source_lang into src;
  if src is null then raise exception 'announcement not found or not allowed'; end if;
  insert into public.announcement_content (announcement_id, lang, title, body)
  values (p_id, src, btrim(p_title), p_body)
  on conflict (announcement_id, lang) do update set title = excluded.title, body = excluded.body;
end $$;

-- A person correcting one translation (stored as 'manual').
create or replace function public.announcement_save_translation(p_id uuid, p_lang text, p_title text, p_body jsonb)
returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  if exists (select 1 from public.announcements where id = p_id and source_lang = p_lang) then
    raise exception 'use announcement_save_source for the source language';
  end if;
  insert into public.announcement_content (announcement_id, lang, title, body)
  values (p_id, p_lang, btrim(p_title), p_body)
  on conflict (announcement_id, lang) do update set title = excluded.title, body = excluded.body;
end $$;

-- Machine translations, written by the translate edge function on behalf of
-- the signed-in editor. Refuses stale results and never replaces a manual
-- translation unless that language is explicitly listed in p_overwrite_manual.
create or replace function public.announcement_store_machine_translations(
  p_id uuid, p_source_hash text, p_rows jsonb, p_overwrite_manual text[] default '{}')
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a public.announcements;
  r jsonb;
  existing public.announcement_content;
  stored text[] := '{}';
  skipped text[] := '{}';
begin
  if not app.has_role('editor') then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into a from public.announcements where id = p_id for update;
  if a.id is null then raise exception 'announcement not found'; end if;
  if a.source_hash is distinct from p_source_hash then
    raise exception 'source changed while translating; translate again' using errcode = '40001';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if (r ->> 'lang') = a.source_lang
       or not exists (select 1 from public.languages where code = r ->> 'lang' and enabled) then
      raise exception 'invalid language %', r ->> 'lang';
    end if;
    select * into existing from public.announcement_content where announcement_id = p_id and lang = r ->> 'lang';
    if existing.status = 'manual' and not ((r ->> 'lang') = any (coalesce(p_overwrite_manual, '{}'))) then
      skipped := skipped || (r ->> 'lang');
      continue;
    end if;
    if (r ->> 'status') = 'failed' then
      insert into public.announcement_content (announcement_id, lang, status, error, source_hash)
      values (p_id, r ->> 'lang', 'failed', left(r ->> 'error', 500), null)
      on conflict (announcement_id, lang) do update
        set status = 'failed', error = excluded.error, source_hash = null;
    else
      insert into public.announcement_content (announcement_id, lang, title, body, status, source_hash, error)
      values (p_id, r ->> 'lang', btrim(r ->> 'title'), r -> 'body', 'machine', p_source_hash, null)
      on conflict (announcement_id, lang) do update
        set title = excluded.title, body = excluded.body, status = 'machine',
            source_hash = excluded.source_hash, error = null;
    end if;
    stored := stored || (r ->> 'lang');
  end loop;
  perform app.audit('announcement.translate', 'announcements', p_id::text, null,
                    jsonb_build_object('stored', stored, 'skipped_manual', skipped));
  return jsonb_build_object('stored', stored, 'skipped_manual', skipped);
end $$;

-- Publish: only when every enabled language has a complete, current translation.
create or replace function public.announcement_publish(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a public.announcements;
  missing text[];
  snapshot jsonb;
begin
  if not app.has_role('editor') then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into a from public.announcements where id = p_id for update;
  if a.id is null then raise exception 'announcement not found'; end if;

  select coalesce(array_agg(l.code order by l.sort_order), '{}') into missing
  from public.languages l
  left join public.announcement_content c on c.announcement_id = a.id and c.lang = l.code
  where l.enabled and (
    c.lang is null
    or c.status not in ('source', 'machine', 'manual')
    or c.source_hash is distinct from a.source_hash
    or length(btrim(c.title)) = 0);

  if array_length(missing, 1) > 0 then
    raise exception 'translations missing or out of date: %', array_to_string(missing, ', ')
      using errcode = 'P0001', hint = 'Translate all languages before publishing.';
  end if;

  select jsonb_object_agg(c.lang, jsonb_build_object('title', c.title, 'body', c.body)) into snapshot
  from public.announcement_content c
  join public.languages l on l.code = c.lang and l.enabled
  where c.announcement_id = a.id;

  update public.announcements
     set published_content = snapshot, published_hash = a.source_hash,
         published_at = now(), published_by = app.current_staff_id()
   where id = a.id;
  perform app.audit('announcement.publish', 'announcements', a.id::text,
                    a.published_content, snapshot);
  return jsonb_build_object('published', true);
end $$;

create or replace function public.announcement_unpublish(p_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare a public.announcements;
begin
  if not app.has_role('editor') then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into a from public.announcements where id = p_id for update;
  if a.id is null then raise exception 'announcement not found'; end if;
  update public.announcements set published_content = null, published_hash = null, published_at = null, published_by = null
   where id = p_id;
  perform app.audit('announcement.unpublish', 'announcements', p_id::text, a.published_content, null);
end $$;

-- ----------------------------------------------------------------------------
-- 6. Calendar (overrides the normal opening hours on the public site)
-- ----------------------------------------------------------------------------
create table public.calendar_entries (
  id          uuid primary key default gen_random_uuid(),
  start_date  date not null,
  end_date    date not null,
  status      text not null check (status in ('open', 'closed', 'modified')),
  open_time   time,
  close_time  time,
  source_lang text not null references public.languages(code),
  source_hash text,
  created_at  timestamptz not null default now(),
  created_by  uuid references public.staff(id) on delete set null,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.staff(id) on delete set null,
  check (end_date >= start_date and end_date - start_date <= 366),
  check (status <> 'modified' or (open_time is not null and close_time is not null and close_time > open_time)),
  check (status = 'modified' or (open_time is null and close_time is null)),
  -- one entry per day: two entries may not cover the same date
  exclude using gist (daterange(start_date, end_date, '[]') with &&)
);

create table public.calendar_entry_content (
  entry_id    uuid not null references public.calendar_entries(id) on delete cascade,
  lang        text not null references public.languages(code),
  title       text not null default '' check (length(title) <= 120),
  description text not null default '' check (length(description) <= 1000),
  extra_info  text not null default '' check (length(extra_info) <= 1000),
  status      public.translation_status not null default 'pending',
  source_hash text,
  error       text check (length(error) <= 500),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.staff(id) on delete set null,
  primary key (entry_id, lang)
);

create or replace function app.calendar_content_guard() returns trigger
language plpgsql security invoker set search_path = ''   -- see announcement_content_guard
as $$
declare e public.calendar_entries;
begin
  select * into e from public.calendar_entries where id = new.entry_id;
  if e.id is null then raise exception 'calendar entry not found'; end if;
  new.updated_at := now();
  new.updated_by := coalesce(app.current_staff_id(), new.updated_by);
  if new.lang = e.source_lang then
    if length(btrim(new.title)) = 0 then raise exception 'title is required'; end if;
    new.status := 'source';
    new.error := null;
    new.source_hash := app.content_hash(new.title, new.description, new.extra_info);
  elsif current_user in ('authenticated', 'anon') then
    new.status := 'manual';
    new.error := null;
    new.source_hash := e.source_hash;
  end if;
  return new;
end $$;
create trigger calendar_content_guard before insert or update on public.calendar_entry_content
  for each row execute function app.calendar_content_guard();

create or replace function app.calendar_sync_source_hash() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'source' then
    update public.calendar_entries set source_hash = new.source_hash
     where id = new.entry_id and source_hash is distinct from new.source_hash;
  end if;
  return null;
end $$;
create trigger calendar_content_sync after insert or update on public.calendar_entry_content
  for each row execute function app.calendar_sync_source_hash();

create trigger calendar_entries_meta before insert or update on public.calendar_entries
  for each row execute function app.announcement_meta_guard();

create or replace view public.calendar_overview with (security_invoker = true) as
select e.id, e.start_date, e.end_date, e.status, e.open_time, e.close_time, e.source_lang, e.updated_at,
       src.title, src.description, src.extra_info,
       (select jsonb_object_agg(l.code, jsonb_build_object(
                 'status', coalesce(c.status::text, 'missing'),
                 'stale', c.status in ('machine', 'manual') and c.source_hash is distinct from e.source_hash,
                 'error', c.error))
          from public.languages l
          left join public.calendar_entry_content c on c.entry_id = e.id and c.lang = l.code
          where l.enabled) as translations
from public.calendar_entries e
left join public.calendar_entry_content src on src.entry_id = e.id and src.lang = e.source_lang;

-- Create or update an entry and its source text in one step (RLS applies).
create or replace function public.calendar_save(
  p_id uuid, p_start date, p_end date, p_status text, p_open time, p_close time,
  p_source_lang text, p_title text, p_description text default '', p_extra_info text default '')
returns uuid
language plpgsql security invoker set search_path = ''
as $$
declare entry uuid := p_id; src text;
begin
  if entry is null then
    insert into public.calendar_entries (start_date, end_date, status, open_time, close_time, source_lang)
    values (p_start, coalesce(p_end, p_start), p_status,
            case when p_status = 'modified' then p_open end, case when p_status = 'modified' then p_close end, p_source_lang)
    returning id, source_lang into entry, src;
  else
    update public.calendar_entries
       set start_date = p_start, end_date = coalesce(p_end, p_start), status = p_status,
           open_time = case when p_status = 'modified' then p_open end,
           close_time = case when p_status = 'modified' then p_close end
     where id = entry
    returning source_lang into src;
    if src is null then raise exception 'calendar entry not found or not allowed'; end if;
  end if;
  insert into public.calendar_entry_content (entry_id, lang, title, description, extra_info)
  values (entry, src, btrim(p_title), coalesce(p_description, ''), coalesce(p_extra_info, ''))
  on conflict (entry_id, lang) do update
    set title = excluded.title, description = excluded.description, extra_info = excluded.extra_info;
  return entry;
end $$;

create or replace function public.calendar_save_translation(
  p_id uuid, p_lang text, p_title text, p_description text, p_extra_info text)
returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  if exists (select 1 from public.calendar_entries where id = p_id and source_lang = p_lang) then
    raise exception 'use calendar_save for the source language';
  end if;
  insert into public.calendar_entry_content (entry_id, lang, title, description, extra_info)
  values (p_id, p_lang, btrim(p_title), coalesce(p_description, ''), coalesce(p_extra_info, ''))
  on conflict (entry_id, lang) do update
    set title = excluded.title, description = excluded.description, extra_info = excluded.extra_info;
end $$;

create or replace function public.calendar_store_machine_translations(
  p_id uuid, p_source_hash text, p_rows jsonb, p_overwrite_manual text[] default '{}')
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  e public.calendar_entries;
  r jsonb;
  existing public.calendar_entry_content;
  stored text[] := '{}';
  skipped text[] := '{}';
begin
  if not app.has_role('editor') then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into e from public.calendar_entries where id = p_id for update;
  if e.id is null then raise exception 'calendar entry not found'; end if;
  if e.source_hash is distinct from p_source_hash then
    raise exception 'source changed while translating; translate again' using errcode = '40001';
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if (r ->> 'lang') = e.source_lang
       or not exists (select 1 from public.languages where code = r ->> 'lang' and enabled) then
      raise exception 'invalid language %', r ->> 'lang';
    end if;
    select * into existing from public.calendar_entry_content where entry_id = p_id and lang = r ->> 'lang';
    if existing.status = 'manual' and not ((r ->> 'lang') = any (coalesce(p_overwrite_manual, '{}'))) then
      skipped := skipped || (r ->> 'lang');
      continue;
    end if;
    if (r ->> 'status') = 'failed' then
      insert into public.calendar_entry_content (entry_id, lang, status, error)
      values (p_id, r ->> 'lang', 'failed', left(r ->> 'error', 500))
      on conflict (entry_id, lang) do update set status = 'failed', error = excluded.error, source_hash = null;
    else
      insert into public.calendar_entry_content (entry_id, lang, title, description, extra_info, status, source_hash)
      values (p_id, r ->> 'lang', btrim(r ->> 'title'), coalesce(r ->> 'description', ''), coalesce(r ->> 'extra_info', ''),
              'machine', p_source_hash)
      on conflict (entry_id, lang) do update
        set title = excluded.title, description = excluded.description, extra_info = excluded.extra_info,
            status = 'machine', source_hash = excluded.source_hash, error = null;
    end if;
    stored := stored || (r ->> 'lang');
  end loop;
  perform app.audit('calendar.translate', 'calendar_entries', p_id::text, null,
                    jsonb_build_object('stored', stored, 'skipped_manual', skipped));
  return jsonb_build_object('stored', stored, 'skipped_manual', skipped);
end $$;

-- ----------------------------------------------------------------------------
-- 7. Staff management (only through these functions)
-- ----------------------------------------------------------------------------
create or replace function public.me()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select case when s.id is null then null else jsonb_build_object(
    'id', s.id, 'email', s.email, 'display_name', s.display_name, 'role', s.role,
    'last_login_at', s.last_login_at,
    'can', jsonb_build_object(
      'edit_content', true,
      'delete_announcements', s.role >= 'administrator',
      'manage_staff', s.role >= 'administrator',
      'manage_admins', s.role = 'superuser',
      'view_audit_log', s.role >= 'administrator')) end
  from (select (app.current_staff()).*) s
$$;

-- Called by the admin panel right after Google sign-in.
create or replace function public.staff_session_start()
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare me public.staff := app.current_staff();
begin
  if me.id is null then
    perform app.audit('login.denied', 'auth', auth.uid()::text, null,
                      jsonb_build_object('reason', 'not on staff list or not a Google sign-in'));
    return null;
  end if;
  update public.staff set user_id = coalesce(user_id, auth.uid()), last_login_at = now()
   where id = me.id;
  perform app.audit('login.success', 'staff', me.id::text);
  return public.me();
end $$;

create or replace function public.staff_add(p_email text, p_role public.staff_role, p_display_name text default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  me public.staff := app.current_staff();
  new_id uuid;
  clean text := lower(btrim(p_email));
begin
  if me.id is null or me.role < 'administrator' then raise exception 'not allowed' using errcode = '42501'; end if;
  if me.role = 'administrator' and p_role <> 'editor' then
    raise exception 'administrators can only add editors' using errcode = '42501';
  end if;
  if exists (select 1 from public.staff where email = clean) then raise exception 'this e-mail already has access'; end if;
  insert into public.staff (email, role, display_name, created_by)
  values (clean, p_role, nullif(btrim(p_display_name), ''), me.id)
  returning id into new_id;
  perform app.audit('staff.add', 'staff', new_id::text, null,
                    jsonb_build_object('email', clean, 'role', p_role, 'display_name', p_display_name));
  return new_id;
end $$;

create or replace function public.staff_update(p_id uuid, p_role public.staff_role, p_display_name text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me public.staff := app.current_staff();
  target public.staff;
begin
  if me.id is null or me.role < 'administrator' then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into target from public.staff where id = p_id for update;
  if target.id is null then raise exception 'staff member not found'; end if;
  if target.id = me.id and p_role <> me.role then
    raise exception 'you cannot change your own role' using errcode = '42501';
  end if;
  if me.role = 'administrator' and (target.role <> 'editor' or p_role <> 'editor') and target.id <> me.id then
    raise exception 'administrators can only manage editors' using errcode = '42501';
  end if;
  if (p_role = 'superuser' or target.role = 'superuser') and me.role <> 'superuser' then
    raise exception 'only superusers can grant or change superuser access' using errcode = '42501';
  end if;
  if target.role = 'superuser' and p_role <> 'superuser'
     and (select count(*) from public.staff where role = 'superuser') <= 1 then
    raise exception 'there must always be at least one superuser';
  end if;
  update public.staff
     set role = p_role, display_name = nullif(btrim(p_display_name), ''), updated_at = now()
   where id = p_id;
  perform app.audit('staff.update', 'staff', p_id::text,
                    jsonb_build_object('role', target.role, 'display_name', target.display_name),
                    jsonb_build_object('role', p_role, 'display_name', p_display_name));
end $$;

create or replace function public.staff_remove(p_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  me public.staff := app.current_staff();
  target public.staff;
begin
  if me.id is null or me.role < 'administrator' then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into target from public.staff where id = p_id for update;
  if target.id is null then raise exception 'staff member not found'; end if;
  if target.id = me.id then raise exception 'you cannot remove yourself' using errcode = '42501'; end if;
  if target.role = 'superuser' then
    raise exception 'a superuser must be changed to another role before access can be removed' using errcode = '42501';
  end if;
  if me.role = 'administrator' and target.role <> 'editor' then
    raise exception 'administrators can only manage editors' using errcode = '42501';
  end if;
  delete from public.staff where id = p_id;
  -- End every session at once: removing the auth user revokes its refresh tokens.
  if target.user_id is not null then
    delete from auth.users where id = target.user_id;
  end if;
  perform app.audit('staff.remove', 'staff', p_id::text,
                    jsonb_build_object('email', target.email, 'role', target.role), null);
end $$;

-- ----------------------------------------------------------------------------
-- 8. Rate limiting (used by the translate function)
-- ----------------------------------------------------------------------------
create table app.rate_limits (
  staff_id     uuid not null,
  bucket       text not null,
  window_start timestamptz not null,
  hits         int not null default 0,
  primary key (staff_id, bucket, window_start)
);

create or replace function public.consume_rate_limit(p_bucket text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  me uuid := app.current_staff_id();
  limit_per_hour int := case p_bucket when 'translate' then 60 else 0 end;
  w timestamptz := date_trunc('hour', now());
  used int;
begin
  if me is null or limit_per_hour = 0 then return false; end if;
  insert into app.rate_limits (staff_id, bucket, window_start, hits) values (me, p_bucket, w, 1)
  on conflict (staff_id, bucket, window_start) do update set hits = app.rate_limits.hits + 1
  returning hits into used;
  delete from app.rate_limits where window_start < now() - interval '2 days';
  if used > limit_per_hour then
    perform app.audit('rate_limit.exceeded', 'rate_limit', p_bucket);
    return false;
  end if;
  return true;
end $$;

-- ----------------------------------------------------------------------------
-- 9. Sign-in gate: Supabase "Before User Created" auth hook.
--    Unknown Google accounts never get a user record at all.
-- ----------------------------------------------------------------------------
create or replace function public.hook_before_user_created(event jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_email    text := lower(nullif(event -> 'user' ->> 'email', ''));
  v_provider text := coalesce(event -> 'user' -> 'app_metadata' ->> 'provider', '');
begin
  if v_provider = 'google' and v_email is not null
     and exists (select 1 from public.staff s where s.email = v_email) then
    return '{}'::jsonb;
  end if;
  insert into public.audit_log (actor_email, action, object_type, new_value)
  values (v_email, 'login.denied', 'auth', jsonb_build_object('reason', 'not on staff list', 'provider', v_provider));
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403,
    'message', 'Denne kontoen har ikke tilgang til Flattum Legesenter sitt adminpanel.'));
end $$;

-- ----------------------------------------------------------------------------
-- 10. Public website feed – the only thing anonymous visitors can call.
-- ----------------------------------------------------------------------------
create or replace function public.site_content()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with today as (select (now() at time zone 'Europe/Oslo')::date as d)
  select jsonb_build_object(
    'generated_at', now(),
    'announcements', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', a.id, 'important', a.important, 'published_at', a.published_at,
               'show_from', a.show_from, 'show_until', a.show_until, 'content', a.published_content)
             order by a.important desc, a.sort_order, a.published_at desc)
      from public.announcements a
      where a.published_content is not null
        and (a.show_until is null or a.show_until > now())), '[]'::jsonb),
    'calendar', coalesce((
      select jsonb_agg(jsonb_build_object(
               'start_date', e.start_date, 'end_date', e.end_date, 'status', e.status,
               'open_time', to_char(e.open_time, 'HH24:MI'), 'close_time', to_char(e.close_time, 'HH24:MI'),
               'source_lang', e.source_lang,
               'content', (
                 select jsonb_object_agg(l.code, case
                   when c.status in ('source', 'machine', 'manual') and c.source_hash = e.source_hash
                     then jsonb_build_object('title', c.title, 'description', c.description, 'extra_info', c.extra_info)
                   else jsonb_build_object('title', src.title, 'description', src.description,
                                           'extra_info', src.extra_info, 'fallback', true) end)
                 from public.languages l
                 left join public.calendar_entry_content c on c.entry_id = e.id and c.lang = l.code
                 where l.enabled))
             order by e.start_date)
      from public.calendar_entries e
      join public.calendar_entry_content src on src.entry_id = e.id and src.lang = e.source_lang
      cross join today
      where e.end_date >= today.d - 1 and e.start_date <= today.d + 400), '[]'::jsonb))
$$;

-- ----------------------------------------------------------------------------
-- 11. Row Level Security and grants
-- ----------------------------------------------------------------------------
alter table public.languages              enable row level security;
alter table public.staff                  enable row level security;
alter table public.audit_log              enable row level security;
alter table public.announcements          enable row level security;
alter table public.announcement_content   enable row level security;
alter table public.calendar_entries       enable row level security;
alter table public.calendar_entry_content enable row level security;
alter table app.rate_limits               enable row level security;

-- Start from nothing (Supabase grants everything by default).
revoke all on public.languages, public.staff, public.audit_log, public.announcements,
              public.announcement_content, public.calendar_entries, public.calendar_entry_content,
              public.announcement_overview, public.calendar_overview
  from anon, authenticated;
revoke all on app.rate_limits from anon, authenticated;
revoke all on all functions in schema app from public, anon, authenticated;
revoke all on function public.announcement_create, public.announcement_save_source, public.announcement_save_translation,
                       public.announcement_store_machine_translations, public.announcement_publish, public.announcement_unpublish,
                       public.calendar_save, public.calendar_save_translation, public.calendar_store_machine_translations,
                       public.me, public.staff_session_start, public.staff_add, public.staff_update, public.staff_remove,
                       public.consume_rate_limit, public.hook_before_user_created, public.site_content
  from public, anon, authenticated;

-- Helpers used inside policies.
grant execute on function app.current_staff, app.staff_role, app.current_staff_id, app.staff_name, app.has_role,
                          app.is_valid_doc, app.is_valid_inline, app.content_hash
  to authenticated;
grant execute on function app.is_valid_doc, app.is_valid_inline to anon;

-- Languages: public reference data.
grant select on public.languages to anon, authenticated;
create policy languages_read on public.languages for select to anon, authenticated using (true);

-- Staff: administrators see the list, everyone sees themselves. No direct writes.
grant select on public.staff to authenticated;
create policy staff_read on public.staff for select to authenticated
  using (app.has_role('administrator') or id = app.current_staff_id());

-- Audit log: administrators read; nobody writes directly.
grant select on public.audit_log to authenticated;
create policy audit_read on public.audit_log for select to authenticated using (app.has_role('administrator'));

-- Announcements: editors work on them; publishing columns are not writable.
grant select on public.announcements to authenticated;
grant insert (source_lang, important, show_from, show_until, sort_order) on public.announcements to authenticated;
grant update (important, show_from, show_until, sort_order) on public.announcements to authenticated;
grant delete on public.announcements to authenticated;
create policy ann_read   on public.announcements for select to authenticated using (app.has_role('editor'));
create policy ann_insert on public.announcements for insert to authenticated with check (app.has_role('editor'));
create policy ann_update on public.announcements for update to authenticated using (app.has_role('editor')) with check (app.has_role('editor'));
create policy ann_delete on public.announcements for delete to authenticated using (app.has_role('administrator'));

grant select on public.announcement_content to authenticated;
grant insert (announcement_id, lang, title, body) on public.announcement_content to authenticated;
grant update (title, body) on public.announcement_content to authenticated;
create policy annc_read   on public.announcement_content for select to authenticated using (app.has_role('editor'));
create policy annc_insert on public.announcement_content for insert to authenticated with check (app.has_role('editor'));
create policy annc_update on public.announcement_content for update to authenticated using (app.has_role('editor')) with check (app.has_role('editor'));

grant select on public.announcement_overview to authenticated;

-- Calendar: editors add, change and remove entries.
grant select, delete on public.calendar_entries to authenticated;
grant insert (start_date, end_date, status, open_time, close_time, source_lang) on public.calendar_entries to authenticated;
grant update (start_date, end_date, status, open_time, close_time) on public.calendar_entries to authenticated;
create policy cal_read   on public.calendar_entries for select to authenticated using (app.has_role('editor'));
create policy cal_insert on public.calendar_entries for insert to authenticated with check (app.has_role('editor'));
create policy cal_update on public.calendar_entries for update to authenticated using (app.has_role('editor')) with check (app.has_role('editor'));
create policy cal_delete on public.calendar_entries for delete to authenticated using (app.has_role('editor'));

grant select on public.calendar_entry_content to authenticated;
grant insert (entry_id, lang, title, description, extra_info) on public.calendar_entry_content to authenticated;
grant update (title, description, extra_info) on public.calendar_entry_content to authenticated;
create policy calc_read   on public.calendar_entry_content for select to authenticated using (app.has_role('editor'));
create policy calc_insert on public.calendar_entry_content for insert to authenticated with check (app.has_role('editor'));
create policy calc_update on public.calendar_entry_content for update to authenticated using (app.has_role('editor')) with check (app.has_role('editor'));

grant select on public.calendar_overview to authenticated;

-- Functions callable from the admin panel (each checks the role itself or relies on RLS).
grant execute on function public.announcement_create, public.announcement_save_source, public.announcement_save_translation,
                          public.announcement_store_machine_translations, public.announcement_publish, public.announcement_unpublish,
                          public.calendar_save, public.calendar_save_translation, public.calendar_store_machine_translations,
                          public.me, public.staff_session_start, public.staff_add, public.staff_update, public.staff_remove,
                          public.consume_rate_limit
  to authenticated;

-- Public website.
grant execute on function public.site_content to anon, authenticated;

-- Auth hook: only Supabase Auth may call it.
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_before_user_created to supabase_auth_admin;
grant select on public.staff to supabase_auth_admin;
grant insert on public.audit_log to supabase_auth_admin;
create policy staff_read_auth_hook on public.staff for select to supabase_auth_admin using (true);
create policy audit_insert_auth_hook on public.audit_log for insert to supabase_auth_admin with check (true);

-- ----------------------------------------------------------------------------
-- 12. Audit triggers on everything that changes
-- ----------------------------------------------------------------------------
create trigger audit_announcements after insert or update or delete on public.announcements
  for each row execute function app.audit_row();
create trigger audit_announcement_content after insert or update or delete on public.announcement_content
  for each row execute function app.audit_row();
create trigger audit_calendar_entries after insert or update or delete on public.calendar_entries
  for each row execute function app.audit_row();
create trigger audit_calendar_entry_content after insert or update or delete on public.calendar_entry_content
  for each row execute function app.audit_row();

-- ----------------------------------------------------------------------------
-- 13. Image storage for announcements (public read, staff upload)
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('announcement-images', 'announcement-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
                               allowed_mime_types = excluded.allowed_mime_types;

create policy ann_images_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'announcement-images' and app.has_role('editor'));
create policy ann_images_update on storage.objects for update to authenticated
  using (bucket_id = 'announcement-images' and app.has_role('editor'));
create policy ann_images_delete on storage.objects for delete to authenticated
  using (bucket_id = 'announcement-images' and app.has_role('administrator'));
