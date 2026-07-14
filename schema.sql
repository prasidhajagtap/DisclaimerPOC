-- =====================================================================
--  Employee Record Verification - POC schema
--  Paste this whole file into Supabase -> SQL Editor -> Run
--  Safe to re-run: it drops and recreates everything.
-- =====================================================================

-- ---------- clean slate ----------
drop table if exists public.change_log         cascade;
drop table if exists public.optional_consents  cascade;
drop table if exists public.declarations       cascade;
drop table if exists public.notice_acks        cascade;
drop table if exists public.gate_state         cascade;
drop table if exists public.hr_records         cascade;
drop table if exists public.profiles           cascade;
drop table if exists public.notices            cascade;
drop function if exists public.recompute_gate(uuid)   cascade;
drop function if exists public.can_enter(uuid)        cascade;
drop function if exists public.handle_new_user()      cascade;
drop function if exists public.tg_profile_before()    cascade;
drop function if exists public.tg_profile_after()     cascade;
drop function if exists public.tg_touch_gate()        cascade;


-- =====================================================================
-- 1. NOTICES  (the text shown in pop-up 1; versioned)
-- =====================================================================
create table public.notices (
  version      int primary key,
  title        text not null,
  body         text not null,
  published_at timestamptz not null default now()
);

insert into public.notices (version, title, body) values
(1,
 'How we use your employee record',
 'We hold the record below so we can run payroll, statutory filings (PF, ESIC, TDS), '
 || 'insurance and day-to-day HR administration. We keep it only for as long as your '
 || 'employment and the law require. You can ask to see it, correct it, or raise a '
 || 'grievance at any time by writing to the HR grievance officer. '
 || 'Purposes beyond employment (insurance broker, background check, marketing photos) '
 || 'are optional and shown separately - you can switch those off whenever you like.');


-- =====================================================================
-- 2. PROFILES  (the data the employee can edit)
--    data_version goes up by 1 every time a field changes.
-- =====================================================================
create table public.profiles (
  id                       uuid primary key references auth.users(id) on delete cascade,
  full_name                text,
  dob                      date,
  phone                    text,
  personal_email           text,
  address                  text,
  emergency_contact_name   text,
  emergency_contact_phone  text,
  data_version             int not null default 1,
  updated_at               timestamptz not null default now()
);


-- =====================================================================
-- 3. HR_RECORDS  (data HR holds; read-only to the employee)
--    THIS is the table the gate actually protects.
-- =====================================================================
create table public.hr_records (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  employee_code text,
  department    text,
  designation   text,
  date_of_join  date,
  pf_uan_masked text,
  ctc_band      text
);


-- =====================================================================
-- 4. APPEND-ONLY EVIDENCE TABLES
--    Never updated, never deleted. This is your audit trail.
-- =====================================================================
create table public.notice_acks (
  id              bigserial primary key,
  user_id         uuid not null references auth.users(id) on delete cascade,
  notice_version  int  not null,
  acknowledged_at timestamptz not null default now(),
  device          text
);

create table public.declarations (
  id                bigserial primary key,
  user_id           uuid not null references auth.users(id) on delete cascade,
  data_version      int  not null,
  declared_accurate boolean not null,
  declared_at       timestamptz not null default now(),
  device            text
);

create table public.optional_consents (
  id       bigserial primary key,
  user_id  uuid not null references auth.users(id) on delete cascade,
  purpose  text not null,
  action   text not null check (action in ('granted','withdrawn')),
  acted_at timestamptz not null default now(),
  device   text
);

create table public.change_log (
  id         bigserial primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  field      text not null,
  old_value  text,
  new_value  text,
  changed_at timestamptz not null default now()
);


-- =====================================================================
-- 5. GATE_STATE  (one row per user - both web and app watch this row)
-- =====================================================================
create table public.gate_state (
  user_id          uuid primary key references auth.users(id) on delete cascade,
  notice_ok        boolean not null default false,
  profile_complete boolean not null default false,
  declaration_ok   boolean not null default false,
  can_enter        boolean generated always as
                     (notice_ok and profile_complete and declaration_ok) stored,
  updated_at       timestamptz not null default now()
);


-- =====================================================================
-- 6. THE GATE LOGIC
-- =====================================================================
create or replace function public.recompute_gate(uid uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_notice_version int;
  v_data_version   int;
  v_notice_ok      boolean := false;
  v_complete       boolean := false;
  v_decl_ok        boolean := false;
begin
  select max(version) into v_notice_version from public.notices;

  select exists (
    select 1 from public.notice_acks a
    where a.user_id = uid and a.notice_version = v_notice_version
  ) into v_notice_ok;

  select p.data_version,
         (   coalesce(p.full_name, '')               <> ''
         and p.dob is not null
         and coalesce(p.phone, '')                   <> ''
         and coalesce(p.personal_email, '')          <> ''
         and coalesce(p.address, '')                 <> ''
         and coalesce(p.emergency_contact_name, '')  <> ''
         and coalesce(p.emergency_contact_phone, '') <> '' )
    into v_data_version, v_complete
  from public.profiles p
  where p.id = uid;

  select exists (
    select 1 from public.declarations d
    where d.user_id = uid
      and d.data_version = v_data_version
      and d.declared_accurate = true
  ) into v_decl_ok;

  insert into public.gate_state (user_id, notice_ok, profile_complete, declaration_ok, updated_at)
  values (uid, coalesce(v_notice_ok,false), coalesce(v_complete,false), coalesce(v_decl_ok,false), now())
  on conflict (user_id) do update
    set notice_ok        = excluded.notice_ok,
        profile_complete = excluded.profile_complete,
        declaration_ok   = excluded.declaration_ok,
        updated_at       = now();
end;
$$;

-- The lock used by RLS. If this returns false, no HR data comes back.
create or replace function public.can_enter(uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select g.can_enter from public.gate_state g where g.user_id = uid), false);
$$;


-- =====================================================================
-- 7. TRIGGERS
-- =====================================================================

-- new signup -> blank profile + a dummy HR record + a closed gate
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, personal_email)
  values (new.id, new.email)
  on conflict (id) do nothing;

  insert into public.hr_records
    (user_id, employee_code, department, designation, date_of_join, pf_uan_masked, ctc_band)
  values
    (new.id,
     'EMP-' || upper(substr(md5(new.id::text), 1, 5)),
     'Operations',
     'Executive',
     current_date - 400,
     'XXXX XXXX ' || substr(md5(new.id::text), 1, 4),
     'Band B2')
  on conflict (user_id) do nothing;

  perform public.recompute_gate(new.id);
  return new;
end;
$$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();


-- profile edited -> bump data_version (this makes the old declaration stale)
create or replace function public.tg_profile_before()
returns trigger
language plpgsql
as $$
begin
  if  new.full_name               is distinct from old.full_name
   or new.dob                     is distinct from old.dob
   or new.phone                   is distinct from old.phone
   or new.personal_email          is distinct from old.personal_email
   or new.address                 is distinct from old.address
   or new.emergency_contact_name  is distinct from old.emergency_contact_name
   or new.emergency_contact_phone is distinct from old.emergency_contact_phone
  then
    new.data_version := old.data_version + 1;
    new.updated_at   := now();
  end if;
  return new;
end;
$$;

create trigger profiles_before_update
before update on public.profiles
for each row execute function public.tg_profile_before();


-- profile edited -> write the audit trail + recompute the gate
create or replace function public.tg_profile_after()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  o jsonb := to_jsonb(old);
  n jsonb := to_jsonb(new);
  f text;
begin
  foreach f in array array[
    'full_name','dob','phone','personal_email','address',
    'emergency_contact_name','emergency_contact_phone'
  ] loop
    if (o ->> f) is distinct from (n ->> f) then
      insert into public.change_log (user_id, field, old_value, new_value)
      values (new.id, f, o ->> f, n ->> f);
    end if;
  end loop;

  perform public.recompute_gate(new.id);
  return null;
end;
$$;

create trigger profiles_after_update
after update on public.profiles
for each row execute function public.tg_profile_after();


-- any new acknowledgement / declaration -> recompute the gate
create or replace function public.tg_touch_gate()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.recompute_gate(new.user_id);
  return null;
end;
$$;

create trigger acks_after_insert
after insert on public.notice_acks
for each row execute function public.tg_touch_gate();

create trigger decls_after_insert
after insert on public.declarations
for each row execute function public.tg_touch_gate();


-- =====================================================================
-- 8. ROW LEVEL SECURITY
--    This is the real lock. The pop-up is only the front door.
-- =====================================================================
alter table public.profiles          enable row level security;
alter table public.hr_records        enable row level security;
alter table public.gate_state        enable row level security;
alter table public.notices           enable row level security;
alter table public.notice_acks       enable row level security;
alter table public.declarations      enable row level security;
alter table public.optional_consents enable row level security;
alter table public.change_log        enable row level security;

-- Everyone signed in can read the notice text.
create policy notices_read on public.notices
  for select to authenticated using (true);

-- You can see and edit only your own profile.
create policy profiles_read on public.profiles
  for select to authenticated using (id = auth.uid());
create policy profiles_update on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- >>> THE GATE <<<
-- Your HR record is returned ONLY if the gate is open.
-- Bypassing the pop-up in dev-tools gets you an empty array, not the data.
create policy hr_records_gated_read on public.hr_records
  for select to authenticated
  using (user_id = auth.uid() and public.can_enter(auth.uid()));

-- You can read your own gate row (so the UI knows what to show).
create policy gate_read on public.gate_state
  for select to authenticated using (user_id = auth.uid());

-- Evidence tables: insert your own rows, read your own rows.
-- No update/delete policy exists, so update/delete are impossible = append-only.
create policy acks_insert on public.notice_acks
  for insert to authenticated with check (user_id = auth.uid());
create policy acks_read on public.notice_acks
  for select to authenticated using (user_id = auth.uid());

create policy decls_insert on public.declarations
  for insert to authenticated with check (user_id = auth.uid());
create policy decls_read on public.declarations
  for select to authenticated using (user_id = auth.uid());

create policy consents_insert on public.optional_consents
  for insert to authenticated with check (user_id = auth.uid());
create policy consents_read on public.optional_consents
  for select to authenticated using (user_id = auth.uid());

create policy changelog_read on public.change_log
  for select to authenticated using (user_id = auth.uid());


-- =====================================================================
-- 9. REALTIME  (this is what makes web and app talk to each other)
-- =====================================================================
alter table public.gate_state replica identity full;
alter table public.profiles   replica identity full;

alter publication supabase_realtime add table public.gate_state;
alter publication supabase_realtime add table public.profiles;

-- Done. Now go to Authentication -> Providers -> Email and turn OFF
-- "Confirm email" so you can sign up instantly during the POC.
