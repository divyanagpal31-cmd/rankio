-- Development-only bootstrap for the legacy Rankio tables that predate the
-- checked-in migration history. Apply only to rankio-development before
-- running `supabase db push`; this creates schema objects only, no user data.

create extension if not exists "uuid-ossp";
create extension if not exists pgcrypto;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  email text,
  plan_type text default 'free',
  created_at timestamptz default now(),
  phone text,
  company text
);

create table public.websites (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid references auth.users(id) on delete cascade,
  url text not null,
  normalized_url text not null,
  is_primary_free_site boolean default false,
  created_at timestamptz default now(),
  last_scanned_at timestamptz,
  visitor_id uuid
);
create unique index websites_user_normalized_url_idx
  on public.websites (user_id, normalized_url);
create index websites_visitor_id_idx on public.websites (visitor_id);
create unique index websites_visitor_normalized_url_idx
  on public.websites (visitor_id, normalized_url)
  where visitor_id is not null;

create table public.reports (
  id uuid primary key default uuid_generate_v4(),
  website_id uuid references public.websites(id) on delete cascade,
  status text default 'processing',
  seo_score integer,
  ai_score integer,
  performance_score integer,
  technical_score integer,
  raw_scan_data jsonb,
  ai_summary text,
  recommendations jsonb,
  generated_at timestamptz default now(),
  visitor_id uuid
);
create index reports_visitor_id_idx on public.reports (visitor_id);

create table public.subscriptions (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid references public.profiles(id) on delete cascade,
  plan_name text,
  status text,
  start_date timestamptz,
  end_date timestamptz,
  stripe_customer_id text,
  created_at timestamptz default now()
);

create table public.scan_usage (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid references auth.users(id) on delete cascade,
  total_scans_used integer default 0,
  free_scans_remaining integer default 3,
  last_scan_at timestamptz
);
create unique index scan_usage_user_idx on public.scan_usage (user_id);

create table public.service_requests (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid references auth.users(id) on delete set null,
  website_id uuid references public.websites(id) on delete set null,
  message text,
  status text default 'new',
  created_at timestamptz default now()
);

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid references auth.users(id) on delete set null,
  plan text not null,
  full_name text,
  email text not null,
  company text,
  phone text,
  website text,
  notes text,
  source text,
  status text not null default 'new'
);
create index leads_created_at_idx on public.leads (created_at desc);
create index leads_email_idx on public.leads (email);
create index leads_user_id_idx on public.leads (user_id);

alter table public.profiles enable row level security;
alter table public.websites enable row level security;
alter table public.reports enable row level security;
alter table public.subscriptions enable row level security;
alter table public.scan_usage enable row level security;
alter table public.service_requests enable row level security;
alter table public.leads enable row level security;

create policy "profiles_owner" on public.profiles
  for all to public using (id = auth.uid()) with check (id = auth.uid());
create policy "websites_owner" on public.websites
  for all to public using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "reports_owner" on public.reports
  for all to public using (
    exists (select 1 from public.websites w
      where w.id = reports.website_id and w.user_id = auth.uid())
  ) with check (
    exists (select 1 from public.websites w
      where w.id = reports.website_id and w.user_id = auth.uid())
  );
create policy "Users can view own subscriptions" on public.subscriptions
  for select to public using (auth.uid() = user_id);
create policy "Users can view own usage" on public.scan_usage
  for select to public using (auth.uid() = user_id);
create policy "Users can insert own usage" on public.scan_usage
  for insert to public with check (auth.uid() = user_id);
create policy "Users can update own usage" on public.scan_usage
  for update to public using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users can view own service requests" on public.service_requests
  for select to public using (auth.uid() = user_id);
create policy "Users can insert own service requests" on public.service_requests
  for insert to public with check (auth.uid() = user_id);
create policy "leads_insert_none" on public.leads
  for insert to public with check (false);
create policy "leads_select_none" on public.leads
  for select to public using (false);
create policy "leads_update_none" on public.leads
  for update to public using (false) with check (false);
create policy "leads_delete_none" on public.leads
  for delete to public using (false);

grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on
  public.profiles, public.websites, public.reports, public.subscriptions,
  public.scan_usage, public.service_requests, public.leads
  to anon, authenticated, service_role;
