import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { supabase } from './supabase';
import {
  Plus,
  Search,
  Package,
  Folder,
  Ruler,
  Camera,
  History,
  Pencil,
  Trash2,
  X,
  Upload,
  LoaderCircle,
  Image as ImageIcon,
  RefreshCw,
  ChevronRight
} from 'lucide-react';

type Category = { id: string; name: string; icon: string; sort_order: number };
type Item = { id: string; household_id: string; category_id: string | null; name: string; brand: string | null; model: string | null; serial_number: string | null; purchase_date: string | null; purchase_price: number | null; purchase_place: string | null; status: string; description: string | null; updated_at: string };
type Dimension = { id: string; length: number | null; width: number | null; height: number | null; unit: string; measured_at: string; note: string | null; measured_by: string };
type Photo = { id: string; storage_path: string; file_name: string; caption: string | null; created_at: string; url?: string };
type Attachment = { id: string; storage_path: string; file_name: string; content_type: string; attachment_type: string; created_at: string; url?: string };
type Log = { id: number; actor_id: string | null; entity_type: string; action: string; summary: string; created_at: string };
type Props = { householdId: string; canEdit: boolean };
const BUCKET = 'household-item-photos';
const FILE_BUCKET = 'household-item-files';
const emptyForm = { name: '', category_id: '', brand: '', model: '', serial_number: '', purchase_date: '', purchase_price: '', purchase_place: '', status: '使用中', description: '' };
function errText(e: unknown) { return e instanceof Error ? e.message : (e as { message?: string })?.message || '操作失败，请稍后重试。'; }
function dateText(v: string) { return new Date(v).toLocaleString('zh-CN', { hour12: false }); }

export default function ItemsManager({ householdId, canEdit }: Props) {
  const [tab, setTab] = useState<'items'|'categories'|'logs'>('items');
  const [categories, setCategories] = useState<Category[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [logs, setLogs] = useState<Log[]>([]);
  const [selected, setSelected] = useState<Item|null>(null);
  const [dimensions, setDimensions] = useState<Dimension[]>([]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [categoryName, setCategoryName] = useState('');
  const [categoryIcon, setCategoryIcon] = useState('📦');
  const [editingCategory, setEditingCategory] = useState<string|null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<string|null>(null);
  const [form, setForm] = useState(emptyForm);
  const [dimensionForm, setDimensionForm] = useState({ length: '', width: '', height: '', unit: 'cm', note: '' });
  const [attachmentType, setAttachmentType] = useState('其他');

  const loadBase = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [c, i, l] = await Promise.all([
        supabase.from('item_categories').select('id,name,icon,sort_order').eq('household_id', householdId).order('sort_order').order('name'),
        supabase.from('items').select('*').eq('household_id', householdId).order('updated_at', { ascending: false }),
        supabase.from('activity_logs').select('id,actor_id,entity_type,action,summary,created_at').eq('household_id', householdId).order('created_at', { ascending: false }).limit(100)
      ]);
      if (c.error) throw c.error; if (i.error) throw i.error; if (l.error) throw l.error;
      setCategories((c.data || []) as Category[]); setItems((i.data || []) as Item[]); setLogs((l.data || []) as Log[]);
    } catch (e) { setError(errText(e)); }
    finally { setLoading(false); }
  }, [householdId]);

  useEffect(() => { void loadBase(); }, [loadBase]);

  async function loadItemDetail(item: Item) {
    setSelected(item); setError(''); setNotice('');
    try {
      const [d, p, a] = await Promise.all([
        supabase.from('item_dimensions').select('*').eq('household_id', householdId).eq('item_id', item.id).order('measured_at', { ascending: false }),
        supabase.from('item_photos').select('*').eq('household_id', householdId).eq('item_id', item.id).order('created_at', { ascending: false }),
        supabase.from('item_attachments').select('*').eq('household_id', householdId).eq('item_id', item.id).order('created_at', { ascending: false })
      ]);
      if (d.error) throw d.error; if (p.error) throw p.error; if (a.error) throw a.error;
      setDimensions((d.data || []) as Dimension[]);
      const photoRows = (p.data || []) as Photo[];
      const withUrls = await Promise.all(photoRows.map(async photo => {
        const { data, error: urlError } = await supabase.storage.from(BUCKET).createSignedUrl(photo.storage_path, 3600);
        return { ...photo, url: urlError ? undefined : data?.signedUrl };
      }));
      setPhotos(withUrls);
      const attachmentRows = (a.data || []) as Attachment[];
      const attachmentsWithUrls = await Promise.all(attachmentRows.map(async file => {
        const { data, error: urlError } = await supabase.storage.from(FILE_BUCKET).createSignedUrl(file.storage_path, 3600);
        return { ...file, url: urlError ? undefined : data?.signedUrl };
      }));
      setAttachments(attachmentsWithUrls);
    } catch (e) { setError(errText(e)); }
  }

  function startNewItem() { setEditingItem(null); setForm(emptyForm); setFormOpen(true); setError(''); }
  function startEditItem(item: Item) {
    setEditingItem(item.id);
    setForm({ name:item.name, category_id:item.category_id || '', brand:item.brand || '', model:item.model || '', serial_number:item.serial_number || '', purchase_date:item.purchase_date || '', purchase_price:item.purchase_price == null ? '' : String(item.purchase_price), purchase_place:item.purchase_place || '', status:item.status, description:item.description || '' });
    setFormOpen(true); setError('');
  }

  async function saveItem(e: FormEvent) {
    e.preventDefault(); if (!canEdit || busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const payload = { household_id: householdId, category_id: form.category_id || null, name: form.name.trim(), brand: form.brand.trim() || null, model: form.model.trim() || null, serial_number: form.serial_number.trim() || null, purchase_date: form.purchase_date || null, purchase_price: form.purchase_price === '' ? null : Number(form.purchase_price), purchase_place: form.purchase_place.trim() || null, status: form.status, description: form.description.trim() || null };
      if (editingItem) {
        const { error: e1 } = await supabase.from('items').update(payload).eq('household_id', householdId).eq('id', editingItem); if (e1) throw e1;
      } else {
        const { error: e1 } = await supabase.from('items').insert(payload); if (e1) throw e1;
      }
      setFormOpen(false); setNotice(editingItem ? '物品信息已更新。' : '物品已添加。'); await loadBase();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  }

  async function deleteItem(item: Item) {
    if (!canEdit || !window.confirm(`确定删除物品“${item.name}”及其尺寸历史和图片记录吗？`)) return;
    setBusy(true); setError('');
    try {
      const [photoResult, attachmentResult] = await Promise.all([
        supabase.from('item_photos').select('storage_path').eq('household_id', householdId).eq('item_id', item.id),
        supabase.from('item_attachments').select('storage_path').eq('household_id', householdId).eq('item_id', item.id)
      ]);
      if (photoResult.error) throw photoResult.error; if (attachmentResult.error) throw attachmentResult.error;
      const photoPaths = (photoResult.data || []).map(x => x.storage_path);
      const attachmentPaths = (attachmentResult.data || []).map(x => x.storage_path);
      if (photoPaths.length) { const { error: storageErr } = await supabase.storage.from(BUCKET).remove(photoPaths); if (storageErr) throw storageErr; }
      if (attachmentPaths.length) { const { error: storageErr } = await supabase.storage.from(FILE_BUCKET).remove(attachmentPaths); if (storageErr) throw storageErr; }
      const { error: delErr } = await supabase.from('items').delete().eq('household_id', householdId).eq('id', item.id); if (delErr) throw delErr;
      if (selected?.id === item.id) setSelected(null);
      setNotice('物品及其关联记录已删除。'); await loadBase();
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  }

  async function saveCategory(e: FormEvent) {
    e.preventDefault(); if (!canEdit || busy || !categoryName.trim()) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const payload = { household_id: householdId, name: categoryName.trim(), icon: categoryIcon };
      const result = editingCategory
        ? await supabase.from('item_categories').update({ name: payload.name, icon: payload.icon }).eq('household_id', householdId).eq('id', editingCategory)
        : await supabase.from('item_categories').insert(payload);
      if (result.error) throw result.error;
      setCategoryName(''); setCategoryIcon('📦'); setEditingCategory(null); await loadBase(); setNotice('分类已保存。');
    } catch (e) { setError(errText(e)); }
    finally { setBusy(false); }
  }

  async function deleteCategory(category: Category) {
    if (!canEdit || !window.confirm(`确定删除分类“${category.name}”吗？该分类下的物品会保留，但变为未分类。`)) return;
    setBusy(true); setError('');
    try { const { error: e } = await supabase.from('item_categories').delete().eq('household_id', householdId).eq('id', category.id); if (e) throw e; await loadBase(); setNotice('分类已删除。'); }
    catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }

  async function addDimension(e: FormEvent) {
    e.preventDefault(); if (!selected || !canEdit || busy) return;
    if (![dimensionForm.length, dimensionForm.width, dimensionForm.height].some(v => v.trim() !== '')) { setError('长、宽、高至少填写一项。'); return; }
    setBusy(true); setError('');
    try {
      const { error: e1 } = await supabase.from('item_dimensions').insert({ household_id: householdId, item_id: selected.id, length: dimensionForm.length === '' ? null : Number(dimensionForm.length), width: dimensionForm.width === '' ? null : Number(dimensionForm.width), height: dimensionForm.height === '' ? null : Number(dimensionForm.height), unit: dimensionForm.unit, note: dimensionForm.note.trim() || null });
      if (e1) throw e1;
      setDimensionForm({ length:'', width:'', height:'', unit:'cm', note:'' }); await loadItemDetail(selected); await loadBase(); setNotice('新的尺寸测量记录已保存，历史记录不会被覆盖。');
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }

  async function uploadPhotos(files: FileList | null) {
    if (!selected || !canEdit || !files?.length) return;
    setBusy(true); setError(''); setNotice('');
    try {
      for (const file of Array.from(files)) {
        if (!file.type.startsWith('image/')) throw new Error(`${file.name} 不是图片文件。`);
        if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name} 超过 10 MB 限制。`);
        const safeName = file.name.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
        const path = `${householdId}/${selected.id}/${crypto.randomUUID()}-${safeName}`;
        const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
        if (uploadError) throw uploadError;
        const { error: insertError } = await supabase.from('item_photos').insert({ household_id: householdId, item_id: selected.id, storage_path: path, file_name: file.name, content_type: file.type, file_size: file.size });
        if (insertError) { await supabase.storage.from(BUCKET).remove([path]); throw insertError; }
      }
      await loadItemDetail(selected); await loadBase(); setNotice('图片上传成功。');
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }

  async function deletePhoto(photo: Photo) {
    if (!canEdit || !window.confirm('确定删除这张物品照片吗？')) return;
    setBusy(true); setError('');
    try {
      const { error: storageErr } = await supabase.storage.from(BUCKET).remove([photo.storage_path]); if (storageErr) throw storageErr;
      const { error: rowErr } = await supabase.from('item_photos').delete().eq('household_id', householdId).eq('id', photo.id); if (rowErr) throw rowErr;
      if (selected) await loadItemDetail(selected); await loadBase();
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }

  async function uploadAttachments(files: FileList | null, attachmentType: string) {
    if (!selected || !canEdit || !files?.length) return;
    setBusy(true); setError(''); setNotice('');
    try {
      for (const file of Array.from(files)) {
        const allowed = ['application/pdf','image/jpeg','image/png','image/webp','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'];
        if (!allowed.includes(file.type)) throw new Error(`${file.name} 格式暂不支持，请上传 PDF、图片、Word 或 Excel 文件。`);
        if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} 超过 20 MB 限制。`);
        const safeName = file.name.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
        const path = `${householdId}/${selected.id}/${crypto.randomUUID()}-${safeName}`;
        const { error: uploadError } = await supabase.storage.from(FILE_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
        if (uploadError) throw uploadError;
        const { error: insertError } = await supabase.from('item_attachments').insert({ household_id: householdId, item_id: selected.id, storage_path: path, file_name: file.name, content_type: file.type, file_size: file.size, attachment_type: attachmentType });
        if (insertError) { await supabase.storage.from(FILE_BUCKET).remove([path]); throw insertError; }
      }
      await loadItemDetail(selected); await loadBase(); setNotice('附件上传成功。');
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }

  async function deleteAttachment(file: Attachment) {
    if (!canEdit || !window.confirm(`确定删除附件“${file.file_name}”吗？`)) return;
    setBusy(true); setError('');
    try {
      const { error: storageErr } = await supabase.storage.from(FILE_BUCKET).remove([file.storage_path]); if (storageErr) throw storageErr;
      const { error: rowErr } = await supabase.from('item_attachments').delete().eq('household_id', householdId).eq('id', file.id); if (rowErr) throw rowErr;
      if (selected) await loadItemDetail(selected); await loadBase();
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }

  const filtered = useMemo(() => {
  const q = query.trim().toLowerCase();

  return items.filter(item => {
    const matchesQuery =
      !q ||
      [item.name, item.brand, item.model, item.serial_number]
        .some(v => (v || '').toLowerCase().includes(q));

    const matchesCategory =
      selectedCategory === 'all' ||
      item.category_id === selectedCategory;

    return matchesQuery && matchesCategory;
  });
}, [items, query, selectedCategory]);

const dimensionCount = dimensions.length;

const activeItemCount = items.filter(
  item => item.status === '使用中'
).length;
  const categoryLabel = (id: string|null) => categories.find(c => c.id === id)?.name || '未分类';

  return <section className="items-manager">
    
<div className="inventory-header">
  <div className="inventory-header-main">
    <div>
      <p className="eyebrow">HOUSEHOLD INVENTORY</p>
      <h2>物品档案</h2>
      <p className="muted">
        记录家庭物品信息、尺寸变化和相关资料。
      </p>
    </div>

    <button
      className="secondary compact"
      onClick={() => void loadBase()}
      disabled={loading}
    >
      {loading
        ? <LoaderCircle className="spin" size={15} />
        : <RefreshCw size={15} />}
      刷新
    </button>
  </div>

  <div className="inventory-stats">
    <div className="inventory-stat">
      <span className="inventory-stat-icon">
        <Package size={18} />
      </span>
      <div>
        <strong>{items.length}</strong>
        <small>全部物品</small>
      </div>
    </div>

    <div className="inventory-stat">
      <span className="inventory-stat-icon">
        <Folder size={18} />
      </span>
      <div>
        <strong>{categories.length}</strong>
        <small>物品分类</small>
      </div>
    </div>

    <div className="inventory-stat">
      <span className="inventory-stat-icon">
        <Ruler size={18} />
      </span>
      <div>
        <strong>{activeItemCount}</strong>
        <small>正在使用</small>
      </div>
    </div>
  </div>
</div>

    {(error || notice) && <div className={error?'notice error':'notice success'}>{error || notice}</div>}
    
<nav className="inventory-tabs">
  <button
    className={tab === 'items' ? 'active' : ''}
    onClick={() => {
      setTab('items');
      setSelected(null);
      setError('');
    }}
  >
    <Package size={17} />
    物品清单
    <span className="tab-count">{items.length}</span>
  </button>

  <button
    className={tab === 'categories' ? 'active' : ''}
    onClick={() => {
      setTab('categories');
      setSelected(null);
      setError('');
    }}
  >
    <Folder size={17} />
    分类管理
  </button>

  <button
    className={tab === 'logs' ? 'active' : ''}
    onClick={() => {
      setTab('logs');
      setSelected(null);
      setError('');
    }}
  >
    <History size={17} />
    操作记录
  </button>
</nav>

    {loading ? <div className="empty"><LoaderCircle className="spin"/>正在加载物品数据…</div> : <>
      {tab==='categories' && <div className="inventory-section">
        {canEdit && <form className="category-create" onSubmit={saveCategory}><h3>{editingCategory?'编辑分类':'新增分类'}</h3><div className="category-fields"><input aria-label="分类图标" value={categoryIcon} onChange={e=>setCategoryIcon(e.target.value)} maxLength={4}/><input required maxLength={40} value={categoryName} onChange={e=>setCategoryName(e.target.value)} placeholder="例如：家具、家电、数码产品"/><button className="primary compact" disabled={busy||!categoryName.trim()}>{busy?<LoaderCircle className="spin" size={15}/>:<Plus size={15}/>}保存</button>{editingCategory&&<button type="button" className="secondary compact" onClick={()=>{setEditingCategory(null);setCategoryName('');setCategoryIcon('📦');}}>取消</button>}</div></form>}
        {categories.length===0 ? <div className="empty"><Folder size={26}/>还没有分类</div> : <div className="category-list">{categories.map(c=><div className="category-row" key={c.id}><span className="category-emoji">{c.icon}</span><strong>{c.name}</strong><small>{items.filter(i=>i.category_id===c.id).length} 件物品</small>{canEdit&&<><button className="mini-icon" title="编辑" onClick={()=>{setEditingCategory(c.id);setCategoryName(c.name);setCategoryIcon(c.icon);}}><Pencil size={15}/></button><button className="mini-icon danger-icon" title="删除" onClick={()=>void deleteCategory(c)}><Trash2 size={15}/></button></>}</div>)}</div>}
      </div>}
      {tab==='items' && !selected && <div className="inventory-section">
        
<div className="inventory-toolbar">
  <div className="inventory-filter-row">
    <div className="search-input">
      <Search size={17} />
      <input
        value={query}
        onChange={e => setQuery(e.target.value)}
        placeholder="搜索物品名称、品牌、型号或序列号…"
      />
      {query && (
        <button
          type="button"
          className="search-clear"
          onClick={() => setQuery('')}
          aria-label="清除搜索"
        >
          <X size={15} />
        </button>
      )}
    </div>

    <select
      className="category-filter"
      value={selectedCategory}
      onChange={e => setSelectedCategory(e.target.value)}
      aria-label="按分类筛选"
    >
      <option value="all">全部分类</option>
      {categories.map(category => (
        <option key={category.id} value={category.id}>
          {category.icon} {category.name}
        </option>
      ))}
    </select>
  </div>

  {canEdit && (
    <button className="primary compact" onClick={startNewItem}>
      <Plus size={16} />
      新增物品
    </button>
  )}
</div>

        {formOpen && <form className="item-form" onSubmit={saveItem}><div className="form-title"><h3>{editingItem?'编辑物品':'新增物品'}</h3><button type="button" className="mini-icon" onClick={()=>setFormOpen(false)}><X size={17}/></button></div><div className="form-grid">
          <label>物品名称 *<input required maxLength={100} value={form.name} onChange={e=>setForm({...form,name:e.target.value})} placeholder="例如：客厅三人沙发"/></label>
          <label>所属分类<select value={form.category_id} onChange={e=>setForm({...form,category_id:e.target.value})}><option value="">未分类</option>{categories.map(c=><option key={c.id} value={c.id}>{c.icon} {c.name}</option>)}</select></label>
          <label>品牌<input value={form.brand} onChange={e=>setForm({...form,brand:e.target.value})} placeholder="品牌名称"/></label>
          <label>型号<input value={form.model} onChange={e=>setForm({...form,model:e.target.value})} placeholder="产品型号"/></label>
          <label>序列号<input value={form.serial_number} onChange={e=>setForm({...form,serial_number:e.target.value})}/></label>
          <label>购买日期<input type="date" value={form.purchase_date} onChange={e=>setForm({...form,purchase_date:e.target.value})}/></label>
          <label>购买价格<input type="number" min="0" step="0.01" value={form.purchase_price} onChange={e=>setForm({...form,purchase_price:e.target.value})}/></label>
          <label>购买渠道<input value={form.purchase_place} onChange={e=>setForm({...form,purchase_place:e.target.value})}/></label>
          <label>物品状态<select value={form.status} onChange={e=>setForm({...form,status:e.target.value})}>{['使用中','闲置','维修中','已处置'].map(s=><option key={s}>{s}</option>)}</select></label>
          <label className="wide">备注<textarea rows={2} value={form.description} onChange={e=>setForm({...form,description:e.target.value})}/></label>
        </div><button className="primary" disabled={busy}>{busy?<LoaderCircle className="spin"/>:<Plus/>}保存物品</button></form>}
        {filtered.length===0 ? <div className="empty"><Package size={28}/><strong>{query || selectedCategory !== 'all'
  ? '没有找到匹配物品'
  : '还没有物品档案'}</strong><span>{canEdit?'点击“新增物品”开始建立家庭物品档案。':'家庭成员添加物品后会显示在这里。'}</span></div> : <div className="item-list">{filtered.map(item=><article className="item-card" key={item.id}><div className="item-card-icon"><Package/></div><button className="item-card-main" onClick={()=>void loadItemDetail(item)}><strong>{item.name}</strong><small>{categoryLabel(item.category_id)} · {[item.brand,item.model].filter(Boolean).join(' / ') || '未填写品牌型号'}</small><span>{item.status} · 更新于 {dateText(item.updated_at)}</span></button><button className="open-item" onClick={()=>void loadItemDetail(item)}>详情</button>{canEdit&&<button className="mini-icon" title="编辑" onClick={()=>startEditItem(item)}><Pencil size={15}/></button>}{canEdit&&<button className="mini-icon danger-icon" title="删除" onClick={()=>void deleteItem(item)}><Trash2 size={15}/></button>}</article>)}</div>}
      </div>}
      {tab==='items' && selected && <div className="inventory-section item-detail"><button className="back-btn" onClick={()=>setSelected(null)}>‹ 返回物品清单</button><div className="item-detail-heading"><div><span className="eyebrow">ITEM PROFILE</span><h3>{selected.name}</h3><p className="muted">{categoryLabel(selected.category_id)} · {selected.status}</p></div>{canEdit&&<button className="secondary compact" onClick={()=>startEditItem(selected)}><Pencil size={15}/>编辑信息</button>}</div>
        <div className="detail-grid"><div><span>品牌</span><strong>{selected.brand||'—'}</strong></div><div><span>型号</span><strong>{selected.model||'—'}</strong></div><div><span>序列号</span><strong>{selected.serial_number||'—'}</strong></div><div><span>购买日期</span><strong>{selected.purchase_date||'—'}</strong></div><div><span>购买价格</span><strong>{selected.purchase_price==null?'—':`¥${selected.purchase_price}`}</strong></div><div><span>购买渠道</span><strong>{selected.purchase_place||'—'}</strong></div></div>
        {selected.description&&<p className="item-description">{selected.description}</p>}
        <section className="detail-block"><div className="detail-block-title"><h4><Ruler size={17}/>尺寸测量历史</h4></div>{canEdit&&<form className="dimension-form" onSubmit={addDimension}><div className="dimension-inputs"><label>长<input type="number" min="0" step="0.001" value={dimensionForm.length} onChange={e=>setDimensionForm({...dimensionForm,length:e.target.value})} placeholder="长"/></label><label>宽<input type="number" min="0" step="0.001" value={dimensionForm.width} onChange={e=>setDimensionForm({...dimensionForm,width:e.target.value})} placeholder="宽"/></label><label>高<input type="number" min="0" step="0.001" value={dimensionForm.height} onChange={e=>setDimensionForm({...dimensionForm,height:e.target.value})} placeholder="高"/></label><label>单位<select value={dimensionForm.unit} onChange={e=>setDimensionForm({...dimensionForm,unit:e.target.value})}>{['mm','cm','m','in'].map(u=><option key={u}>{u}</option>)}</select></label></div><input className="dimension-note" value={dimensionForm.note} onChange={e=>setDimensionForm({...dimensionForm,note:e.target.value})} placeholder="测量说明（选填）"/><button className="secondary compact" disabled={busy}><Plus size={15}/>新增测量记录</button></form>}
          {dimensions.length===0?<p className="muted">暂无尺寸测量记录。</p>:<div className="history-list">{dimensions.map(d=><div className="history-row" key={d.id}><strong>{d.length??'—'} × {d.width??'—'} × {d.height??'—'} {d.unit}</strong><span>{dateText(d.measured_at)}</span>{d.note&&<small>{d.note}</small>}</div>)}</div>}
        </section>
        <section className="detail-block"><div className="detail-block-title"><h4><Camera size={17}/>物品照片</h4>{canEdit&&<label className="upload-btn"><Upload size={15}/>上传照片<input type="file" accept="image/*" multiple hidden disabled={busy} onChange={e=>{void uploadPhotos(e.target.files);e.currentTarget.value='';}}/></label>}</div><p className="muted tiny">支持 JPG、PNG、WebP 等图片，单张不超过 10 MB。照片仅家庭成员可查看。</p>{photos.length===0?<p className="muted">暂无照片。</p>:<div className="photo-grid">{photos.map(p=><div className="photo-card" key={p.id}>{p.url?<img src={p.url} alt={p.file_name}/>:<div className="photo-placeholder"><ImageIcon/></div>}<span title={p.file_name}>{p.file_name}</span>{canEdit&&<button className="photo-delete" onClick={()=>void deletePhoto(p)} aria-label="删除照片"><Trash2 size={14}/></button>}</div>)}</div>}</section>
        <section className="detail-block"><div className="detail-block-title"><h4><Upload size={17}/>购买凭证与文件</h4>{canEdit&&<div className="attachment-upload-actions"><select aria-label="附件类型" value={attachmentType} onChange={e=>setAttachmentType(e.target.value)}>{['购买凭证','发票','说明书','保修文件','其他'].map(t=><option key={t}>{t}</option>)}</select><label className="upload-btn">上传附件<input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx" multiple hidden disabled={busy} onChange={e=>{void uploadAttachments(e.target.files, attachmentType);e.currentTarget.value='';}}/></label></div>}</div><p className="muted tiny">可上传发票、购买凭证、说明书、保修文件等 PDF、图片、Word 或 Excel 文件，单个不超过 20 MB。</p>{attachments.length===0?<p className="muted">暂无附件。</p>:<div className="attachment-list">{attachments.map(file=><div className="attachment-row" key={file.id}><div className="attachment-icon"><Upload size={16}/></div><div className="attachment-info"><strong>{file.file_name}</strong><small>{file.attachment_type} · {dateText(file.created_at)}</small></div>{file.url&&<a className="attachment-open" href={file.url} target="_blank" rel="noreferrer">查看</a>}{canEdit&&<button className="mini-icon danger-icon" onClick={()=>void deleteAttachment(file)} title="删除附件"><Trash2 size={14}/></button>}</div>)}</div>}</section>
      </div>}
      {tab==='logs' && <div className="inventory-section"><h3>最近操作记录</h3>{logs.length===0?<div className="empty"><History size={26}/>暂无操作记录</div>:<div className="log-list">{logs.map(log=><div className="log-row" key={log.id}><span className="log-dot"/><div><strong>{log.summary}</strong><small>{log.actor_id ? `操作人 ${log.actor_id.slice(0,8)}` : '系统操作'} · {dateText(log.created_at)}</small></div></div>)}</div>}</div>}
    </>}
  </section>;
}
