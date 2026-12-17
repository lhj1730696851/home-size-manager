-- 家居尺寸管家：物品分类、物品档案、尺寸历史、照片和操作日志
-- 在已有 household_invitation_and_rls.sql 执行成功后，再单独执行本文件。
-- 家庭成员 admin/editor 可读写；viewer 只读。所有数据均以 household_id 隔离。

create or replace function public.is_household_editor(p_household_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.household_members hm
    where hm.household_id = p_household_id
      and hm.user_id = auth.uid()
      and hm.role in ('admin', 'editor')
  );
$$;
revoke all on function public.is_household_editor(uuid) from public;
grant execute on function public.is_household_editor(uuid) to authenticated;

create table if not exists public.item_categories (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  icon text not null default '📦',
  sort_order integer not null default 0,
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (household_id, id)
);
create unique index if not exists item_categories_household_name_unique
  on public.item_categories(household_id, lower(btrim(name)));

create table if not exists public.items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  category_id uuid,
  name text not null check (char_length(btrim(name)) between 1 and 100),
  brand text,
  model text,
  serial_number text,
  purchase_date date,
  purchase_price numeric(12,2) check (purchase_price is null or purchase_price >= 0),
  purchase_place text,
  status text not null default '使用中' check (status in ('使用中','闲置','维修中','已处置')),
  description text,
  created_by uuid not null default auth.uid() references auth.users(id),
  updated_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint items_category_same_household_fk
    foreign key (household_id, category_id)
    references public.item_categories(household_id, id)
    on delete set null (category_id)
);
create index if not exists items_household_updated_idx on public.items(household_id, updated_at desc);
create index if not exists items_household_category_idx on public.items(household_id, category_id);

create table if not exists public.item_dimensions (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  item_id uuid not null,
  length numeric(12,3) check (length is null or length >= 0),
  width numeric(12,3) check (width is null or width >= 0),
  height numeric(12,3) check (height is null or height >= 0),
  unit text not null default 'cm' check (unit in ('mm','cm','m','in')),
  measured_at timestamptz not null default now(),
  note text,
  measured_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  constraint dimensions_item_same_household_fk
    foreign key (household_id, item_id) references public.items(household_id, id) on delete cascade,
  check (length is not null or width is not null or height is not null)
);
create index if not exists item_dimensions_history_idx on public.item_dimensions(household_id, item_id, measured_at desc);

create table if not exists public.item_photos (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  item_id uuid not null,
  storage_path text not null unique,
  file_name text not null,
  content_type text not null,
  file_size bigint not null check (file_size > 0 and file_size <= 10485760),
  caption text,
  uploaded_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  constraint item_photos_item_same_household_fk
    foreign key (household_id, item_id) references public.items(household_id, id) on delete cascade
);
create index if not exists item_photos_item_idx on public.item_photos(household_id, item_id, created_at desc);

-- 购买凭证、发票、说明书等附件（与照片分开管理）
create table if not exists public.item_attachments (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  item_id uuid not null,
  storage_path text not null unique,
  file_name text not null,
  content_type text not null,
  file_size bigint not null check (file_size > 0 and file_size <= 20971520),
  attachment_type text not null default '其他' check (attachment_type in ('购买凭证','发票','说明书','保修文件','其他')),
  uploaded_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default now(),
  constraint item_attachments_item_same_household_fk
    foreign key (household_id, item_id) references public.items(household_id, id) on delete cascade
);
create index if not exists item_attachments_item_idx on public.item_attachments(household_id, item_id, created_at desc);

create table if not exists public.activity_logs (
  id bigint generated always as identity primary key,
  household_id uuid not null references public.households(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  entity_type text not null,
  entity_id text,
  action text not null,
  summary text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists activity_logs_household_created_idx on public.activity_logs(household_id, created_at desc);

-- updated_at / updated_by 自动维护
create or replace function public.touch_household_item_row()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  if TG_TABLE_NAME = 'items' then
    new.updated_by := auth.uid();
  end if;
  return new;
end; $$;
drop trigger if exists items_touch_updated_at on public.items;
create trigger items_touch_updated_at before update on public.items
for each row execute function public.touch_household_item_row();
drop trigger if exists categories_touch_updated_at on public.item_categories;
create trigger categories_touch_updated_at before update on public.item_categories
for each row execute function public.touch_household_item_row();

-- 操作日志由数据库触发器写入，客户端不能伪造或修改日志。
create or replace function public.log_household_item_change()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_row jsonb;
  v_household_id uuid;
  v_id text;
  v_name text;
  v_action text;
  v_entity text := TG_TABLE_NAME;
begin
  if TG_OP = 'DELETE' then v_row := to_jsonb(old); else v_row := to_jsonb(new); end if;
  v_household_id := (v_row->>'household_id')::uuid;
  v_id := v_row->>'id';
  v_name := coalesce(v_row->>'name', v_row->>'file_name', '尺寸记录');
  v_action := lower(TG_OP);
  insert into public.activity_logs(household_id, actor_id, entity_type, entity_id, action, summary, details)
  values (
    v_household_id, auth.uid(), v_entity, v_id, v_action,
    case
      when TG_OP = 'INSERT' then '新增' || case v_entity when 'items' then '物品：' when 'item_categories' then '分类：' when 'item_dimensions' then '尺寸记录：' else '照片：' end || v_name
      when TG_OP = 'UPDATE' then '修改' || case v_entity when 'items' then '物品：' when 'item_categories' then '分类：' when 'item_dimensions' then '尺寸记录：' else '照片：' end || v_name
      else '删除' || case v_entity when 'items' then '物品：' when 'item_categories' then '分类：' when 'item_dimensions' then '尺寸记录：' else '照片：' end || v_name
    end,
    jsonb_build_object('operation', TG_OP, 'row', v_row)
  );
  if TG_OP = 'DELETE' then return old; else return new; end if;
end; $$;

drop trigger if exists items_activity_log on public.items;
create trigger items_activity_log after insert or update or delete on public.items for each row execute function public.log_household_item_change();
drop trigger if exists categories_activity_log on public.item_categories;
create trigger categories_activity_log after insert or update or delete on public.item_categories for each row execute function public.log_household_item_change();
drop trigger if exists dimensions_activity_log on public.item_dimensions;
create trigger dimensions_activity_log after insert or update or delete on public.item_dimensions for each row execute function public.log_household_item_change();
drop trigger if exists photos_activity_log on public.item_photos;
create trigger photos_activity_log after insert or update or delete on public.item_photos for each row execute function public.log_household_item_change();
drop trigger if exists attachments_activity_log on public.item_attachments;
create trigger attachments_activity_log after insert or update or delete on public.item_attachments for each row execute function public.log_household_item_change();

-- RLS：成员可读；admin/editor 可写；viewer 只读。
do $$
declare t text;
begin
  foreach t in array array['item_categories','items','item_dimensions','item_photos','item_attachments','activity_logs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select_member', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_household_member(household_id))', t || '_select_member', t);
  end loop;
end $$;

grant insert, update, delete on public.item_categories, public.items, public.item_dimensions, public.item_photos, public.item_attachments to authenticated;
revoke insert, update, delete on public.activity_logs from anon, authenticated;

drop policy if exists item_categories_insert_editor on public.item_categories;
create policy item_categories_insert_editor on public.item_categories for insert to authenticated
with check (public.is_household_editor(household_id) and created_by = auth.uid());
drop policy if exists item_categories_update_editor on public.item_categories;
create policy item_categories_update_editor on public.item_categories for update to authenticated
using (public.is_household_editor(household_id)) with check (public.is_household_editor(household_id));
drop policy if exists item_categories_delete_editor on public.item_categories;
create policy item_categories_delete_editor on public.item_categories for delete to authenticated
using (public.is_household_editor(household_id));

drop policy if exists items_insert_editor on public.items;
create policy items_insert_editor on public.items for insert to authenticated
with check (public.is_household_editor(household_id) and created_by = auth.uid() and updated_by = auth.uid());
drop policy if exists items_update_editor on public.items;
create policy items_update_editor on public.items for update to authenticated
using (public.is_household_editor(household_id)) with check (public.is_household_editor(household_id) and updated_by = auth.uid());
drop policy if exists items_delete_editor on public.items;
create policy items_delete_editor on public.items for delete to authenticated
using (public.is_household_editor(household_id));

drop policy if exists dimensions_insert_editor on public.item_dimensions;
create policy dimensions_insert_editor on public.item_dimensions for insert to authenticated
with check (public.is_household_editor(household_id) and measured_by = auth.uid());
drop policy if exists dimensions_update_editor on public.item_dimensions;
create policy dimensions_update_editor on public.item_dimensions for update to authenticated
using (public.is_household_editor(household_id)) with check (public.is_household_editor(household_id));
drop policy if exists dimensions_delete_editor on public.item_dimensions;
create policy dimensions_delete_editor on public.item_dimensions for delete to authenticated
using (public.is_household_editor(household_id));

drop policy if exists photos_insert_editor on public.item_photos;
create policy photos_insert_editor on public.item_photos for insert to authenticated
with check (public.is_household_editor(household_id) and uploaded_by = auth.uid());
drop policy if exists photos_update_editor on public.item_photos;
create policy photos_update_editor on public.item_photos for update to authenticated
using (public.is_household_editor(household_id)) with check (public.is_household_editor(household_id));
drop policy if exists photos_delete_editor on public.item_photos;
create policy photos_delete_editor on public.item_photos for delete to authenticated
using (public.is_household_editor(household_id));

drop policy if exists attachments_insert_editor on public.item_attachments;
create policy attachments_insert_editor on public.item_attachments for insert to authenticated
with check (public.is_household_editor(household_id) and uploaded_by = auth.uid());
drop policy if exists attachments_update_editor on public.item_attachments;
create policy attachments_update_editor on public.item_attachments for update to authenticated
using (public.is_household_editor(household_id)) with check (public.is_household_editor(household_id));
drop policy if exists attachments_delete_editor on public.item_attachments;
create policy attachments_delete_editor on public.item_attachments for delete to authenticated
using (public.is_household_editor(household_id));

-- Storage 私有桶：每个对象路径必须是 household_id/item_id/filename
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('household-item-photos','household-item-photos',false,10485760,array['image/jpeg','image/png','image/webp','image/heic'])
on conflict (id) do update set public = false, file_size_limit = 10485760,
  allowed_mime_types = array['image/jpeg','image/png','image/webp','image/heic'];

drop policy if exists household_item_photos_read_member on storage.objects;
create policy household_item_photos_read_member on storage.objects for select to authenticated
using (bucket_id = 'household-item-photos' and public.is_household_member(((storage.foldername(name))[1])::uuid));
drop policy if exists household_item_photos_insert_editor on storage.objects;
create policy household_item_photos_insert_editor on storage.objects for insert to authenticated
with check (bucket_id = 'household-item-photos' and public.is_household_editor(((storage.foldername(name))[1])::uuid));
drop policy if exists household_item_photos_update_editor on storage.objects;
create policy household_item_photos_update_editor on storage.objects for update to authenticated
using (bucket_id = 'household-item-photos' and public.is_household_editor(((storage.foldername(name))[1])::uuid))
with check (bucket_id = 'household-item-photos' and public.is_household_editor(((storage.foldername(name))[1])::uuid));
drop policy if exists household_item_photos_delete_editor on storage.objects;
create policy household_item_photos_delete_editor on storage.objects for delete to authenticated
using (bucket_id = 'household-item-photos' and public.is_household_editor(((storage.foldername(name))[1])::uuid));

-- 附件私有桶：支持 PDF、Office 文档及常见图片，单个文件最大 20 MB。
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('household-item-files','household-item-files',false,20971520,array[
  'application/pdf','image/jpeg','image/png','image/webp',
  'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]) on conflict (id) do update set public = false, file_size_limit = 20971520,
  allowed_mime_types = array[
    'application/pdf','image/jpeg','image/png','image/webp',
    'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ];

drop policy if exists household_item_files_read_member on storage.objects;
create policy household_item_files_read_member on storage.objects for select to authenticated
using (bucket_id = 'household-item-files' and public.is_household_member(((storage.foldername(name))[1])::uuid));
drop policy if exists household_item_files_insert_editor on storage.objects;
create policy household_item_files_insert_editor on storage.objects for insert to authenticated
with check (bucket_id = 'household-item-files' and public.is_household_editor(((storage.foldername(name))[1])::uuid));
drop policy if exists household_item_files_update_editor on storage.objects;
create policy household_item_files_update_editor on storage.objects for update to authenticated
using (bucket_id = 'household-item-files' and public.is_household_editor(((storage.foldername(name))[1])::uuid))
with check (bucket_id = 'household-item-files' and public.is_household_editor(((storage.foldername(name))[1])::uuid));
drop policy if exists household_item_files_delete_editor on storage.objects;
create policy household_item_files_delete_editor on storage.objects for delete to authenticated
using (bucket_id = 'household-item-files' and public.is_household_editor(((storage.foldername(name))[1])::uuid));

-- 提醒：尺寸历史采用追加式记录；前端默认只新增，管理员/编辑成员可按需删除错误记录。
