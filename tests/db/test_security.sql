-- Database security and behaviour tests. Run with tests/db/run.sh.
\set ON_ERROR_STOP 1
set client_min_messages = notice;

-- ==========================================================================
-- 0. The notices that are on the live site today were moved over intact
-- ==========================================================================
select test.ok((select count(*) from public.announcements where published_content is not null) = 5, 'five existing notices are published');
select test.ok((select bool_and((select count(*) from jsonb_object_keys(published_content)) = 7) from public.announcements), 'each has all seven languages');
select test.ok((select string_agg(published_content #>> '{nb,title}', ' | ' order by sort_order) from public.announcements)
  = 'Velkommen Gry Halvorsen Høva! | Endrede timer | E-konsultasjon midlertidig stengt | Timebestilling og henvendelser | Resepter', 'same order as the live site');
select test.ok((select published_content #>> '{nb,body,content,0,content,1,href}' from public.announcements where sort_order = 4) = 'https://www.helsenorge.no/',
  'links are kept as links');
select test.ok((select show_from = '2026-12-31T23:00:00Z' from public.announcements where sort_order = 1)
           and (select show_until = '2026-12-31T23:00:00Z' from public.announcements where sort_order = 2), 'date rules kept');
select test.ok((select bool_and(status = 'manual') from public.announcement_content where lang <> 'nb'), 'existing human translations are marked manual (never silently overwritten)');

-- ==========================================================================
-- 1. Anonymous visitors
-- ==========================================================================
reset role; select test.sign_out(); set role anon;
select test.fails($$select * from public.staff$$, 'anon cannot read staff', 'permission denied');
select test.fails($$select * from public.announcements$$, 'anon cannot read announcements table', 'permission denied');
select test.fails($$select * from public.audit_log$$, 'anon cannot read audit log', 'permission denied');
select test.fails($$select public.me()$$, 'anon cannot call me()', 'permission denied');
select test.fails($$select public.staff_add('x@y.no', 'superuser')$$, 'anon cannot add staff', 'permission denied');
select test.ok(public.site_content() ? 'announcements', 'anon can read the public site feed');
select test.fails($$insert into storage.objects (bucket_id, name) values ('announcement-images', 'x.png')$$,
                  'anon cannot upload images');

-- ==========================================================================
-- 2. Unknown Google account (signed in, but not on the staff list)
-- ==========================================================================
reset role; select test.sign_in('stranger@gmail.com'); set role authenticated;
select test.ok(public.me() is null, 'unknown Google account is not staff');
select test.ok(public.staff_session_start() is null, 'unknown account: session start returns nothing');
select test.ok((select count(*) from public.staff) = 0, 'unknown account sees no staff');
select test.ok((select count(*) from public.audit_log) = 0, 'unknown account sees no audit log');
select test.fails($$select public.announcement_create('nb', 'Hei', test.doc('x'))$$, 'unknown account cannot create announcements');
select test.fails($$select public.calendar_save(null, '2027-06-23', '2027-06-23', 'closed', null, null, 'nb', 'Stengt')$$,
                  'unknown account cannot change the calendar');
select test.fails($$select public.staff_add('me@gmail.com', 'superuser')$$, 'unknown account cannot add staff');
select test.fails($$insert into public.staff (email, role) values ('stranger@gmail.com', 'superuser')$$,
                  'unknown account cannot insert itself as superuser', 'permission denied');
select test.fails($$insert into storage.objects (bucket_id, name) values ('announcement-images', 'x.png')$$,
                  'unknown account cannot upload images');
reset role;
select test.ok(exists (select 1 from public.audit_log where action = 'login.denied' and actor_email = 'stranger@gmail.com'),
               'denied login is written to the audit log');

-- ==========================================================================
-- 3. Superuser, and look-alike sign-ins
-- ==========================================================================
select test.sign_in('Super1@Example.test'); set role authenticated;
select test.ok((public.me() ->> 'role') = 'superuser', 'Superuser 1 is superuser (e-mail matched case-insensitively)');
select test.ok((public.staff_session_start() ->> 'role') = 'superuser', 'session start returns superuser');
reset role;
select test.ok((select user_id is not null and last_login_at is not null from public.staff where email = 'super1@example.test'),
               'first login links the Google account and records last login');
select test.ok(exists (select 1 from public.audit_log where action = 'login.success'), 'successful login is audited');

-- Same e-mail, but not signed in with Google
select set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'email', 'super1@example.test',
  'role', 'authenticated', 'app_metadata', jsonb_build_object('provider', 'email'))::text, false);
set role authenticated;
select test.ok(public.me() is null, 'same e-mail via a non-Google sign-in gets no access');
reset role;

-- Same e-mail, Google, but a different auth user than the linked one
select set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'email', 'super1@example.test',
  'role', 'authenticated', 'app_metadata', jsonb_build_object('provider', 'google'))::text, false);
set role authenticated;
select test.ok(public.me() is null, 'a second account with the same e-mail cannot take over a linked staff member');
reset role;

select test.sign_in('super2@example.test'); set role authenticated;
select test.ok((public.me() ->> 'role') = 'superuser', 'Superuser 2 is superuser');

-- ==========================================================================
-- 4. Staff management rules
-- ==========================================================================
reset role; select test.sign_in('super1@example.test'); set role authenticated;
select test.ok(public.staff_add(' Admin@Flattum.no ', 'administrator', 'Ada Admin') is not null, 'superuser adds an administrator (e-mail normalised)');
select test.ok(public.staff_add('editor@flattum.no', 'editor', 'Erik Editor') is not null, 'superuser adds an editor');
select test.ok(public.staff_add('editor2@flattum.no', 'editor') is not null, 'superuser adds a second editor');
select test.fails($$select public.staff_add('editor@flattum.no', 'editor')$$, 'the same e-mail cannot be added twice', 'already');
select test.fails($$select public.staff_update((select id from public.staff where email = 'super1@example.test'), 'editor')$$,
                  'a superuser cannot demote themselves', 'own role');
select test.fails($$select public.staff_remove((select id from public.staff where email = 'super1@example.test'))$$,
                  'a superuser cannot remove themselves', 'yourself');
select test.fails($$select public.staff_remove((select id from public.staff where email = 'super2@example.test'))$$,
                  'a superuser cannot be removed directly (must be demoted first)', 'superuser must be changed');
select test.ok((select count(*) from public.staff) = 5, 'superuser sees all staff');

-- Administrator
reset role; select test.sign_in('admin@flattum.no'); set role authenticated;
select test.ok((public.staff_session_start() ->> 'role') = 'administrator', 'administrator signs in');
select test.ok(public.staff_add('editor3@flattum.no', 'editor') is not null, 'administrator can add an editor');
select test.fails($$select public.staff_add('boss@flattum.no', 'administrator')$$, 'administrator cannot add administrators', 'only add editors');
select test.fails($$select public.staff_add('boss@flattum.no', 'superuser')$$, 'administrator cannot add superusers');
select test.fails($$select public.staff_update((select id from public.staff where email = 'editor@flattum.no'), 'superuser')$$,
                  'administrator cannot promote anyone to superuser');
select test.fails($$select public.staff_update((select id from public.staff where email = 'admin@flattum.no'), 'superuser')$$,
                  'administrator cannot promote themselves', 'own role');
select test.fails($$select public.staff_remove((select id from public.staff where email = 'super2@example.test'))$$,
                  'administrator cannot remove a superuser');
select test.fails($$update public.staff set role = 'superuser' where email = 'admin@flattum.no'$$,
                  'administrator cannot change roles with a direct update', 'permission denied');
select test.ok((select count(*) from public.audit_log) > 0, 'administrator can read the audit log');

-- Superuser promotes and demotes
reset role; select test.sign_in('super2@example.test'); set role authenticated;
select public.staff_update((select id from public.staff where email = 'admin@flattum.no'), 'superuser', 'Ada Admin');
select test.ok((select role from public.staff where email = 'admin@flattum.no') = 'superuser', 'superuser can promote to superuser');
select public.staff_update((select id from public.staff where email = 'admin@flattum.no'), 'administrator', 'Ada Admin');
select test.ok((select role from public.staff where email = 'admin@flattum.no') = 'administrator', 'superuser can demote another superuser');

-- ==========================================================================
-- 5. Editor permissions and privilege-escalation attempts
-- ==========================================================================
reset role; select test.sign_in('editor@flattum.no'); set role authenticated;
select test.ok((public.staff_session_start() ->> 'role') = 'editor', 'editor signs in');
select test.ok((select count(*) from public.staff) = 1, 'editor only sees their own staff row');
select test.ok((select count(*) from public.audit_log) = 0, 'editor cannot read the audit log');
select test.fails($$select public.staff_add('friend@gmail.com', 'editor')$$, 'editor cannot add staff');
select test.fails($$update public.staff set role = 'superuser' where email = 'editor@flattum.no'$$,
                  'editor cannot make themselves superuser', 'permission denied');
select test.fails($$insert into public.audit_log (action) values ('fake')$$, 'editor cannot write to the audit log', 'permission denied');
select test.fails($$select public.hook_before_user_created('{}'::jsonb)$$, 'editor cannot call the auth hook', 'permission denied');

-- Content
select public.announcement_create('nb', 'Stengt i romjulen', test.doc('Vi holder stengt.'), true) as ann \gset
select test.ok(:'ann' is not null, 'editor creates an announcement');
select test.ok((select status from public.announcement_content where announcement_id = :'ann' and lang = 'nb') = 'source',
               'source-language row is marked as source');
select test.fails(format($$select public.announcement_publish(%L)$$, :'ann'),
                  'cannot publish before every language is translated', 'translations missing');
select test.fails(format($$update public.announcements set published_content = '{}'::jsonb where id = %L$$, :'ann'),
                  'editor cannot write the published snapshot directly', 'permission denied');
select test.fails(format($$update public.announcement_content set status = 'machine' where announcement_id = %L$$, :'ann'),
                  'editor cannot set translation status directly', 'permission denied');
select test.fails(format($$select public.announcement_save_source(%L, 'x', '{"type":"doc","content":[{"type":"html","html":"<script>alert(1)</script>"}]}'::jsonb, false, null, null)$$, :'ann'),
                  'unknown block types (e.g. raw HTML) are rejected', 'check');
select test.fails(format($$select public.announcement_save_source(%L, 'x', '{"type":"doc","content":[{"type":"paragraph","content":[{"text":"klikk","href":"javascript:alert(1)"}]}]}'::jsonb, false, null, null)$$, :'ann'),
                  'javascript: links are rejected', 'check');
select test.fails(format($$select public.announcement_save_source(%L, 'x', '{"type":"doc","content":[{"type":"image","src":"https://evil.example/x.png"}]}'::jsonb, false, null, null)$$, :'ann'),
                  'images from outside the storage bucket are rejected', 'check');

-- A direct translation edit always counts as manual
select public.announcement_save_translation(:'ann', 'pl', 'Zamknięte', test.doc('Ręcznie'));
select test.ok((select status from public.announcement_content where announcement_id = :'ann' and lang = 'pl') = 'manual',
               'a person editing a translation is recorded as manual');

-- Machine translations (as the edge function does, with the editor's token)
select source_hash as h from public.announcements where id = :'ann' \gset
select test.ok((public.announcement_store_machine_translations(:'ann', :'h',
  (select jsonb_agg(jsonb_build_object('lang', code, 'title', 'T-' || code, 'body', test.doc('B-' || code)))
     from public.languages where code <> 'nb')) -> 'skipped_manual') = '["pl"]'::jsonb,
  'machine translation does not overwrite the manual Polish translation');
select test.ok((select title from public.announcement_content where announcement_id = :'ann' and lang = 'pl') = 'Zamknięte',
               'manual Polish text kept');
select test.fails(format($$select public.announcement_store_machine_translations(%L, 'stale', '[]'::jsonb)$$, :'ann'),
                  'translations made from an old version of the text are refused', 'source changed');
select test.fails(format($$select public.announcement_store_machine_translations(%L, %L, '[{"lang":"nb","title":"x","body":{"type":"doc","content":[]}}]'::jsonb)$$, :'ann', :'h'),
                  'machine translation cannot overwrite the source language', 'invalid language');

-- Publish
select test.ok((public.announcement_publish(:'ann') ->> 'published')::boolean, 'publish succeeds when all languages are done');
reset role; set role anon;
select test.ok(exists (select 1 from jsonb_array_elements(public.site_content() -> 'announcements') e where e ->> 'id' = :'ann'), 'published announcement appears on the public feed');
select test.ok((select e #>> '{content,ar,title}' from jsonb_array_elements(public.site_content() -> 'announcements') e where e ->> 'id' = :'ann') = 'T-ar', 'public feed has every language');

-- Edit after publishing: public site keeps the published version
reset role; select test.sign_in('editor@flattum.no'); set role authenticated;
select public.announcement_save_source(:'ann', 'Stengt i romjulen (endret)', test.doc('Ny tekst'), true, null, null);
select test.ok((select has_unpublished_changes from public.announcement_overview where id = :'ann'), 'overview flags unpublished changes');
select test.ok(((select translations from public.announcement_overview where id = :'ann') #>> '{en,stale}')::boolean,
               'overview marks translations as out of date after the source changes');
select test.fails(format($$select public.announcement_publish(%L)$$, :'ann'),
                  'cannot republish with out-of-date translations', 'out of date');
reset role; set role anon;
select test.ok((select e #>> '{content,nb,title}' from jsonb_array_elements(public.site_content() -> 'announcements') e where e ->> 'id' = :'ann') = 'Stengt i romjulen',
               'public site still shows the last published version');

-- Failed translations block publishing
reset role; select test.sign_in('editor@flattum.no'); set role authenticated;
select source_hash as h2 from public.announcements where id = :'ann' \gset
select public.announcement_store_machine_translations(:'ann', :'h2',
  (select jsonb_agg(case when code = 'so' then jsonb_build_object('lang', code, 'status', 'failed', 'error', 'quota')
                         else jsonb_build_object('lang', code, 'title', 'T2-' || code, 'body', test.doc('B2')) end)
     from public.languages where code <> 'nb'), array['pl']);
select test.fails(format($$select public.announcement_publish(%L)$$, :'ann'),
                  'a failed translation (Somali) blocks publishing', 'so');
select public.announcement_store_machine_translations(:'ann', :'h2',
  '[{"lang":"so","title":"T2-so","body":{"type":"doc","content":[]}}]'::jsonb);
select test.ok((public.announcement_publish(:'ann') ->> 'published')::boolean, 'publish succeeds after retrying the failed language');

-- Editor cannot delete
delete from public.announcements where id = :'ann';
select test.ok(exists (select 1 from public.announcements where id = :'ann'), 'editor cannot delete announcements');

-- Images
insert into storage.objects (bucket_id, name) values ('announcement-images', 'announcement-images/2026/a.png');
select test.ok(true, 'editor can upload an image');
delete from storage.objects where bucket_id = 'announcement-images';
reset role;
select test.ok(exists (select 1 from storage.objects where name = 'announcement-images/2026/a.png'), 'editor cannot delete images');
select test.sign_in('editor@flattum.no'); set role authenticated;

-- ==========================================================================
-- 6. Calendar
-- ==========================================================================
select public.calendar_save(null, '2027-06-23', '2027-06-23', 'closed', null, null, 'nb', 'Sankthansaften', 'Stengt hele dagen') as cal \gset
select test.ok(:'cal' is not null, 'editor adds a closed day');
select test.fails($$select public.calendar_save(null, '2027-06-22', '2027-06-24', 'closed', null, null, 'nb', 'Overlapp')$$,
                  'overlapping calendar entries are refused', 'conflicting');
select test.fails($$select public.calendar_save(null, '2027-07-01', '2027-07-01', 'modified', null, null, 'nb', 'Kortere dag')$$,
                  'modified hours require opening and closing times', 'check');
select test.fails($$select public.calendar_save(null, '2027-07-01', '2027-07-01', 'modified', '15:00', '09:00', 'nb', 'Feil')$$,
                  'closing time must be after opening time', 'check');
select public.calendar_save(null, '2027-07-02', '2027-07-02', 'modified', '09:00', '13:00', 'nb', 'Kurs for ansatte') as cal2 \gset
reset role; set role anon;
select test.ok((select count(*) from jsonb_array_elements(public.site_content() -> 'calendar')) = 2, 'calendar entries appear on the public feed');
select test.ok((select (e -> 'content' -> 'en' ->> 'fallback')::boolean from jsonb_array_elements(public.site_content() -> 'calendar') e
                where e ->> 'start_date' = '2027-06-23'), 'untranslated calendar text is marked as fallback, not as a translation');
select test.ok((select e ->> 'open_time' = '09:00' and e ->> 'close_time' = '13:00' from jsonb_array_elements(public.site_content() -> 'calendar') e
                where e ->> 'start_date' = '2027-07-02'), 'modified hours are published as HH:MI');
reset role; select test.sign_in('editor@flattum.no'); set role authenticated;
select source_hash as ch from public.calendar_entries where id = :'cal' \gset
select public.calendar_store_machine_translations(:'cal', :'ch',
  (select jsonb_agg(jsonb_build_object('lang', code, 'title', 'Midsummer-' || code, 'description', 'Closed'))
     from public.languages where code <> 'nb'));
reset role; set role anon;
select test.ok((select (e #>> '{content,en,title}') = 'Midsummer-en' and not ((e #> '{content,en}') ? 'fallback')
                 from jsonb_array_elements(public.site_content() -> 'calendar') e where e ->> 'start_date' = '2027-06-23'),
               'translated calendar text replaces the fallback');
reset role; select test.sign_in('editor@flattum.no'); set role authenticated;
delete from public.calendar_entries where id = :'cal2';
select test.ok(not exists (select 1 from public.calendar_entries where id = :'cal2'), 'editor can remove a calendar entry');

-- ==========================================================================
-- 7. Administrator: deleting content, removing an editor ends their access
-- ==========================================================================
reset role; select test.sign_in('editor2@flattum.no'); set role authenticated;
select test.ok((public.staff_session_start() ->> 'role') = 'editor', 'editor2 signs in');
reset role; select test.sign_in('admin@flattum.no'); set role authenticated;
select public.staff_remove((select id from public.staff where email = 'editor2@flattum.no'));
reset role;
select test.ok(not exists (select 1 from auth.users where email = 'editor2@flattum.no'),
               'removing an employee deletes their auth user (ends all sessions)');
select set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'email', 'editor2@flattum.no',
  'role', 'authenticated', 'app_metadata', jsonb_build_object('provider', 'google'))::text, false);
set role authenticated;
select test.ok(public.me() is null and (select count(*) from public.announcements) = 0,
               'a removed employee with a still-valid token sees nothing');
reset role; select test.sign_in('admin@flattum.no'); set role authenticated;
delete from public.announcements where id = :'ann';
select test.ok(not exists (select 1 from public.announcements where id = :'ann'), 'administrator can delete announcements');

-- ==========================================================================
-- 8. Auth hook (Before User Created)
-- ==========================================================================
reset role; set role supabase_auth_admin;
select test.ok(public.hook_before_user_created('{"user":{"email":"stranger2@gmail.com","app_metadata":{"provider":"google"}}}') ? 'error',
               'hook rejects an unknown Google account');
select test.ok(public.hook_before_user_created('{"user":{"email":"Editor@Flattum.no","app_metadata":{"provider":"google"}}}') = '{}'::jsonb,
               'hook accepts a listed employee');
select test.ok(public.hook_before_user_created('{"user":{"email":"editor@flattum.no","app_metadata":{"provider":"email"}}}') ? 'error',
               'hook rejects a listed e-mail that is not a Google sign-in');
reset role;
select test.ok(exists (select 1 from public.audit_log where action = 'login.denied' and actor_email = 'stranger2@gmail.com'),
               'hook rejections are audited');

-- ==========================================================================
-- 9. Rate limiting and audit log integrity
-- ==========================================================================
select test.sign_in('editor@flattum.no'); set role authenticated;
select test.ok((select bool_and(public.consume_rate_limit('translate')) from generate_series(1, 60)), 'first 60 translation requests in an hour are allowed');
select test.ok(not public.consume_rate_limit('translate'), 'the 61st translation request in an hour is refused');
select test.ok(not public.consume_rate_limit('unknown-bucket'), 'unknown rate-limit buckets are refused');
reset role;
select test.ok((select count(distinct action) from public.audit_log
                where action in ('staff.add', 'staff.update', 'staff.remove', 'announcement.publish', 'announcement.translate',
                                 'announcements.delete', 'calendar_entries.insert', 'calendar_entries.delete', 'login.success', 'login.denied')) = 10,
               'all key admin actions are audited');
select test.ok((select bool_and(actor_email is not null) from public.audit_log),
               'every audit entry names who did it');
select test.ok((select old_value ->> 'role' = 'administrator' and new_value ->> 'role' = 'superuser' from public.audit_log
                where action = 'staff.update' order by id limit 1), 'audit keeps previous and new values');
select test.fails($$update public.audit_log set action = 'x'$$, 'audit log cannot be edited (even by the owner)', 'append-only');
select test.fails($$delete from public.audit_log$$, 'audit log cannot be deleted (even by the owner)', 'append-only');

\echo ALL DATABASE TESTS PASSED
