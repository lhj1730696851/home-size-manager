-- 家居尺寸管家：家庭邀请码、成员管理与家庭空间 RLS 安全迁移
-- 在 Supabase SQL Editor 中以项目管理员身份完整执行一次。
-- 说明：普通成员使用 editor 角色，可在家庭内部操作业务数据；只有 admin 可管理成员。

create extension if not exists pgcrypto with schema extensions;

-- 1. 安全判断函数：SECURITY DEFINER 避免 household_members RLS 递归。
create or replace function public.is_household_member(p_household_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.household_members hm
    where hm.household_id = p_household_id
      and hm.user_id = auth.uid()
  );
$$;

create or replace function public.is_household_admin(p_household_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.household_members hm
    where hm.household_id = p_household_id
      and hm.user_id = auth.uid()
      and hm.role = 'admin'
  );
$$;

revoke all on function public.is_household_member(uuid) from public;
revoke all on function public.is_household_admin(uuid) from public;
grant execute on function public.is_household_member(uuid) to authenticated;
grant execute on function public.is_household_admin(uuid) to authenticated;

-- 2. 邀请码表：只存 SHA-256 摘要，不向客户端开放表数据。
create table if not exists public.household_invites (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  code_hash text not null unique,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by uuid references auth.users(id)
);

alter table public.household_invites enable row level security;
revoke all on public.household_invites from anon, authenticated;

-- 3. 重置这两张核心表的旧策略，避免旧的宽松策略与新策略通过 OR 叠加。
-- 仅重置 households / household_members 的 RLS policy；不删除任何业务数据。
do $$
declare p record;
begin
  for p in
    select schemaname, tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('households', 'household_members')
  loop
    execute format('drop policy if exists %I on %I.%I', p.policyname, p.schemaname, p.tablename);
  end loop;
end $$;

alter table public.households enable row level security;
alter table public.household_members enable row level security;

revoke insert, update, delete on public.households from anon, authenticated;
revoke insert, update, delete on public.household_members from anon, authenticated;
grant select on public.households to authenticated;
grant select on public.household_members to authenticated;

create policy households_select_member
on public.households for select to authenticated
using (public.is_household_member(id));

create policy household_members_select_same_household
on public.household_members for select to authenticated
using (public.is_household_member(household_id));

-- 4. 平台级创建权限：默认无权限，必须由平台方在 SQL Editor 手动授予。
create table if not exists public.user_platform_permissions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  can_create_household boolean not null default false,
  granted_by uuid references auth.users(id),
  granted_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.user_platform_permissions enable row level security;
revoke all on public.user_platform_permissions from anon, authenticated;
grant select on public.user_platform_permissions to authenticated;
drop policy if exists platform_permissions_read_self on public.user_platform_permissions;
create policy platform_permissions_read_self
on public.user_platform_permissions for select to authenticated
using (user_id = auth.uid());

create table if not exists public.admin_permission_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  reason text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz
);
create index if not exists admin_permission_requests_user_created_idx
on public.admin_permission_requests(user_id, created_at desc);
create unique index if not exists admin_permission_requests_one_pending_per_user
on public.admin_permission_requests(user_id) where status = 'pending';

alter table public.admin_permission_requests enable row level security;
revoke all on public.admin_permission_requests from anon, authenticated;
grant select on public.admin_permission_requests to authenticated;
drop policy if exists permission_requests_read_self on public.admin_permission_requests;
create policy permission_requests_read_self
on public.admin_permission_requests for select to authenticated
using (user_id = auth.uid());

create or replace function public.submit_admin_permission_request(p_reason text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_id uuid;
  v_reason text := btrim(p_reason);
begin
  if v_user_id is null then raise exception '请先登录后再提交申请。'; end if;
  if v_reason is null or char_length(v_reason) < 5 or char_length(v_reason) > 500 then
    raise exception '申请理由请填写 5 到 500 个字符。';
  end if;
  if exists (
    select 1 from public.user_platform_permissions p
    where p.user_id = v_user_id and p.can_create_household = true
  ) then
    raise exception '当前账号已经拥有创建家庭空间的权限。';
  end if;
  if exists (
    select 1 from public.admin_permission_requests r
    where r.user_id = v_user_id and r.status = 'pending'
  ) then
    raise exception '你已有一条待审核申请，请勿重复提交。';
  end if;
  insert into public.admin_permission_requests(user_id, reason)
  values (v_user_id, v_reason)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.submit_admin_permission_request(text) from public;
grant execute on function public.submit_admin_permission_request(text) to authenticated;

-- 5. 家庭创建：同一账号可创建多个家庭，但不能与自己已创建/加入的家庭重名。
create or replace function public.create_household(p_name text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_household_id uuid;
  v_name text := btrim(p_name);
begin
  if v_user_id is null then raise exception '请先登录后再创建家庭。'; end if;
  if not exists (
    select 1 from public.user_platform_permissions p
    where p.user_id = v_user_id and p.can_create_household = true
  ) then
    raise exception '当前账号尚未获得创建家庭空间的权限，请先提交申请并等待平台管理员授权。';
  end if;
  if v_name is null or char_length(v_name) < 1 or char_length(v_name) > 60 then
    raise exception '家庭名称必须为 1 到 60 个字符。';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));
  if exists (
    select 1 from public.households h
    where lower(btrim(h.name)) = lower(v_name)
      and (h.created_by = v_user_id or exists (
        select 1 from public.household_members hm
        where hm.household_id = h.id and hm.user_id = v_user_id
      ))
  ) then
    raise exception '家庭名称“%”已存在，请更换一个名称。', v_name;
  end if;

  insert into public.households(name, created_by)
  values (v_name, v_user_id) returning id into v_household_id;

  insert into public.household_members(household_id, user_id, role)
  values (v_household_id, v_user_id, 'admin');
  return v_household_id;
end;
$$;
revoke all on function public.create_household(text) from public;
grant execute on function public.create_household(text) to authenticated;

-- 5. 管理员生成一次性邀请码，有效期 7 天。明文只在生成时返回一次。
create or replace function public.create_household_invite(p_household_id uuid)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_code text;
begin
  if auth.uid() is null then raise exception '请先登录。'; end if;
  if not public.is_household_admin(p_household_id) then
    raise exception '只有家庭管理员可以生成邀请码。';
  end if;

  v_code := upper(encode(extensions.gen_random_bytes(6), 'hex'));
  insert into public.household_invites(household_id, code_hash, created_by, expires_at)
  values (
    p_household_id,
    encode(extensions.digest(v_code, 'sha256'), 'hex'),
    auth.uid(),
    now() + interval '7 days'
  );
  return v_code;
end;
$$;
revoke all on function public.create_household_invite(uuid) from public;
grant execute on function public.create_household_invite(uuid) to authenticated;

-- 6. 用户输入邀请码加入家庭。邀请码一次性使用，成员以 editor 身份加入。
create or replace function public.join_household_by_code(p_code text)
returns uuid
language plpgsql security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_hash text;
  v_invite public.household_invites%rowtype;
begin
  if v_user_id is null then raise exception '请先登录后再加入家庭。'; end if;
  if p_code is null or length(regexp_replace(upper(btrim(p_code)), '[^A-F0-9]', '', 'g')) <> 12 then
    raise exception '邀请码格式不正确。';
  end if;

  v_hash := encode(extensions.digest(upper(btrim(p_code)), 'sha256'), 'hex');
  select * into v_invite
  from public.household_invites
  where code_hash = v_hash
  for update;

  if not found then raise exception '邀请码不存在或已失效。'; end if;
  if v_invite.used_at is not null then raise exception '该邀请码已经使用过。'; end if;
  if v_invite.expires_at <= now() then raise exception '邀请码已过期，请联系管理员重新生成。'; end if;
  if exists (
    select 1 from public.household_members hm
    where hm.household_id = v_invite.household_id and hm.user_id = v_user_id
  ) then raise exception '你已经是该家庭的成员，无需重复加入。'; end if;

  insert into public.household_members(household_id, user_id, role)
  values (v_invite.household_id, v_user_id, 'editor');

  update public.household_invites
  set used_at = now(), used_by = v_user_id
  where id = v_invite.id;

  return v_invite.household_id;
end;
$$;
revoke all on function public.join_household_by_code(text) from public;
grant execute on function public.join_household_by_code(text) to authenticated;

-- 7. 管理员移除普通成员；不允许通过此接口移除管理员。
create or replace function public.remove_household_member(p_household_id uuid, p_user_id uuid)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare v_role text;
begin
  if auth.uid() is null then raise exception '请先登录。'; end if;
  if not public.is_household_admin(p_household_id) then
    raise exception '只有家庭管理员可以移除成员。';
  end if;
  select role into v_role from public.household_members
  where household_id = p_household_id and user_id = p_user_id;
  if not found then raise exception '该用户不是此家庭成员。'; end if;
  if v_role = 'admin' then raise exception '不能通过此操作移除家庭管理员。'; end if;
  delete from public.household_members
  where household_id = p_household_id and user_id = p_user_id;
end;
$$;
revoke all on function public.remove_household_member(uuid, uuid) from public;
grant execute on function public.remove_household_member(uuid, uuid) to authenticated;

-- 8. 家庭内部业务表 RLS 示例：将来每张家庭数据表都必须包含 household_id。
-- 下面以 household_items 为例。当前前端项目尚未包含物品 CRUD 表/页面；
-- 如果你创建该表，可取消下面注释并按实际字段调整。
/*
alter table public.household_items enable row level security;
create policy household_items_select_member on public.household_items
for select to authenticated using (public.is_household_member(household_id));
create policy household_items_insert_member on public.household_items
for insert to authenticated with check (public.is_household_member(household_id) and created_by = auth.uid());
create policy household_items_update_member on public.household_items
for update to authenticated using (public.is_household_member(household_id))
with check (public.is_household_member(household_id));
create policy household_items_delete_member on public.household_items
for delete to authenticated using (public.is_household_member(household_id));
*/

-- 9. 最小权限：客户端只可读取自己所属家庭与同家庭成员；写入统一经安全 RPC。
