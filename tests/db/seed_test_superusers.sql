-- TEST ONLY: two stand-in superusers (the real ones are seeded from supabase/private/, never committed).
insert into public.staff (email, display_name, role) values
  ('super1@example.test', 'Kari Nordmann', 'superuser'),
  ('super2@example.test', 'Ola Nordmann', 'superuser');
insert into public.audit_log (actor_email, action, object_type) values ('system', 'staff.seed_superusers', 'staff');
