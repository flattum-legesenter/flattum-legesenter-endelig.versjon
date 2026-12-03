-- Test helpers (test database only).
create schema if not exists test;
grant usage on schema test to anon, authenticated, supabase_auth_admin;

-- Pretend to be signed in. Mirrors the claims Supabase puts in its JWT.
create or replace function test.sign_in(p_email text, p_provider text default 'google') returns uuid
language plpgsql security definer as $$
declare uid uuid;
begin
  select id into uid from auth.users where email = lower(p_email);
  if uid is null then
    insert into auth.users (email, raw_app_meta_data)
    values (lower(p_email), jsonb_build_object('provider', p_provider)) returning id into uid;
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', uid, 'email', lower(p_email), 'role', 'authenticated',
    'app_metadata', jsonb_build_object('provider', p_provider))::text, false);
  return uid;
end $$;

create or replace function test.sign_out() returns void language sql as $$
  select set_config('request.jwt.claims', '', false)
$$;

create or replace function test.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is distinct from true then raise exception 'FAIL: %', msg; end if;
  raise notice 'ok  %', msg;
end $$;

-- Runs SQL as the current role and passes only if it raises an error.
create or replace function test.fails(sql text, msg text, expect_like text default null) returns void
language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    if expect_like is not null and sqlerrm not ilike '%' || expect_like || '%' then
      raise exception 'FAIL: % (wrong error: %)', msg, sqlerrm;
    end if;
    raise notice 'ok  % (blocked: %)', msg, sqlerrm;
    return;
  end;
  raise exception 'FAIL: % (statement succeeded)', msg;
end $$;

create or replace function test.doc(t text) returns jsonb language sql immutable as $$
  select jsonb_build_object('type', 'doc', 'content',
    jsonb_build_array(jsonb_build_object('type', 'paragraph', 'content', jsonb_build_array(jsonb_build_object('text', t)))))
$$;

grant execute on all functions in schema test to anon, authenticated, supabase_auth_admin;
