-- Krikbuzz Live - Phase 1 Database Setup
-- Run this script in your Supabase Dashboard: SQL Editor -> New query -> Run

-- 1. Create the profiles table.
--    Roles are stored here (NOT in user-editable Supabase user_metadata).
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  role text not null default 'fan' check (role in ('fan', 'admin')),
  created_at timestamptz not null default now()
);

-- 2. Turn on Row Level Security (RLS).
alter table public.profiles enable row level security;

-- 3. Ensure NO client policies exist so anon/authenticated users cannot read or write roles.
--    With RLS enabled and zero policies, all client reads and writes are denied by default.
--    Only the backend server using SUPABASE_SERVICE_ROLE_KEY bypasses RLS to read/insert profiles.
drop policy if exists "profiles_select_own" on public.profiles;
drop policy if exists "profiles_insert_own" on public.profiles;
drop policy if exists "profiles_update_own" on public.profiles;
drop policy if exists "profiles_delete_own" on public.profiles;

-- 4. Defense in depth: revoke direct SQL privileges from client roles,
--    and explicitly grant access to service_role (used by the backend).
revoke all on table public.profiles from anon, authenticated;
grant usage on schema public to service_role;
grant all on table public.profiles to service_role;

-- 5. Promote one existing user to admin (uncomment and replace the email after they sign up):
-- update public.profiles
-- set role = 'admin'
-- where id = (
--   select id from auth.users where email = 'admin@example.com'
-- );
