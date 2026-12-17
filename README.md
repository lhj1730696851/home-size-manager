# 家居尺寸管家｜家庭邀请码与权限隔离版

本版本在原有邮箱注册/登录、创建多个不同名称家庭的基础上，增加家庭邀请码加入、家庭成员列表、管理员移除普通成员，以及 Supabase RLS 权限隔离。

## 1. 环境配置

需要 Node.js 20 或更高版本。在项目根目录创建 `.env.local`：

```env
VITE_SUPABASE_URL=https://你的项目引用.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_你的公开密钥
```

不要在前端填写 Secret key、service_role key 或数据库密码。

## 2. 必须先更新 Supabase 数据库

在 Supabase Dashboard → SQL Editor → New query 中，打开并完整执行：

`supabase/household_invitation_and_rls.sql`

该迁移会：

- 创建安全的家庭成员判断函数 `is_household_member` / `is_household_admin`。
- 为 `households` 和 `household_members` 重建严格的 SELECT RLS 策略。
- 撤销客户端对家庭表和成员表的直接 INSERT / UPDATE / DELETE 权限；创建家庭、加入家庭和移除成员都通过受控 RPC 完成。
- 保留同一账号创建多个家庭的能力，同时阻止该账号加入/创建同名家庭（忽略首尾空格和大小写）。
- 创建邀请码表。邀请码只存 SHA-256 摘要，明文只在生成时返回。
- 管理员可以生成 7 天有效、一次性的邀请码。
- 普通用户输入邀请码后以 `editor` 角色加入家庭。
- 只有管理员可以生成邀请码或移除普通成员；不能通过移除接口移除管理员。

迁移会重置 `households` 和 `household_members` 上已有的 RLS policies，以避免旧的宽松策略与新策略通过 PostgreSQL 的 OR 规则叠加。它不会删除现有家庭或成员数据。

**执行前提：** 项目中已存在 `public.households(id, name, created_by, created_at)` 和 `public.household_members(household_id, user_id, role)`，且 `role` 字段允许 `admin`、`editor`。如果你的表结构或角色 CHECK 约束不同，请先暂停执行并核对表结构。

## 3. 邀请流程

1. 家庭管理员登录，在“我的家庭空间”中进入一个家庭。
2. 在“邀请家庭成员”区域点击“生成邀请码”。
3. 将 12 位邀请码发送给家人。邀请码 7 天有效且只能使用一次。
4. 家人使用自己的账号注册/登录，在首页“通过邀请码加入家庭”处输入邀请码。
5. 加入成功后，家庭会出现在该账号的家庭列表中，角色为“普通成员”。
6. 管理员进入家庭成员列表，可以移除普通成员；普通成员不会看到邀请和移除入口。

## 4. 前端启动

```bash
npm install
npm run dev
```

Vite 默认地址通常为 `http://localhost:5173`。Supabase Authentication → URL Configuration 中应允许该地址及 `http://localhost:5173/**`。

## 5. 权限规则

| 操作 | 管理员 admin | 普通成员 editor |
|---|---:|---:|
| 查看自己加入的家庭 | 允许 | 允许 |
| 进入家庭空间 | 允许 | 允许 |
| 查看同家庭成员 | 允许 | 允许 |
| 生成家庭邀请码 | 允许 | 禁止 |
| 邀请新成员 | 允许（通过邀请码） | 禁止 |
| 移除普通成员 | 允许 | 禁止 |
| 直接写入家庭/成员关系表 | 禁止（走受控 RPC） | 禁止 |

## 6. 家庭业务数据的隔离要求

当前提供的原始项目代码包含登录、家庭创建和家庭列表，尚未包含家居物品数据表及物品增删改查页面。因此本版本先完成“家庭/成员/邀请码”权限边界；不能声称尚不存在的物品数据表已经完成隔离。

后续每张家庭业务表（例如家居物品、房间、尺寸记录）都必须包含 `household_id UUID NOT NULL`，读取/新增/修改/删除策略必须调用 `public.is_household_member(household_id)`。迁移 SQL 末尾附有 `household_items` RLS 示例，创建实际物品表时按真实字段启用。不要只依赖前端传入的家庭 ID 或隐藏按钮。

## 7. 建议测试

- 账号 A 创建家庭后生成邀请码。
- 账号 B 登录，输入邀请码加入；确认 B 的角色是 `editor`。
- B 可以看到并进入该家庭，但页面没有生成邀请码/移除成员入口。
- B 尝试直接调用 `create_household_invite` 或 `remove_household_member`，应收到权限错误。
- A 可以看到成员并移除 B；B 刷新后不再看到该家庭。
- 用账号 C 尝试访问不属于自己的 household_id，应无法读取家庭或成员记录。
- 同一个邀请码第二次使用、过期邀请码、错误邀请码均应失败。

## 8. 注意

本版本没有实现邀请码分享链接、邮箱/手机号展示、管理员转让、最后管理员保护、物品数据 CRUD、Storage 文件权限或正式部署。成员列表显示用户 ID 的简写，因为当前项目没有公开的用户资料表；不要直接向客户端开放 `auth.users`。

## 平台创建家庭权限（新增）

本版本将“平台创建家庭权限”与“家庭内部管理员”分开。新注册用户默认没有创建家庭权限；只有在 `user_platform_permissions` 中被平台方授予 `can_create_household = true` 的账号才能创建家庭。普通用户可以提交权限申请，申请记录写入 `admin_permission_requests`，但客户端不能批准或修改申请。

### 1. 执行数据库迁移

在 Supabase Dashboard → SQL Editor 中，运行 `supabase/household_invitation_and_rls.sql`。如果此前已运行过此文件，重新执行即可（本次新增表、申请 RPC 和创建权限检查均采用可重复执行写法）。

### 2. 指定第一个平台管理员

先让指定账号完成注册并验证邮箱，然后在 SQL Editor 执行（替换邮箱）：

```sql
insert into public.user_platform_permissions
  (user_id, can_create_household, granted_by, granted_at)
select id, true, id, now()
from auth.users
where lower(email) = lower('你的管理员邮箱')
on conflict (user_id) do update
set can_create_household = true,
    granted_by = excluded.granted_by,
    granted_at = now(),
    updated_at = now();
```

这里把该账号设为首个平台授权账号。此项目采用人工审核模式，不提供前端自助授权入口。

### 3. 查看待审核申请

```sql
select r.id, u.email, r.reason, r.status, r.created_at
from public.admin_permission_requests r
join auth.users u on u.id = r.user_id
where r.status = 'pending'
order by r.created_at asc;
```

### 4. 批准申请

将下面的申请 ID 替换为查询结果中的 `id`：

```sql
begin;

insert into public.user_platform_permissions
  (user_id, can_create_household, granted_by, granted_at)
select r.user_id, true, '<平台管理员的 auth.users.id>'::uuid, now()
from public.admin_permission_requests r
where r.id = '<申请记录 id>'::uuid
  and r.status = 'pending'
on conflict (user_id) do update
set can_create_household = true,
    granted_by = excluded.granted_by,
    granted_at = now(),
    updated_at = now();

update public.admin_permission_requests
set status = 'approved',
    reviewed_by = '<平台管理员的 auth.users.id>'::uuid,
    reviewed_at = now()
where id = '<申请记录 id>'::uuid
  and status = 'pending';

commit;
```

### 5. 拒绝申请

```sql
update public.admin_permission_requests
set status = 'rejected',
    reviewed_by = '<平台管理员的 auth.users.id>'::uuid,
    reviewed_at = now()
where id = '<申请记录 id>'::uuid
  and status = 'pending';
```

### 6. 撤销某个账号的创建权限

```sql
update public.user_platform_permissions
set can_create_household = false,
    updated_at = now()
where user_id = '<用户 auth.users.id>'::uuid;
```

注意：前端按钮隐藏只是界面控制。真正的安全限制位于 `public.create_household()` 数据库函数中；没有授权的账号即使直接调用 RPC，也会被拒绝。手动审核必须在 Supabase SQL Editor 中执行，不要把 `service_role` 或数据库密钥放入前端。

---

## 物品档案管理（本次新增）

本版本在家庭空间中增加了「物品清单 / 分类管理 / 操作记录」模块，并支持单件物品详情中的尺寸测量历史和照片管理。

### 新增能力

- **分类管理**：创建、编辑、删除家庭自定义分类，支持图标和分类物品数量。删除分类不会删除物品，物品会变为未分类。
- **物品档案**：新增、编辑、删除、搜索物品；字段包括名称、分类、品牌、型号、序列号、购买日期、价格、购买渠道、状态和备注。
- **尺寸测量历史**：每次测量新增一条记录，保留历史，不覆盖上次尺寸；支持长宽高和 mm/cm/m/in 单位及测量说明。
- **物品照片**：支持多张图片上传、预览和删除；单张最大 10 MB，使用私有 Supabase Storage bucket 和 1 小时签名 URL。
- **文件附件**：支持购买凭证、发票、说明书、保修文件等 PDF、图片、Word、Excel 文件上传、查看和删除；单个文件最大 20 MB。
- **操作记录**：数据库触发器自动记录分类、物品、尺寸和照片记录的新增、修改、删除。
- **家庭隔离**：业务表均包含 household_id，RLS 校验当前用户是否属于对应家庭；admin/editor 可写，viewer 只读。

### 数据库部署

1. 确认已经成功执行 `supabase/household_invitation_and_rls.sql`。
2. 在 Supabase Dashboard → SQL Editor → New query 中打开并完整执行 `supabase/household_items_management.sql`。
3. 执行完成后，在 Table Editor 检查以下表是否创建：
   - `item_categories`
   - `items`
   - `item_dimensions`
   - `item_photos`
   - `item_attachments`
   - `activity_logs`
4. 在 Storage 中确认私有 bucket `household-item-photos` 已创建。迁移 SQL 会自动创建并配置该 bucket。
5. 保留原 `.env.local`，然后运行 `npm install`、`npm run dev`。

### 重要说明

- 本次 SQL 是新增业务表迁移，不会删除家庭、用户或已有权限数据。
- 物品照片和购买凭证/发票/说明书等附件分别保存在私有 Storage bucket，不使用公开 URL；访问时由前端生成短时签名 URL。
- 尺寸历史采用追加式记录。前端提供新增测量记录，不会覆盖旧记录。
- 删除物品会级联删除其尺寸历史和照片元数据；前端会先尝试删除 Storage 中的照片对象。
- `activity_logs` 由数据库触发器写入，客户端只有读取权限，不能自行伪造日志。
- 目前未连接真实 Supabase 项目进行端到端测试。执行 SQL 前建议先备份；首次部署后请用两个不同家庭账号验证跨家庭读取、写入均被 RLS 拒绝。
