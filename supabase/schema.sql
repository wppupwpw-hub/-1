-- نفّذه كاملاً في Supabase SQL Editor. آمن لإعادة التنفيذ على مشروع فارغ.
create extension if not exists pgcrypto;

create table if not exists patients (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  client_id   text,
  name        text not null check (char_length(name) between 1 and 120),
  age         int  check (age between 0 and 120),
  gender      text check (gender in ('M','F')),
  height_cm   numeric check (height_cm between 30 and 250),
  weight_kg   numeric check (weight_kg between 2 and 400),
  created_at  timestamptz not null default now(),
  unique (owner_id, client_id)           -- client_id فريد لكل مستخدم لا عالمياً
);
create index if not exists patients_owner_idx on patients (owner_id, created_at desc);

create table if not exists measurements (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  client_id   text,
  patient_id  uuid not null references patients(id) on delete cascade,
  hr int, spo2 int, sys int, dia int, temp numeric(4,1), glucose int,
  status      text not null check (status in ('normal','warning','critical')),
  flags       jsonb not null default '{}'::jsonb,
  measured_at timestamptz not null default now(),
  created_at  timestamptz not null default now(),
  unique (owner_id, client_id)
);
create index if not exists measurements_patient_idx on measurements (patient_id, measured_at desc);

create table if not exists reports (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  patient_id     uuid not null references patients(id) on delete cascade,
  measurement_id uuid references measurements(id) on delete set null,
  storage_path   text not null,
  file_name      text,
  size_bytes     int,
  created_at     timestamptz not null default now()
);
create index if not exists reports_patient_idx on reports (patient_id);

create table if not exists audit_log (
  id         bigint generated always as identity primary key,
  user_id    uuid,
  action     text not null,
  entity     text,
  entity_id  text,
  meta       jsonb not null default '{}'::jsonb,
  ip         text,
  created_at timestamptz not null default now()
);
create index if not exists audit_user_idx on audit_log (user_id, created_at desc);

alter table patients     enable row level security;
alter table measurements enable row level security;
alter table reports      enable row level security;
alter table audit_log    enable row level security;   -- بلا سياسات: للخادم فقط (service_role)

-- كل مستخدم يرى ويعدّل بياناته فقط
drop policy if exists patients_own on patients;
create policy patients_own on patients for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- الإدراج يتطلب أن يكون المريض المشار إليه ملكاً للمستخدم نفسه (يمنع ربط قياس بمريض غيره)
drop policy if exists measurements_own on measurements;
create policy measurements_own on measurements for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid()
    and exists (select 1 from patients p where p.id = patient_id and p.owner_id = auth.uid()));

drop policy if exists reports_own on reports;
create policy reports_own on reports for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid()
    and exists (select 1 from patients p where p.id = patient_id and p.owner_id = auth.uid())
    and (measurement_id is null or exists (select 1 from measurements m where m.id = measurement_id and m.owner_id = auth.uid())));

-- حاوية خاصة؛ لا سياسات تخزين = الوصول عبر الخادم فقط
insert into storage.buckets (id, name, public) values ('reports', 'reports', false)
on conflict (id) do nothing;
