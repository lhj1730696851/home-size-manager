import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  Home,
  LogOut,
  Plus,
  Users,
  Mail,
  Lock,
  LoaderCircle,
  Ruler,
  KeyRound,
  Copy,
  ArrowLeft,
  ShieldCheck,
  UserMinus,
  RefreshCw,
  Package,
  Settings,
  ChevronRight
} from 'lucide-react';
import { supabase, configured } from './supabase';
import ItemsManager from './ItemsManager';

type Role = 'admin' | 'editor' | 'viewer';
type Membership = { household_id: string; role: Role };
type Household = { id: string; name: string; created_at: string; created_by: string; role: Role };
type Member = { household_id: string; user_id: string; role: Role; created_at?: string };
function messageOf(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object') {
    const value = e as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };
    const parts = [typeof value.message === 'string' ? value.message : '', typeof value.details === 'string' ? value.details : '', typeof value.hint === 'string' ? `提示：${value.hint}` : '', typeof value.code === 'string' ? `错误代码：${value.code}` : ''].filter(Boolean);
    if (parts.length) return parts.join('；');
  }
  if (e instanceof Error) return e.message;
  return `未知错误：${JSON.stringify(e)}`;
}

export default function App() {
  const [session,setSession] = useState<Session|null>(null);
  const [loading,setLoading] = useState(true);
  const [mode,setMode] = useState<'login'|'signup'>('login');
  const [email,setEmail] = useState('');
  const [password,setPassword] = useState('');
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');
  const [households,setHouseholds] = useState<Household[]>([]);
  const [householdName,setHouseholdName] = useState('');
  const [creating,setCreating] = useState(false);
  const createLock = useRef(false);
  const [fetching,setFetching] = useState(false);
  const [joinCode,setJoinCode] = useState('');
  const [joining,setJoining] = useState(false);
  const [activeHousehold,setActiveHousehold] = useState<Household|null>(null);
  const [householdView, setHouseholdView] = useState<'items' | 'management'>('items');
  const [members,setMembers] = useState<Member[]>([]);
  const [membersLoading,setMembersLoading] = useState(false);
  const [inviteCode,setInviteCode] = useState('');
  const [inviteBusy,setInviteBusy] = useState(false);
  const [removeBusy,setRemoveBusy] = useState<string|null>(null);
  const [canCreateHousehold,setCanCreateHousehold] = useState(false);
  const [permissionLoading,setPermissionLoading] = useState(false);
  const [requestReason,setRequestReason] = useState('');
  const [requestStatus,setRequestStatus] = useState<'none'|'pending'|'approved'|'rejected'>('none');
  const [requestBusy,setRequestBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    supabase.auth.getSession().then(({data}) => { if(alive){setSession(data.session);setLoading(false);} });
    const {data:{subscription}} = supabase.auth.onAuthStateChange((_event,s) => {
      setSession(s); setError(''); setMessage(''); setActiveHousehold(null); setInviteCode('');
    });
    return () => {alive=false;subscription.unsubscribe();};
  }, []);
  useEffect(() => { if(session?.user) { void loadHouseholds(); void loadPlatformPermission(); } else { setHouseholds([]); setCanCreateHousehold(false); setRequestStatus('none'); } }, [session?.user.id]);

  async function loadPlatformPermission() {
    if (!session?.user.id) return;
    setPermissionLoading(true);
    try {
      const [{data:permission,error:permissionError},{data:request,error:requestError}] = await Promise.all([
        supabase.from('user_platform_permissions').select('can_create_household').eq('user_id',session.user.id).maybeSingle(),
        supabase.from('admin_permission_requests').select('status').eq('user_id',session.user.id).order('created_at',{ascending:false}).limit(1).maybeSingle()
      ]);
      if (permissionError) throw permissionError;
      if (requestError) throw requestError;
      setCanCreateHousehold(permission?.can_create_household === true);
      setRequestStatus((request?.status as 'pending'|'approved'|'rejected'|undefined) || 'none');
    } catch(e) { setError(messageOf(e)); }
    finally { setPermissionLoading(false); }
  }

  async function submitPermissionRequest(e: FormEvent) {
    e.preventDefault();
    if (requestBusy || canCreateHousehold) return;
    setRequestBusy(true); setError(''); setMessage('');
    try {
      const {error:err} = await supabase.rpc('submit_admin_permission_request',{p_reason:requestReason.trim()});
      if (err) throw err;
      setRequestReason(''); setRequestStatus('pending');
      setMessage('权限申请已提交，请等待平台管理员审核。');
    } catch(e) { setError(messageOf(e)); }
    finally { setRequestBusy(false); }
  }

  async function loadHouseholds(silent = false): Promise<boolean> {
    const userId = session?.user.id;
    if (!userId) return false;
    setFetching(true);
    if (!silent) setError('');
    try {
      // 只读取当前登录用户自己的成员关系，避免其他成员的 role 覆盖本人角色
      const { data: membersData, error: memberError } = await supabase
        .from('household_members')
        .select('household_id,role')
        .eq('user_id', userId);
      if (memberError) throw memberError;

      const rows = (membersData || []) as Membership[];
      if (!rows.length) {
        setHouseholds([]);
        return true;
      }

      const householdIds = [...new Set(rows.map(item => item.household_id))];
      const { data: homes, error: householdError } = await supabase
        .from('households')
        .select('id,name,created_at,created_by')
        .in('id', householdIds)
        .order('created_at', { ascending: false });
      if (householdError) throw householdError;

      const roles = new Map(rows.map(item => [item.household_id, item.role]));
      setHouseholds((homes || []).map(home => ({
        ...home,
        role: roles.get(home.id) || 'viewer'
      })));
      return true;
    } catch (e) {
      if (!silent) setError(messageOf(e));
      return false;
    } finally {
      setFetching(false);
    }
  }

  
  async function loadMembers(household: Household): Promise<Member[] | null> {
    setMembersLoading(true);
    setError('');
    try {
      const { data, error: memberError } = await supabase
        .from('household_members')
        .select('household_id,user_id,role')
        .eq('household_id', household.id);

      if (memberError) throw memberError;

      const rows = (data || []) as Member[];
      setMembers(rows);
      return rows;
    } catch (e) {
      setError(messageOf(e));
      return null;
    } finally {
      setMembersLoading(false);
    }
  }

  async function refreshMembers() {
    if (!activeHousehold || !session?.user.id) return;
    const rows = await loadMembers(activeHousehold);
    if (!rows) return;

    const currentMember = rows.find(member => member.user_id === session.user.id);
    if (!currentMember) {
      setActiveHousehold(null);
      setError('当前账号已不属于此家庭，已返回家庭列表。');
      await loadHouseholds(true);
      return;
    }

    setActiveHousehold(current => current
      ? { ...current, role: currentMember.role }
      : current
    );
  }


  async function handleAuth(e:FormEvent) {
    e.preventDefault();setBusy(true);setError('');setMessage('');
    try {
      if(mode==='signup') {
        const {data,error:err} = await supabase.auth.signUp({email:email.trim(),password,options:{emailRedirectTo:window.location.origin}});
        if(err) throw err;
        if(data.session) setMessage('注册成功，已自动登录。');
        else {setMessage('注册申请已提交！请检查邮箱并点击验证链接，验证完成后返回此页面登录。');setMode('login');}
      } else {
        const {error:err} = await supabase.auth.signInWithPassword({email:email.trim(),password});
        if(err) throw err;
        setMessage('登录成功。');
      }
    } catch(e) {setError(messageOf(e));}
    finally {setBusy(false);}
  }

  async function createHousehold(e:FormEvent) {
    e.preventDefault(); const name = householdName.trim();
    if (!name || createLock.current) return;
    const duplicated = households.some(h => h.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase());
    if (duplicated) {setError(`家庭名称“${name}”已存在，请更换一个名称。`);setMessage('');return;}
    createLock.current = true; setCreating(true);setError('');setMessage('');
    try {
      const {data:householdId,error:err} = await supabase.rpc('create_household',{p_name:name});
      if(err) throw err;
      if (!householdId) throw new Error('服务器未返回新家庭 ID。');
      setHouseholdName(''); setMessage('家庭空间创建成功！你已自动成为管理员。');
      await loadHouseholds(true);
    } catch(e) {setError(messageOf(e));await loadHouseholds(true);}
    finally {createLock.current = false;setCreating(false);}
  }

  async function joinHousehold(e:FormEvent) {
    e.preventDefault(); const code = joinCode.trim().toUpperCase();
    if(!code || joining) return;
    setJoining(true);setError('');setMessage('');
    try {
      const {data:householdId,error:err} = await supabase.rpc('join_household_by_code',{p_code:code});
      if(err) throw err;
      setJoinCode(''); await loadHouseholds(true);
      const {data:home} = await supabase.from('households').select('id,name,created_at,created_by').eq('id',householdId).single();
      setMessage(home ? `已成功加入家庭“${home.name}”。` : '已成功加入家庭空间。');
    } catch(e) {setError(messageOf(e));}
    finally {setJoining(false);}
  }

  async function generateInvite() {
    if(!activeHousehold || activeHousehold.role !== 'admin' || inviteBusy) return;
    setInviteBusy(true);setError('');setInviteCode('');
    try {
      const {data,error:err} = await supabase.rpc('create_household_invite',{p_household_id:activeHousehold.id});
      if(err) throw err;
      if(!data) throw new Error('服务器没有返回邀请码。');
      setInviteCode(String(data));
    } catch(e) {setError(messageOf(e));}
    finally {setInviteBusy(false);}
  }

  async function copyInvite() {
    if(!inviteCode) return;
    try { await navigator.clipboard.writeText(inviteCode); setMessage('邀请码已复制，可发送给家人。'); }
    catch { setError('复制失败，请手动选中并复制邀请码。'); }
  }

  async function removeMember(member: Member) {
    if(!activeHousehold || activeHousehold.role !== 'admin' || removeBusy) return;
    if(member.role === 'admin') {setError('不能移除家庭管理员。');return;}
    if(!window.confirm('确定将该成员移出当前家庭吗？')) return;
    setRemoveBusy(member.user_id);setError('');
    try {
      const {error:err} = await supabase.rpc('remove_household_member',{p_household_id:activeHousehold.id,p_user_id:member.user_id});
      if(err) throw err;
      setMembers(current=>current.filter(m=>m.user_id!==member.user_id));setMessage('已移除该家庭成员。');
    } catch(e) {setError(messageOf(e));}
    finally {setRemoveBusy(null);}
  }

  async function openHousehold(h: Household) {
    if (!session?.user.id) return;
    setInviteCode('');
    setMessage('');
    setError('');

    const rows = await loadMembers(h);
    if (!rows) return;

    // 以当前登录用户在 household_members 中的真实角色为准
    const currentMember = rows.find(member => member.user_id === session.user.id);
    if (!currentMember) {
      setError('无法确认当前账号的家庭成员身份，请刷新家庭列表。');
      return;
    }

    setActiveHousehold({ ...h, role: currentMember.role });
    setHouseholdView('items');
  }
  async function signOut() {
    const {error:err} = await supabase.auth.signOut();
    if(err) setError(messageOf(err)); else {setActiveHousehold(null);setMessage('已退出登录。');}
  }

  if(!configured) return <main className="shell"><section className="panel setup"><Brand/><h1>连接 Supabase</h1><p>请在项目根目录创建 .env.local，填写 Project URL 和 Publishable key，然后重新启动开发服务器。</p><pre>VITE_SUPABASE_URL=https://你的项目.supabase.co{"\n"}VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_你的密钥</pre><p className="muted">不要在前端填写 Secret key、service_role key 或数据库密码。</p></section></main>;
  if(loading) return <main className="loading"><LoaderCircle className="spin"/>正在加载…</main>;

  return <main className="shell">
    <header className="header"><Brand/>{session&&<button className="icon-btn" onClick={signOut} aria-label="退出登录"><LogOut size={19}/></button>}</header>
    {!session ? <section className="panel auth">
      <div className="hero-icon"><Ruler/></div><p className="eyebrow">HOME SIZE MANAGER</p>
      <h1>{mode==='login'?'欢迎回来':'创建你的账号'}</h1><p className="muted">登录后管理和查看家庭物品尺寸。</p>
      <div className="tabs"><button className={mode==='login'?'selected':''} onClick={()=>{setMode('login');setError('');setMessage('');}}>登录</button><button className={mode==='signup'?'selected':''} onClick={()=>{setMode('signup');setError('');setMessage('');}}>注册</button></div>
      <form onSubmit={handleAuth} className="form">
        <label>邮箱地址<div className="input"><Mail size={17}/><input type="email" autoComplete="email" required value={email} onChange={e=>setEmail(e.target.value)} placeholder="name@example.com"/></div></label>
        <label>密码<div className="input"><Lock size={17}/><input type="password" autoComplete={mode==='login'?'current-password':'new-password'} minLength={6} required value={password} onChange={e=>setPassword(e.target.value)} placeholder="至少 6 位字符"/></div></label>
        <button className="primary" disabled={busy}>{busy&&<LoaderCircle className="spin" size={17}/ >}{mode==='login'?'登录':'注册账号'}</button>
      </form>
      <p className="switch">{mode==='login'?'还没有账号？':'已经有账号？'} <button onClick={()=>{setMode(mode==='login'?'signup':'login');setError('');setMessage('');}}>{mode==='login'?'立即注册':'返回登录'}</button></p>
      <Notice error={error} message={message}/><p className="footnote">注册后请按邮件提示完成邮箱验证。</p>
    </section> : <section className="dashboard">
      
{activeHousehold ? <>
  <button
    className="back-btn"
    onClick={() => {
      setActiveHousehold(null);
      setHouseholdView('items');
      setInviteCode('');
      setError('');
      setMessage('');
    }}
  >
    <ArrowLeft size={16} />
    返回家庭列表
  </button>

  {/* 家庭空间头部 */}
  <section className="workspace-header">
    <div className="workspace-heading">
      <div className="workspace-icon">
        <Home size={23} />
      </div>

      <div>
        <p className="eyebrow">HOUSEHOLD SPACE</p>
        <h1>{activeHousehold.name}</h1>
        <p className="muted">
          {activeHousehold.role === 'admin'
            ? '你是此家庭的管理员'
            : activeHousehold.role === 'editor'
              ? '你是此家庭的编辑成员'
              : '你是此家庭的查看成员'}
        </p>
      </div>
    </div>

    <div className="workspace-meta">
      <span className="workspace-role">
        <ShieldCheck size={15} />
        {activeHousehold.role === 'admin'
          ? '管理员'
          : activeHousehold.role === 'editor'
            ? '编辑成员'
            : '查看成员'}
      </span>
    </div>
  </section>

  <Notice error={error} message={message} />

  {/* 工作区导航 */}
  <nav className="workspace-nav">
    <button
      className={householdView === 'items' ? 'active' : ''}
      onClick={() => {
        setHouseholdView('items');
        setError('');
        setMessage('');
      }}
    >
      <Package size={17} />
      <span>物品档案</span>
    </button>

    <button
      className={householdView === 'management' ? 'active' : ''}
      onClick={() => {
        setHouseholdView('management');
        setError('');
        setMessage('');
      }}
    >
      <Settings size={17} />
      <span>家庭管理</span>
    </button>
  </nav>

  {/* 物品档案工作区 */}
  {householdView === 'items' && (
    <section className="workspace-content">
      <ItemsManager
        householdId={activeHousehold.id}
        canEdit={
          activeHousehold.role === 'admin' ||
          activeHousehold.role === 'editor'
        }
      />
    </section>
  )}

  {/* 家庭管理工作区 */}
  {householdView === 'management' && (
    <section className="management-workspace">

      {/* 成员管理 */}
      <section className="management-card">
        <div className="management-card-header">
          <div>
            <p className="eyebrow">MEMBERS</p>
            <h2>家庭成员</h2>
            <p className="muted">
              查看当前家庭成员及其角色。
            </p>
          </div>

          <button
            className="secondary refresh-action"
            onClick={() => void refreshMembers()}
            disabled={membersLoading}
          >
            {membersLoading
              ? <LoaderCircle className="spin" size={16} />
              : <RefreshCw size={16} />}
            刷新
          </button>
        </div>

        <div className="member-count">
          <Users size={17} />
          <strong>{members.length}</strong>
          <span>位家庭成员</span>
        </div>

        {membersLoading ? (
          <div className="empty">
            <LoaderCircle className="spin" />
            正在读取成员…
          </div>
        ) : members.length === 0 ? (
          <div className="empty">
            暂无成员信息
          </div>
        ) : (
          <div className="member-list">
            {members.map(m => (
              <div className="member-row" key={m.user_id}>
                <div className="member-avatar">
                  <Users size={17} />
                </div>

                <div className="member-info">
                  <strong>
                    {m.user_id === session.user.id
                      ? '我'
                      : `成员 ${m.user_id.slice(0, 8)}`}
                  </strong>
                  <small>{m.user_id}</small>
                </div>

                <span
                  className={
                    m.role === 'admin'
                      ? 'role-admin'
                      : 'role-member'
                  }
                >
                  {m.role === 'admin'
                    ? '管理员'
                    : m.role === 'editor'
                      ? '编辑成员'
                      : '查看成员'}
                </span>

                {activeHousehold.role === 'admin' &&
                  m.role !== 'admin' && (
                    <button
                      className="remove-btn"
                      title="移除成员"
                      onClick={() => void removeMember(m)}
                      disabled={removeBusy === m.user_id}
                    >
                      {removeBusy === m.user_id
                        ? <LoaderCircle className="spin" size={16} />
                        : <UserMinus size={16} />}
                    </button>
                  )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 邀请管理 */}
      {activeHousehold.role === 'admin' ? (
        <section className="management-card invite-management-card">
          <div className="management-card-header">
            <div>
              <p className="eyebrow">INVITATION</p>
              <h2>邀请家庭成员</h2>
              <p className="muted">
                生成一次性邀请码，邀请家人加入当前家庭。
              </p>
            </div>

            <div className="management-icon">
              <KeyRound size={21} />
            </div>
          </div>

          <button
            className="primary"
            onClick={() => void generateInvite()}
            disabled={inviteBusy}
          >
            {inviteBusy
              ? <LoaderCircle className="spin" />
              : <Plus />}
            {inviteBusy ? '正在生成…' : '生成邀请码'}
          </button>

          {inviteCode && (
            <div className="invite-result">
              <span>
                家庭邀请码 · 7 天有效 · 仅可使用一次
              </span>

              <div className="invite-code-row">
                <code>{inviteCode}</code>

                <button
                  className="copy-btn"
                  onClick={() => void copyInvite()}
                >
                  <Copy size={16} />
                  复制邀请码
                </button>
              </div>
            </div>
          )}
        </section>
      ) : (
        <div className="member-tip">
          <ShieldCheck size={18} />
          你可以使用家庭业务功能，但不能邀请或移除成员，也不能修改家庭设置。
        </div>
      )}

      <p className="footnote">
        家庭成员和邀请码的操作仍由 Supabase 权限函数控制。
      </p>
    </section>
  )}
</> : <>

        <div className="dash-head"><div><p className="eyebrow">YOUR HOME</p><h1>我的家庭空间</h1><p className="muted">{session.user.email}</p></div><div className="avatar"><Users/></div></div>
        <Notice error={error} message={message}/>
        {permissionLoading ? <div className="empty"><LoaderCircle className="spin"/>正在读取平台权限…</div> : canCreateHousehold ? <form className="create-panel" onSubmit={createHousehold}>
          <div className="create-title"><span className="create-icon"><Home/></span><div><h2>创建家庭空间</h2><p>当前账号已获得平台授权，可以创建家庭空间。</p></div></div>
          <label>家庭名称<input required maxLength={60} value={householdName} onChange={e=>setHouseholdName(e.target.value)} placeholder="例如：我们的家"/></label>
          <button className="primary" type="submit" disabled={creating||!householdName.trim()}>{creating?<LoaderCircle className="spin"/>:<Plus/>}{creating?'正在创建…':'创建家庭'}</button>
        </form> : <form className="create-panel" onSubmit={submitPermissionRequest}>
          <div className="create-title"><span className="create-icon"><ShieldCheck/></span><div><h2>申请创建家庭权限</h2><p>新账号默认不能创建家庭空间，需要平台管理员审核授权。</p></div></div>
          {requestStatus==='pending' ? <div className="permission-state">申请已提交，当前状态：<strong>待审核</strong>。审核通过后刷新页面即可创建家庭空间。</div> : <>
            {requestStatus==='rejected' && <div className="permission-state rejected">上一次申请未通过。你可以补充理由后重新申请。</div>}
            <label>申请理由<textarea required minLength={5} maxLength={500} value={requestReason} onChange={e=>setRequestReason(e.target.value)} placeholder="请说明创建家庭空间的用途（5–500 字）" rows={3}/></label>
            <button className="primary" type="submit" disabled={requestBusy||requestReason.trim().length<5}>{requestBusy?<LoaderCircle className="spin"/>:<ShieldCheck/>}{requestBusy?'正在提交…':'提交权限申请'}</button>
          </>}
          <button className="link-btn" type="button" onClick={()=>void loadPlatformPermission()} disabled={permissionLoading}><RefreshCw size={14}/>刷新审核状态</button>
        </form>}
        <form className="join-panel" onSubmit={joinHousehold}><div className="invite-heading"><div className="create-icon"><KeyRound/></div><div><h2>通过邀请码加入家庭</h2><p>输入管理员分享给你的 12 位邀请码。</p></div></div><label>家庭邀请码<input required maxLength={12} value={joinCode} onChange={e=>setJoinCode(e.target.value.toUpperCase().replace(/[^A-F0-9]/g,''))} placeholder="例如：A1B2C3D4E5F6"/></label><button className="secondary" type="submit" disabled={joining||joinCode.length!==12}>{joining?<LoaderCircle className="spin"/>:<Users/>}{joining?'正在加入…':'加入家庭'}</button></form>
        <div className="section-title"><h2>已加入的家庭</h2><button className="link-btn" onClick={()=>void loadHouseholds()} disabled={fetching}><RefreshCw size={14}/>刷新</button></div>
        {fetching?<div className="empty"><LoaderCircle className="spin"/>正在读取家庭空间…</div>:households.length===0?<div className="empty"><Home size={28}/><strong>还没有家庭空间</strong><span>创建一个家庭空间，或输入家人分享的邀请码加入。</span></div>:<div className="homes">{households.map(h=><article className="home-card" key={h.id}><span className="home-icon"><Home/></span><div><strong>{h.name}</strong><small>角色：{h.role==='admin'?'管理员':'普通成员'}</small></div><button className="open-home-btn" onClick={()=>void openHousehold(h)}>进入空间</button></article>)}</div>}
        <p className="footnote">家庭空间相互隔离。普通成员可加入家庭；创建新家庭需要单独获得平台授权。</p>
      </>}
    </section>}
    <footer>家居尺寸管家 · 让每一件物品都有尺寸档案</footer>
  </main>;
}
function Brand(){return <div className="brand"><span><Home size={18}/></span>家居尺寸管家</div>}
function Notice({error,message}:{error:string;message:string}){if(!error&&!message)return null;return <div className={error?'notice error':'notice success'}>{error||message}</div>}
