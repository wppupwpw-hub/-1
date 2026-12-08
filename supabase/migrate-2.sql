-- ترقية غير مدمّرة لقاعدة بيانات أُنشئت بالمخطط السابق (لا تحذف بيانات). آمنة لإعادة التنفيذ.
-- يضيف: جدول الأجهزة (4G)، وأعمدة موضع الحرارة ومصدر القيم ومصدر القياس.
create table if not exists devices (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 60),
  key_hash    text not null,
  created_at  timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at  timestamptz
);
create index if not exists devices_owner_idx on devices (owner_id);
alter table devices enable row level security;   -- بلا سياسات: للخادم فقط
grant select, insert, update, delete on table public.devices to service_role;

alter table measurements add column if not exists temp_site text check (temp_site in ('skin','core'));
alter table measurements add column if not exists sources   jsonb not null default '{}'::jsonb;
alter table measurements add column if not exists source    text  not null default 'app' check (source in ('app','device_4g'));
alter table measurements add column if not exists device_id uuid references devices(id) on delete set null;

-- القياسات القديمة كانت تُصنَّف حرارتها كحرارة جسم؛ نعلّمها 'core' كي لا يتغير تصنيفها. القيم الجديدة تأتي بموضعها.
update measurements set temp_site = 'core' where temp is not null and temp_site is null;

drop policy if exists measurements_own on measurements;
create policy measurements_own on measurements for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid()
    and source = 'app' and device_id is null
    and exists (select 1 from patients p where p.id = patient_id and p.owner_id = auth.uid()));
