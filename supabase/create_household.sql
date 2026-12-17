-- 在 Supabase SQL Editor 中运行一次（替换原来的 create_household 函数）。
-- 同一账号可以创建多个家庭，但其创建或加入的家庭名称不能重复（忽略首尾空格及大小写）。
-- 使用事务级 advisory lock，防止多标签页/并发请求同时绕过重名检查。
create or replace function public.create_household(p_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_household_id uuid;
  v_name text := btrim(p_name);
begin
  if v_user_id is null then
    raise exception '请先登录后再创建家庭。';
  end if;

  if v_name is null or char_length(v_name) < 1 or char_length(v_name) > 60 then
    raise exception '家庭名称必须为 1 到 60 个字符。';
  end if;

  -- 同一用户的创建请求串行执行，避免并发请求同时通过重名检查。
  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text, 0));

  -- 对该账号已创建或已加入的家庭统一检查名称，忽略大小写和首尾空格。
  if exists (
    select 1
    from public.households h
    where lower(btrim(h.name)) = lower(v_name)
      and (
        h.created_by = v_user_id
        or exists (
          select 1
          from public.household_members hm
          where hm.household_id = h.id
            and hm.user_id = v_user_id
        )
      )
  ) then
    raise exception '家庭名称“%”已存在，请更换一个名称。', v_name;
  end if;

  insert into public.households (name, created_by)
  values (v_name, v_user_id)
  returning id into v_household_id;

  insert into public.household_members (household_id, user_id, role)
  values (v_household_id, v_user_id, 'admin');

  return v_household_id;
end;
$$;

revoke all on function public.create_household(text) from public;
grant execute on function public.create_household(text) to authenticated;
