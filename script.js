/* Laços — front-end (HTML/CSS/JS) conectado ao Supabase (PostgreSQL, Auth, RLS e Storage). */
(() => {
  'use strict';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  // =============================================================
  // SUPABASE — URL e chave pública (publishable) do projeto.
  // Nunca coloque aqui a chave service_role/secret.
  // =============================================================
  const SUPABASE_URL = 'https://nozajhcscqhrhczpcnaw.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_UDHUgeN8fzIJCGSZ0gRl9w_HPmnrx52';
  const SUPABASE_MEDIA_BUCKET = 'lacos-media';
  let supabaseClient = null;
  let remoteBooting = false;
  let remoteCurrentUserId = null;

  function isSupabaseConfigured() {
    return Boolean(SUPABASE_URL.trim() && SUPABASE_KEY.trim());
  }
  function isSupabaseConnected() { return Boolean(supabaseClient && isSupabaseConfigured()); }

  const TABLES = {
    institutions: 'institutions', users: 'users', elders: 'elders', links: 'links',
    records: 'records', media: 'media', messages: 'messages', notifications: 'notifications',
    videoAppointments: 'video_appointments'
  };
  const COLUMN_MAP = {
    institutions: { createdAt: 'created_at' },
    users: { institutionId: 'institution_id', isAdmin: 'is_admin', createdAt: 'created_at' },
    elders: { birthDate: 'birth_date', institutionId: 'institution_id', emergencyContactName: 'emergency_contact_name', emergencyContactPhone: 'emergency_contact_phone', createdAt: 'created_at' },
    links: { userId: 'user_id', elderId: 'elder_id', institutionId: 'institution_id', createdAt: 'created_at', reviewedBy: 'reviewed_by', reviewedAt: 'reviewed_at' },
    records: { elderId: 'elder_id', dateTime: 'date_time', authorId: 'author_id', authorName: 'author_name', createdAt: 'created_at' },
    media: { elderId: 'elder_id', dateTime: 'date_time', authorId: 'author_id', storageKey: 'storage_key', createdAt: 'created_at' },
    messages: { elderId: 'elder_id', senderId: 'sender_id', senderName: 'sender_name', text: 'message_text', dateTime: 'date_time', createdAt: 'created_at' },
    notifications: { userId: 'user_id', elderId: 'elder_id', text: 'notification_text', dateTime: 'date_time', createdAt: 'created_at' },
    videoAppointments: { userId: 'user_id', elderId: 'elder_id', date: 'requested_date', time: 'requested_time', createdAt: 'created_at' }
  };
  const DB_FIELDS = {
    institutions: ['id','name','city','email','status','createdAt'],
    users: ['id','name','email','phone','role','institutionId','isAdmin','permissions','createdAt'],
    elders: ['id','name','birthDate','institutionId','observations','emergencyContactName','emergencyContactPhone','avatar','createdAt'],
    links: ['id','userId','elderId','institutionId','status','createdAt','reviewedBy','reviewedAt'],
    records: ['id','elderId','category','title','description','dateTime','observations','priority','authorId','authorName','createdAt'],
    media: ['id','elderId','type','title','caption','dateTime','color','authorId','storageKey','createdAt'],
    messages: ['id','elderId','senderId','senderName','text','dateTime','assisted','createdAt'],
    notifications: ['id','userId','elderId','title','text','dateTime','read','kind','createdAt'],
    videoAppointments: ['id','userId','elderId','date','time','note','status','createdAt']
  };
  function toDbRow(collection, item) {
    const allowed = DB_FIELDS[collection];
    if (!allowed) throw new Error('Coleção sem mapeamento do Supabase: ' + collection);
    const map = COLUMN_MAP[collection] || {};
    const out = {};
    for (const key of allowed) {
      if (item[key] === undefined) continue;
      const value = item[key];
      if (collection === 'media' && key === 'storageKey' && !value) continue;
      if (['dateTime','createdAt','reviewedAt'].includes(key) && value) {
        const parsed = new Date(value);
        out[map[key] || key] = Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
      } else {
        out[map[key] || key] = value;
      }
    }
    return out;
  }
  function fromDbRow(collection, row) {
    const map = COLUMN_MAP[collection] || {};
    const reverse = Object.fromEntries(Object.entries(map).map(([a,b]) => [b,a]));
    const out = {};
    for (const [key,value] of Object.entries(row || {})) {
      const camel = key.replace(/_([a-z])/g, (_,letter) => letter.toUpperCase());
      out[reverse[key] || camel] = value;
    }
    if (collection === 'messages') out.text = row.message_text;
    if (collection === 'notifications') out.text = row.notification_text;
    if (collection === 'videoAppointments') { out.date = row.requested_date; out.time = row.requested_time; }
    if (collection === 'media') { out.storageKey = row.storage_key || null; out.dataUrl = null; }
    if (collection === 'messages') out.conversationId = `conv-${out.elderId}`;
    if (collection === 'elders') out.familyIds = [];
    return out;
  }

  function loadSupabaseLibrary() {
    if (window.supabase?.createClient) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      // Versão fixa + hash de integridade (SRI): se o arquivo no CDN for alterado, o navegador se recusa a executá-lo.
      // Para atualizar: troque a versão e gere o novo hash (openssl dgst -sha384 -binary supabase.js | openssl base64 -A).
      script.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/dist/umd/supabase.js';
      script.integrity = 'sha384-52qrr4g2otI6DO3GY9aVkrMvpcIQmZsUFXzMF3SqV/x7cWDxfdXmNBaNj1lio1MV';
      script.crossOrigin = 'anonymous';
      script.async = true;
      script.onload = () => window.supabase?.createClient ? resolve() : reject(new Error('Biblioteca Supabase não carregou.'));
      script.onerror = () => reject(new Error('Não foi possível carregar a biblioteca do Supabase.'));
      document.head.appendChild(script);
    });
  }

  async function remoteQuery(collection, select = '*') {
    const table = TABLES[collection];
    const { data, error } = await supabaseClient.from(table).select(select);
    if (error) throw error;
    return (data || []).map(row => fromDbRow(collection, row));
  }

  async function refreshRemoteCollection(collection) {
    if (!isSupabaseConnected()) return;
    try {
      db[collection] = await remoteQuery(collection);
      if (collection === 'elders') {
        const { data: directory } = await supabaseClient.rpc('list_resident_directory');
        mergeResidentDirectory(directory);
        rebuildElderFamilyIds();
      }
      if (collection === 'links') rebuildElderFamilyIds();
      if (collection === 'media') await resolveMediaUrls();
      if (state.user) renderWorkspace();
    } catch (error) { console.error(`[Laços/Supabase] Falha ao atualizar ${collection}:`, error); }
  }

  function rebuildElderFamilyIds() {
    for (const elder of (db.elders || [])) {
      elder.familyIds = (db.links || []).filter(link => link.elderId === elder.id && link.status === 'approved').map(link => link.userId);
    }
  }

  // Familiares sem vínculo só recebem um diretório mínimo (nome e instituição),
  // nunca o perfil detalhado de residentes aos quais ainda não têm acesso.
  function mergeResidentDirectory(rows) {
    for (const row of (rows || [])) {
      if (!db.institutions.some(inst => inst.id === row.institution_id)) {
        db.institutions.push({id:row.institution_id,name:row.institution_name,city:row.institution_city || null,status:'active'});
      }
      if (!db.elders.some(elder => elder.id === row.id)) {
        db.elders.push({id:row.id,name:row.name,institutionId:row.institution_id,birthDate:null,observations:'',emergencyContactName:'',emergencyContactPhone:'',avatar:(row.name || '?').charAt(0).toUpperCase(),familyIds:[],createdAt:null,directoryOnly:true});
      }
    }
  }

  // Gera todas as URLs assinadas numa única chamada ao Storage (antes era uma requisição por imagem).
  const SIGNED_URL_SECONDS = 3600;
  async function resolveMediaUrls(items = db.media || []) {
    if (!isSupabaseConnected()) return;
    const withFile = items.filter(item => item.storageKey);
    items.forEach(item => { if (!item.storageKey) item.dataUrl = null; });
    if (!withFile.length) return;
    try {
      const { data, error } = await supabaseClient.storage.from(SUPABASE_MEDIA_BUCKET).createSignedUrls(withFile.map(item => item.storageKey), SIGNED_URL_SECONDS);
      if (error) throw error;
      const urlByPath = new Map((data || []).map(entry => [entry.path, entry.error ? null : entry.signedUrl || null]));
      withFile.forEach(item => { item.dataUrl = urlByPath.get(item.storageKey) || null; });
    } catch (error) {
      console.warn('[Laços/Supabase] Não foi possível gerar as URLs das imagens:', error);
      withFile.forEach(item => { item.dataUrl = null; });
    }
  }

  async function loadRemoteWorkspace(authUser) {
    if (!isSupabaseConnected() || !authUser?.id) return;
    remoteBooting = true;
    try {
      const { data: profile, error: profileError } = await supabaseClient
        .from('users')
        .select('id,name,email,phone,role,institution_id,is_admin,permissions,created_at')
        .eq('id', authUser.id)
        .maybeSingle();
      if (profileError) throw profileError;
      if (!profile) throw new Error('O perfil do usuário não foi criado. Confira se o SQL de configuração do Supabase foi executado.');

      const collections = ['institutions','users','elders','links','records','media','messages','notifications','videoAppointments'];
      const results = await Promise.all(collections.map(async collection => [collection, await remoteQuery(collection, collection === 'users' ? 'id,name,email,phone,role,institution_id,is_admin,permissions,created_at' : '*')]));
      const remoteDb = Object.fromEntries(results);
      db = {
        institutions: remoteDb.institutions,
        users: remoteDb.users,
        elders: remoteDb.elders,
        links: remoteDb.links,
        records: remoteDb.records,
        media: remoteDb.media,
        messages: remoteDb.messages,
        notifications: remoteDb.notifications,
        requests: [],
        videoAppointments: remoteDb.videoAppointments
      };

      const { data: directory, error: directoryError } = await supabaseClient.rpc('list_resident_directory');
      if (!directoryError && Array.isArray(directory)) {
        mergeResidentDirectory(directory);
      } else if (directoryError) {
        console.warn('[Laços/Supabase] Diretório de residentes indisponível:', directoryError.message);
      }
      rebuildElderFamilyIds();
      await resolveMediaUrls();
      remoteCurrentUserId = authUser.id;
      login(fromDbRow('users', profile));
    } finally {
      remoteBooting = false;
    }
  }

  function remoteWriteError(action, error) {
    console.error(`[Laços/Supabase] ${action}:`, error);
    toast(`O Supabase recusou a operação (${error?.message || 'erro desconhecido'}). Confira as políticas RLS e o SQL de configuração.`, 'error');
  }

  // As gravações esperam a resposta do banco e devolvem true/false.
  // A tela só muda (e o aviso de sucesso só aparece) depois que o Supabase aceita a operação.
  function remoteUnavailable() {
    toast('Sem conexão com o banco de dados. Recarregue a página e tente novamente.', 'error');
    return false;
  }

  async function persistRemoteCreate(collection, item) {
    if (!isSupabaseConnected() || remoteBooting) return remoteUnavailable();
    if (collection === 'users' || collection === 'institutions') return true;
    const { error } = await supabaseClient.from(TABLES[collection]).insert(toDbRow(collection, item));
    if (error) { remoteWriteError(`Inserção em ${TABLES[collection]}`, error); return false; }
    if (collection === 'links') void refreshRemoteCollection('links');
    if (['links','records','media','messages'].includes(collection)) void refreshRemoteCollection('notifications');
    return true;
  }

  async function persistRemoteUpdate(collection, keys, changes) {
    if (!isSupabaseConnected() || remoteBooting) return remoteUnavailable();
    if (collection === 'users') changes = Object.fromEntries(Object.entries(changes).filter(([key]) => ['name','phone'].includes(key)));
    const row = toDbRow(collection, changes);
    if (!Object.keys(row).length) return true;
    const ids = Array.isArray(keys) ? keys : [keys];
    if (!ids.length) return true;
    const query = supabaseClient.from(TABLES[collection]).update(row);
    const { error } = await (ids.length === 1 ? query.eq('id', ids[0]) : query.in('id', ids));
    if (error) { remoteWriteError(`Atualização em ${TABLES[collection]}`, error); return false; }
    if (collection === 'links') { void refreshRemoteCollection('links'); void refreshRemoteCollection('notifications'); }
    return true;
  }

  async function persistRemoteDelete(collection, key) {
    if (!isSupabaseConnected() || remoteBooting) return remoteUnavailable();
    if (collection === 'users' || collection === 'institutions') return true;
    const { error } = await supabaseClient.from(TABLES[collection]).delete().eq('id', key);
    if (error) { remoteWriteError(`Exclusão em ${TABLES[collection]}`, error); return false; }
    return true;
  }

  async function removeStoredFiles(storageKeys) {
    const keys = (storageKeys || []).filter(Boolean);
    if (!keys.length || !isSupabaseConnected()) return;
    const { error } = await supabaseClient.storage.from(SUPABASE_MEDIA_BUCKET).remove(keys);
    if (error) console.warn('[Laços/Supabase] Arquivo(s) não removido(s) do Storage:', error);
  }
  const state = { user: null, page: 'dashboard', modal: null, activeElderId: null, video: { status: 'ready', mic: true, camera: true } , audit: { loading:false, rows:[], error:null } };

  const emptyDb = () => ({ institutions:[], users:[], elders:[], links:[], records:[], media:[], messages:[], notifications:[], requests:[], videoAppointments:[] });
  let db = emptyDb();

  function id(prefix) { return `${prefix}-${crypto.randomUUID()}`; }
  function escapeHTML(value='') { return String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char])); }
  // Contato de emergência: nome e telefone são campos separados (emergencyContactName / emergencyContactPhone).
  function phoneDigits(value='') { return String(value).replace(/\D/g,'').slice(0,11); }
  function formatPhone(value='') { const d=phoneDigits(value); if (!d) return ''; if (d.length<=2) return `(${d}`; if (d.length<=6) return `(${d.slice(0,2)}) ${d.slice(2)}`; if (d.length<=10) return `(${d.slice(0,2)}) ${d.slice(2,6)}-${d.slice(6)}`; return `(${d.slice(0,2)}) ${d.slice(2,7)}-${d.slice(7)}`; }
  function validPhone(value='') { const d=phoneDigits(value); return /^[1-9][1-9](9\d{8}|[2-5]\d{7})$/.test(d); }
  function emergencyContactText(elder) { const name=(elder?.emergencyContactName||'').trim(), phone=(elder?.emergencyContactPhone||'').trim(); return name&&phone?`${name} · ${phone}`:(name||phone||''); }
  function splitLegacyContact(text='') { const parts=String(text).split('·'); if (parts.length>=2) return {name:parts[0].trim(),phone:parts.slice(1).join('·').trim()}; const m=String(text).match(/\(?\d[\d\s().-]{7,}$/); return m?{name:String(text).slice(0,m.index).replace(/[\s,;-]+$/,'').trim(),phone:m[0].trim()}:{name:String(text).trim(),phone:''}; }
  function formatDate(value, withTime=false) { if (!value) return '—'; const date = new Date(value); if (Number.isNaN(date.getTime())) return '—'; return new Intl.DateTimeFormat('pt-BR', withTime ? {dateStyle:'short',timeStyle:'short'} : {dateStyle:'short'}).format(date); }
  function toLocalDateTimeInput(date=new Date()) { const pad=value=>String(value).padStart(2,'0'); return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`; }
  function formatLongDate(value=new Date()) { return new Intl.DateTimeFormat('pt-BR',{weekday:'long',day:'numeric',month:'long',year:'numeric'}).format(new Date(value)); }
  function ageFrom(date) { if (!date) return 'Idade não informada'; const birth = new Date(`${date}T12:00:00`); const now = new Date(); let age = now.getFullYear()-birth.getFullYear(); if (now.getMonth()<birth.getMonth() || (now.getMonth()===birth.getMonth() && now.getDate()<birth.getDate())) age--; return `${age} anos`; }
  const CATEGORIES = {food:'Alimentação',wellbeing:'Bem-estar geral',activity:'Atividades',sleep:'Sono e descanso',mood:'Humor',visit:'Visitas',social:'Interação social',observation:'Observações gerais',incident:'Ocorrência importante'};
  function categoryName(category) { return CATEGORIES[category] || 'Registro'; }
  function categoryOptions() { return Object.entries(CATEGORIES).map(([key,value])=>`<option value="${key}">${value}</option>`).join(''); }
  const MEDIA_COLORS = ['green','peach','lilac'];
  function mediaColor(color) { return MEDIA_COLORS.includes(color) ? color : 'green'; }
  function categoryIcon(category) { return ({food:'♧',wellbeing:'♡',activity:'✳',sleep:'☾',mood:'☀',visit:'⌂',social:'♧',observation:'▤',incident:'!'}[category] || '◷'); }
  function roleName(role) { return ({family:'Familiar',staff:'Equipe da instituição'})[role] || 'Usuário'; }
  function isAdmin(user=currentUser()) { return Boolean(user && user.role==='staff' && user.isAdmin); }
  function userRoleLabel(user) { return isAdmin(user) ? 'Administrador da equipe' : roleName(user?.role); }
  function currentUser() { return state.user ? db.users.find(user=>user.id===state.user.id) || state.user : null; }
  function currentInstitution() {
    const user = currentUser();
    const preferredId = user?.institutionId || db.elders.find(elder => elder.id === state.activeElderId)?.institutionId;
    return db.institutions.find(item => item.id === preferredId) || db.institutions[0] || null;
  }
  function can(permission) { const user=currentUser(); if (!user) return false; if (isAdmin(user)) return true; if (user.role==='staff') return Boolean(user.permissions?.[permission]); return false; }
  function canSeeElder(elder) { const user=currentUser(); if (!user || !elder || elder.directoryOnly) return false; if (user.role==='staff') return user.institutionId===elder.institutionId && can('viewElders'); return elder.familyIds.includes(user.id) && db.links.some(link=>link.userId===user.id && link.elderId===elder.id && link.status==='approved'); }
  function linkedElders(user=currentUser()) { if (!user) return []; if (user.role==='family') return db.elders.filter(elder=>elder.familyIds.includes(user.id) && canSeeElder(elder)); if (user.role==='staff') return db.elders.filter(elder=>elder.institutionId===user.institutionId && canSeeElder(elder)); return []; }
  function pendingLinks() { const user=currentUser(); if (!user || !(user.role==='staff' && can('manageLinks'))) return []; return db.links.filter(link=>link.status==='pending' && link.institutionId===user.institutionId); }
  // Operações de escrita: primeiro o banco, depois a memória local.
  // Se o Supabase recusar, nada muda na tela e a função devolve null/false.
  const DataService = {
    list(collection, predicate=()=>true) { return (db[collection]||[]).filter(predicate); },
    get(collection, key) { return (db[collection]||[]).find(item=>item.id===key) || null; },
    async create(collection, item) {
      if (!Array.isArray(db[collection])) throw new Error('Coleção inválida.');
      const next={id:item.id||id(collection.endsWith('s')?collection.slice(0,-1):collection),...item};
      if (!(await persistRemoteCreate(collection,next))) return null;
      db[collection].unshift(next); return next;
    },
    async update(collection, key, changes) {
      const item=this.get(collection,key); if (!item) return null;
      if (!(await persistRemoteUpdate(collection,key,changes))) return null;
      Object.assign(item,changes); return item;
    },
    async updateMany(collection, keys, changes) {
      if (!keys.length) return true;
      if (!(await persistRemoteUpdate(collection,keys,changes))) return false;
      keys.forEach(key=>{ const item=this.get(collection,key); if (item) Object.assign(item,changes); });
      return true;
    },
    async remove(collection,key) {
      if (!Array.isArray(db[collection])) return false;
      if (!(await persistRemoteDelete(collection,key))) return false;
      db[collection]=db[collection].filter(item=>item.id!==key); return true;
    }
  };

  // Desabilita o botão enquanto a operação roda, evitando envio duplicado (duplo clique).
  async function withBusy(button, task) {
    if (button?.disabled) return;
    if (button) { button.disabled=true; button.setAttribute('aria-busy','true'); }
    try { return await task(); }
    finally { if (button) { button.disabled=false; button.removeAttribute('aria-busy'); } }
  }

  function toast(message,type='success',title='') { const region=$('#toast-region'); const item=document.createElement('div'); item.className=`toast ${type==='error'?'error':''}`; item.innerHTML=`<span class="toast-symbol">${type==='error'?'!':'✓'}</span><div><strong>${escapeHTML(title||(type==='error'?'Confira esta informação':'Tudo certo'))}</strong><p>${escapeHTML(message)}</p></div>`; region.append(item); window.setTimeout(()=>item.remove(),4300); }
  function showPublic() { $('#public-view').classList.remove('hidden'); $('#auth-view').classList.add('hidden'); $('#workspace-view').classList.add('hidden'); $('#modal').close?.(); window.scrollTo({top:0,behavior:'smooth'}); }
  function showAuth(mode='login') { $('#public-view').classList.add('hidden'); $('#auth-view').classList.remove('hidden'); $('#workspace-view').classList.add('hidden'); setAuthMode(mode); window.scrollTo({top:0,behavior:'smooth'}); }
  function setAuthMode(mode) { const isLogin=mode==='login', isSignup=mode==='signup'; $('#login-form').classList.toggle('hidden',!isLogin); $('#signup-form').classList.toggle('hidden',!isSignup); $('#auth-eyebrow').textContent=isLogin?'BEM-VINDO(A)':'COMECE POR AQUI'; $('#auth-title').textContent=isLogin?'Entre na sua conta':'Crie sua conta'; $('#auth-description').textContent=isLogin?'Que bom ter você por aqui.':'Cadastre-se para solicitar acesso aos registros do seu familiar.'; $('#login-footnote').textContent='Use o e-mail e a senha cadastrados na sua conta.'; }
  function clearValidation(form) { $$('[aria-invalid="true"]',form).forEach(field=>field.removeAttribute('aria-invalid')); $$('.auth-error,.auth-success',form).forEach(el=>el.remove()); }
  function formMessage(form,message,type='error') { const el=document.createElement('p'); el.className=type==='error'?'auth-error':'auth-success'; el.setAttribute('role','status'); el.textContent=message; form.prepend(el); }
  function markInvalid(field) { field.setAttribute('aria-invalid','true'); }
  // Traduz os erros do Supabase Auth (em inglês) para mensagens claras em português.
  function friendlyAuthError(error) {
    const code=String(error?.code||'').toLowerCase(), text=String(error?.message||'').toLowerCase(), status=error?.status;
    if (status===429||code.includes('rate_limit')||text.includes('rate limit')) return 'Muitas tentativas em pouco tempo. Aguarde alguns minutos e tente novamente.';
    if (code==='email_address_invalid'||/email address .* is invalid/.test(text)||text.includes('unable to validate email')) return 'Este e-mail não foi aceito. Confira se está correto e use um e-mail real, por exemplo do Gmail ou do Outlook.';
    if (code==='user_already_exists'||code==='email_exists'||text.includes('already registered')||text.includes('already been registered')) return 'Já existe uma conta com este e-mail. Entre ou use outro endereço.';
    if (code==='weak_password'||text.includes('password should')||text.includes('weak')) return 'A senha é muito fraca. Use pelo menos 6 caracteres e um número.';
    if (code==='same_password'||text.includes('different from the old password')) return 'A nova senha precisa ser diferente da atual.';
    if (code==='email_not_confirmed'||text.includes('not confirmed')) return 'Confirme seu e-mail antes de entrar.';
    if (code==='signup_disabled'||text.includes('signups not allowed')) return 'Os cadastros estão desativados no momento.';
    if (code==='invalid_credentials'||text.includes('invalid login credentials')) return 'E-mail ou senha incorretos. Confira os dados e tente novamente.';
    if (text.includes('failed to fetch')||text.includes('network')||text.includes('load failed')) return 'Não foi possível conectar. Verifique sua internet e tente novamente.';
    return 'Não foi possível concluir a operação. Tente novamente em instantes.';
  }
  function validEmail(value) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim()); }
  function validPassword(value) { return value.length>=6 && /\d/.test(value); }
  async function handleLogin(event) {
    event.preventDefault(); const form=event.target; clearValidation(form);
    const email=$('#login-email').value.trim().toLowerCase(), password=$('#login-password').value;
    let valid=true; if (!validEmail(email)) { markInvalid($('#login-email')); valid=false; }
    if (!password) { markInvalid($('#login-password')); valid=false; }
    if (!valid) { formMessage(form,'Informe um e-mail válido e sua senha.'); return; }
    if (isSupabaseConfigured() && !isSupabaseConnected()) { formMessage(form,'A conexão com o Supabase não inicializou. Confira a URL, a chave e o console do navegador.'); return; }
    if (isSupabaseConnected()) {
      const { data, error } = await supabaseClient.auth.signInWithPassword({email,password});
      if (error) { if (error.code==='invalid_credentials'||error.status===400) markInvalid($('#login-password')); formMessage(form,friendlyAuthError(error)); return; }
      try { await loadRemoteWorkspace(data.user); }
      catch (loadError) { console.error(loadError); formMessage(form,'Login concluído, mas não foi possível carregar o perfil. Confira as permissões (RLS) no Supabase.'); }
      return;
    }
  }
  async function handleSignup(event) {
    event.preventDefault(); const form=event.target; clearValidation(form);
    const name=$('#signup-name').value.trim(), email=$('#signup-email').value.trim().toLowerCase(), password=$('#signup-password').value, confirm=$('#signup-confirm').value;
    let valid=true;
    const fields=[['signup-name',Boolean(name),'Informe seu nome completo.'],['signup-email',validEmail(email),'Informe um e-mail válido.'],['signup-password',validPassword(password),'A senha precisa ter pelo menos 6 caracteres e um número.'],['signup-confirm',password===confirm && Boolean(confirm),'As senhas precisam ser iguais.']];
    for (const [fieldId,ok,message] of fields) { if (!ok) { markInvalid($('#'+fieldId)); valid=false; } }
    if (!valid) { formMessage(form,'Revise os campos destacados.'); return; }
    if (isSupabaseConfigured() && !isSupabaseConnected()) { formMessage(form,'A conexão com o Supabase não inicializou. Confira a URL, a chave e o console do navegador.'); return; }
    if (isSupabaseConnected()) {
      const { data, error } = await supabaseClient.auth.signUp({email,password,options:{data:{name}}});
      if (error) { if (error.code==='email_address_invalid'||error.code==='user_already_exists'||error.code==='email_exists') markInvalid($('#signup-email')); formMessage(form,friendlyAuthError(error)); return; }
      if (data.session && data.user) {
        try { await loadRemoteWorkspace(data.user); }
        catch (loadError) { console.error(loadError); formMessage(form,'Conta criada, mas não foi possível carregar o perfil. Confira as permissões (RLS) no Supabase.'); }
      } else {
        formMessage(form,'Conta criada. Agora entre no sistema com seu e-mail e senha.','success');
      }
      return;
    }
  }

  function login(user) { state.user=user; state.page='dashboard'; state.activeElderId=linkedElders(user)[0]?.id || db.elders.find(elder=>elder.institutionId===user.institutionId && !elder.directoryOnly)?.id || null; $('#public-view').classList.add('hidden'); $('#auth-view').classList.add('hidden'); $('#workspace-view').classList.remove('hidden'); renderWorkspace(); }
  // Ao sair, apaga da memória os dados do usuário anterior (privacidade em computadores compartilhados).
  function resetSession() {
    state.user=null; remoteCurrentUserId=null; state.page='dashboard'; state.activeElderId=null;
    state.video={status:'ready',mic:true,camera:true}; state.audit={loading:false,rows:[],error:null};
    db=emptyDb(); $('#page-content').innerHTML=''; delete $('#page-content').dataset.view;
  }
  async function logout() {
    closeAccountMenu();
    if (isSupabaseConnected()) { const {error}=await supabaseClient.auth.signOut(); if(error) console.error('[Laços/Supabase] signOut:',error); }
    resetSession(); showPublic();
  }
  function navItemsForRole(role) { if (role==='family') return [{id:'dashboard',label:'Visão geral',icon:'⌂'},{id:'routine',label:'Rotina e histórico',icon:'◷'},{id:'media',label:'Fotos e vídeos',icon:'▧'},{id:'messages',label:'Mensagens',icon:'▤'},{id:'video',label:'Chamada de vídeo',icon:'▻'},{id:'notifications',label:'Notificações',icon:'♧',count:true},{id:'links',label:'Vínculos familiares',icon:'♡'}]; const admin=isAdmin(); return [{id:'dashboard',label:'Visão geral',icon:'⌂'},{id:'routine',label:'Rotina e registros',icon:'◷',show:can('recordRoutine')||can('recordIncident')},{id:'media',label:'Fotos e vídeos',icon:'▧',show:can('uploadMedia')},{id:'messages',label:'Mensagens',icon:'▤',show:can('replyMessages')},{id:'notifications',label:'Notificações',icon:'♧',count:true},{id:'links',label:admin?'Vínculos familiares':'Solicitações de vínculo',icon:'♡',count:true,show:can('manageLinks')},{id:'elders',label:'Gestão de residentes',icon:'❀',show:admin},{id:'staff',label:'Gestão da equipe',icon:'♙',show:admin},{id:'audit',label:'Histórico',icon:'☰',show:admin}].filter(item=>item.show!==false); }
  function pageLabel(page) { return ({dashboard:'Visão geral',routine:'Rotina e histórico',media:'Fotos e vídeos',messages:'Mensagens',video:'Chamada de vídeo',notifications:'Notificações',links:'Vínculos familiares',staff:'Equipe e permissões',elders:'Residentes',audit:'Histórico',profile:'Meu perfil'})[page] || 'Visão geral'; }
  function renderWorkspace() { const user=currentUser(); if (!user) return; $('#sidebar-role').textContent=userRoleLabel(user); $('#sidebar-org').textContent=currentInstitution()?.name||'Área da família'; $('#profile-name').textContent=user.name; $('#profile-role').textContent=userRoleLabel(user); $('#profile-avatar').textContent=(user.name||'?').trim().charAt(0).toUpperCase(); $('#topbar-avatar').textContent=(user.name||'?').trim().charAt(0).toUpperCase(); renderAccountMenu(user); $('.help-card')?.classList.toggle('hidden',user.role==='staff'); $('#topbar-date').textContent=formatLongDate(); const nav=navItemsForRole(user.role); $('#sidebar-nav').innerHTML=nav.map(item=>`<button class="nav-item ${state.page===item.id?'active':''}" data-action="navigate" data-page="${item.id}"${state.page===item.id?' aria-current="page"':''}><span class="nav-icon" aria-hidden="true">${item.icon}</span><span>${item.label}</span>${item.count && item.id==='links' && pendingLinks().length?`<span class="nav-count">${pendingLinks().length}</span>`:''}${item.id==='notifications' && unreadNotifications().length?`<span class="nav-count">${unreadNotifications().length}</span>`:''}</button>`).join(''); $('#notification-dot').style.display=unreadNotifications().length?'block':'none'; $('#page-breadcrumb').textContent=pageLabel(state.page); renderPage(); }
  // ---- Menu da conta (ícone com a inicial, no canto superior direito) ----
  function renderAccountMenu(user) {
    const menu=$('#account-menu'); if (!menu) return;
    menu.innerHTML=`<div class="account-dropdown-head"><strong>${escapeHTML(user.name||'')}</strong><small>${escapeHTML(user.email||'')}</small><span class="status-pill neutral">${escapeHTML(userRoleLabel(user))}</span></div><button class="account-item" role="menuitem" data-action="account-profile"><span aria-hidden="true">♙</span>Meu perfil</button><button class="account-item" role="menuitem" data-action="account-password"><span aria-hidden="true">⚙</span>Alterar senha</button><button class="account-item danger" role="menuitem" data-action="logout"><span aria-hidden="true">↪</span>Sair da conta</button>`;
  }
  function toggleAccountMenu(force) {
    const menu=$('#account-menu'), trigger=$('#topbar-avatar'); if (!menu||!trigger) return;
    const open=force===undefined?menu.classList.contains('hidden'):force;
    menu.classList.toggle('hidden',!open); trigger.setAttribute('aria-expanded',String(open));
    if (open) menu.querySelector('.account-item')?.focus();
  }
  function closeAccountMenu() { if (!$('#account-menu')?.classList.contains('hidden')) toggleAccountMenu(false); }
  function setSidebarOpen(open) { $('#sidebar').classList.toggle('open',open); $('.mobile-menu')?.setAttribute('aria-expanded',String(open)); }
  function navigate(page) {
    state.page=page; if (page==='audit') void loadAudit(); if (window.innerWidth<=760) setSidebarOpen(false); renderWorkspace(); window.scrollTo({top:0,behavior:'smooth'});
    // Leva o foco ao conteúdo novo, para que leitores de tela anunciem a troca de página.
    $('#page-content').focus({preventScroll:true});
  }
  function pageHeading(title,subtitle,actions='') { return `<div class="page-heading"><div><span class="page-kicker">${escapeHTML(currentInstitution()?.name || 'ESPAÇO LAÇOS')}</span><h1>${title}</h1><p>${subtitle}</p></div>${actions?`<div class="page-heading-actions">${actions}</div>`:''}</div>`; }
  // Campos que não devem ser apagados quando a página é redesenhada
  // (por exemplo, quando chega uma atualização do banco enquanto a pessoa digita ou filtra).
  const PRESERVED_FIELDS = ['routine-search','routine-elder-filter','routine-category-filter','routine-date-filter','media-elder-filter','media-type-filter','message-text'];
  function renderPage() {
    const content=$('#page-content');
    const pages={dashboard:renderDashboard,routine:renderRoutine,media:renderMedia,messages:renderMessages,video:renderVideo,notifications:renderNotifications,links:renderLinks,staff:renderStaff,elders:renderElders,audit:renderAudit,profile:renderProfile};
    const view=`${state.page}:${state.activeElderId||''}`, sameView=content.dataset.view===view;
    const saved={}; if (sameView) PRESERVED_FIELDS.forEach(fieldId=>{ const el=document.getElementById(fieldId); if (el) saved[fieldId]=el.value; });
    const active=document.activeElement, focusId=sameView&&active&&active!==content&&content.contains(active)?active.id:'';
    const selection=focusId&&typeof active.selectionStart==='number'?[active.selectionStart,active.selectionEnd]:null;
    content.innerHTML=(pages[state.page]||renderDashboard)(); content.dataset.view=`${state.page}:${state.activeElderId||''}`;
    if (sameView) {
      Object.entries(saved).forEach(([fieldId,value])=>{ const el=document.getElementById(fieldId); if (!el) return; if (el.tagName==='SELECT'&&![...el.options].some(option=>option.value===value)) return; el.value=value; });
      if ($('#routine-record-list')) applyRoutineFilters();
      if ($('#media-list')) applyMediaFilters();
      if (focusId) { const el=document.getElementById(focusId); el?.focus({preventScroll:true}); if (selection) { try { el.setSelectionRange(...selection); } catch {} } }
    }
    if (state.page==='messages') scrollChatToBottom();
  }
  function renderDashboard() { const user=currentUser(); if (user.role==='staff') return isAdmin(user) ? renderAdminStaffDashboard() : renderStaffDashboard(); const elders=linkedElders(user); const myLinks=db.links.filter(link=>link.userId===user.id && link.status==='pending'); const allRecords=db.records.filter(record=>elders.some(elder=>elder.id===record.elderId)).sort((a,b)=>new Date(b.dateTime)-new Date(a.dateTime)); const media=db.media.filter(item=>elders.some(elder=>elder.id===item.elderId)); const notices=unreadNotifications(); return `<section class="dashboard-welcome"><div><span class="eyebrow">${formatLongDate()}</span><h1>Olá, ${escapeHTML(user.name.split(' ')[0])} ✳</h1><p>Um lugar para acompanhar a rotina e manter a família por perto.</p></div><div class="welcome-decoration" aria-hidden="true">✳</div></section><div class="stat-grid"><article class="stat-card"><span aria-hidden="true" class="stat-icon">♡</span><div><small>Familiares acompanhados</small><strong>${elders.length}</strong><span class="stat-note">Vínculos aprovados</span></div></article><article class="stat-card"><span aria-hidden="true" class="stat-icon peach">◷</span><div><small>Registros recentes</small><strong>${allRecords.length}</strong><span class="stat-note">Na rotina compartilhada</span></div></article><article class="stat-card"><span aria-hidden="true" class="stat-icon lilac">▧</span><div><small>Momentos compartilhados</small><strong>${media.length}</strong><span class="stat-note">Fotos e vídeos</span></div></article><article class="stat-card"><span aria-hidden="true" class="stat-icon yellow">♧</span><div><small>Não lidas</small><strong>${notices.length}</strong><span class="stat-note">Notificações</span></div></article></div>${myLinks.length?`<div class="inline-notice">Você tem ${myLinks.length} solicitação(ões) de vínculo aguardando aprovação. A instituição libera os dados somente depois da aprovação.</div>`:''}<div class="content-grid"><section class="panel"><div class="panel-heading"><div><h2>Minha família</h2><p>Perfis com vínculo autorizado</p></div><button class="subtle-link" data-action="navigate" data-page="links">Gerenciar vínculos →</button></div>${elders.length?`<div class="elder-grid">${elders.map(elderCard).join('')}</div>`:`<div class="empty-state"><div class="empty-icon" aria-hidden="true">♡</div><strong>Vamos conectar sua família?</strong><p>Solicite o vínculo com a instituição para acompanhar os registros do seu familiar.</p><button class="btn btn-primary" data-action="navigate" data-page="links">Solicitar vínculo</button></div>`}</section><section class="panel"><div class="panel-heading"><div><h2>Atividade recente</h2><p>Últimas atualizações compartilhadas</p></div><button class="subtle-link" data-action="navigate" data-page="routine">Ver histórico →</button></div>${allRecords.length?`<div class="timeline">${allRecords.slice(0,4).map(recordTimelineItem).join('')}</div>`:`<div class="empty-state"><div class="empty-icon" aria-hidden="true">◷</div><strong>Nenhum registro por enquanto</strong><p>Quando a instituição compartilhar atualizações, elas aparecerão aqui.</p></div>`}</section></div><div class="content-grid"><section class="panel"><div class="panel-heading"><div><h2>Momentos recentes</h2><p>Compartilhados pela equipe da instituição</p></div><button class="subtle-link" data-action="navigate" data-page="media">Ver galeria →</button></div>${media.length?`<div class="media-grid">${media.slice(0,3).map(mediaCard).join('')}</div>`:`<div class="empty-state"><strong>Os momentos aparecerão aqui</strong><p>A equipe pode compartilhar fotos e vídeos quando houver novidades.</p></div>`}</section><section class="panel"><div class="panel-heading"><div><h2>Mensagens</h2><p>Converse com a equipe</p></div><button class="subtle-link" data-action="navigate" data-page="messages">Abrir caixa →</button></div>${renderMessagePreview()}</section></div>`; }
  function renderAdminStaffDashboard() { const user=currentUser(), elders=db.elders.filter(elder=>elder.institutionId===user.institutionId), requests=pendingLinks(), staff=db.users.filter(item=>item.role==='staff'&&!item.isAdmin&&item.institutionId===user.institutionId), families=db.users.filter(item=>item.role==='family'), records=db.records.filter(record=>elders.some(elder=>elder.id===record.elderId)); const institution=currentInstitution(); return `${pageHeading(`Painel administrativo · ${escapeHTML(user.name.split(' ')[0])}`,'Gerencie a instituição, os residentes, a equipe e as solicitações de acesso.',`<button class="btn btn-outline" data-action="navigate" data-page="staff">Gerenciar equipe</button><button class="btn btn-primary" data-action="open-modal" data-modal="new-elder">＋ Cadastrar residente</button>`)}<div class="dashboard-welcome"><div><span class="eyebrow">ADMINISTRAÇÃO DA INSTITUIÇÃO</span><h1>${escapeHTML(institution?.name||'Instituição')}</h1><p>Visão geral de cadastros, acessos e operação institucional.</p></div><div class="welcome-decoration" aria-hidden="true">⌂</div></div><div class="stat-grid"><article class="stat-card"><span aria-hidden="true" class="stat-icon">❀</span><div><small>Residentes cadastrados</small><strong>${elders.length}</strong><span class="stat-note">Perfis da instituição</span></div></article><article class="stat-card"><span aria-hidden="true" class="stat-icon peach">♙</span><div><small>Funcionários</small><strong>${staff.length}</strong><span class="stat-note">Contas não administrativas</span></div></article><article class="stat-card"><span aria-hidden="true" class="stat-icon lilac">♡</span><div><small>Contas familiares</small><strong>${families.length}</strong><span class="stat-note">Cadastros no sistema</span></div></article><article class="stat-card"><span aria-hidden="true" class="stat-icon yellow">!</span><div><small>Vínculos pendentes</small><strong>${requests.length}</strong><span class="stat-note">Aguardando aprovação</span></div></article></div><div class="content-grid"><section class="panel"><div class="panel-heading"><div><h2>Gestão administrativa</h2><p>Acesso rápido às tarefas de responsabilidade do administrador.</p></div></div><div class="settings-list"><div class="setting-row"><div><strong>Residentes</strong><p>Cadastrar, editar e remover perfis de idosos.</p></div><button class="btn btn-outline" data-action="navigate" data-page="elders">Gerenciar</button></div><div class="setting-row"><div><strong>Equipe e permissões</strong><p>Criar contas de funcionários e definir os acessos.</p></div><button class="btn btn-outline" data-action="navigate" data-page="staff">Gerenciar</button></div><div class="setting-row"><div><strong>Vínculos familiares</strong><p>Aprovar ou recusar solicitações de acesso aos residentes.</p></div><button class="btn btn-outline" data-action="navigate" data-page="links">Analisar (${requests.length})</button></div><div class="setting-row"><div><strong>Histórico de ações</strong><p>Consultar as ações importantes registradas na instituição.</p></div><button class="btn btn-outline" data-action="navigate" data-page="audit">Abrir</button></div></div></section><section class="panel"><div class="panel-heading"><div><h2>Solicitações recentes</h2><p>O acesso só é liberado após aprovação.</p></div><button class="subtle-link" data-action="navigate" data-page="links">Ver todas →</button></div>${requests.length?requests.slice(0,5).map(linkRow).join(''):'<div class="empty-state"><strong>Nenhuma solicitação pendente</strong><p>As novas solicitações de familiares aparecerão aqui.</p></div>'}</section></div><section class="panel"><div class="panel-heading"><div><h2>Resumo operacional</h2><p>Indicadores gerais da instituição fixa.</p></div></div><div class="content-grid"><div class="detail-tile"><small>Registros de rotina</small><strong>${records.length}</strong></div><div class="detail-tile"><small>Notificações não lidas da equipe</small><strong>${db.notifications.filter(item=>db.users.some(staffUser=>staffUser.id===item.userId&&staffUser.role==='staff')&&!item.read).length}</strong></div></div><p style="font-size:.8rem;margin-top:12px">O painel administrativo prioriza a gestão. Fotos, vídeos, mensagens e registros continuam disponíveis nos respectivos menus quando necessários.</p></section>`; }
  function renderStaffDashboard() { const elders=linkedElders(); const records=db.records.filter(record=>elders.some(elder=>elder.id===record.elderId)); const pending=can('manageLinks')?pendingLinks():[]; return `${pageHeading(`Olá, ${escapeHTML(currentUser().name.split(' ')[0])} ✳`,'Registre a rotina com clareza e mantenha a família informada.',can('recordRoutine')?`<button class="btn btn-primary" data-action="navigate" data-page="routine">＋ Novo registro</button>`:'')}<div class="stat-grid"><article class="stat-card"><span aria-hidden="true" class="stat-icon">♡</span><div><small>Residentes acessíveis</small><strong>${elders.length}</strong><span class="stat-note">Conforme suas permissões</span></div></article><article class="stat-card"><span aria-hidden="true" class="stat-icon peach">◷</span><div><small>Registros disponíveis</small><strong>${records.length}</strong><span class="stat-note">Histórico da instituição</span></div></article><article class="stat-card"><span aria-hidden="true" class="stat-icon lilac">▧</span><div><small>Mídias publicadas</small><strong>${db.media.filter(item=>elders.some(elder=>elder.id===item.elderId)).length}</strong><span class="stat-note">Fotos e vídeos</span></div></article><article class="stat-card"><span aria-hidden="true" class="stat-icon yellow">♡</span><div><small>Vínculos pendentes</small><strong>${pending.length||'—'}</strong><span class="stat-note">${can('manageLinks')?'Precisam de revisão':'Acesso restrito'}</span></div></article></div><div class="content-grid"><section class="panel"><div class="panel-heading"><div><h2>Residentes</h2><p>Perfis disponíveis conforme suas permissões.</p></div></div><div class="elder-grid">${elders.map(elderCard).join('')}</div></section><section class="panel"><div class="panel-heading"><div><h2>Registros recentes</h2><p>Últimas atualizações da instituição</p></div><button class="subtle-link" data-action="navigate" data-page="routine">Ver todos →</button></div><div class="timeline">${records.sort((a,b)=>new Date(b.dateTime)-new Date(a.dateTime)).slice(0,4).map(recordTimelineItem).join('')}</div></section></div>`; }
  function elderCard(elder) { const inst=db.institutions.find(item=>item.id===elder.institutionId); const status=linkStatusFor(elder.id); const records=db.records.filter(record=>record.elderId===elder.id); return `<article class="elder-card"><div class="elder-card-top"><div class="elder-photo">${escapeHTML(elder.avatar||elder.name.charAt(0))}</div><div style="min-width:0;flex:1"><h3>${escapeHTML(elder.name)}</h3><p class="elder-meta">${ageFrom(elder.birthDate)} · ${escapeHTML(inst?.name||'Instituição não informada')}</p></div></div><div class="status-row"><span class="status-pill ${status==='pending'?'pending':status==='rejected'?'rejected':''}">${status==='approved'?'Vínculo ativo':status==='pending'?'Vínculo pendente':status==='rejected'?'Vínculo recusado':'Perfil da instituição'}</span><small>${records.length} registros</small></div><div class="elder-card-actions"><button class="btn btn-outline" data-action="view-elder" data-id="${escapeHTML(elder.id)}">Ver perfil</button>${currentUser().role==='family'?`<button class="btn btn-primary" data-action="view-elder" data-id="${escapeHTML(elder.id)}">Acompanhar →</button>`:`<button class="btn btn-primary" data-action="navigate-elder" data-id="${escapeHTML(elder.id)}" data-page="routine">Registrar →</button>`}</div></article>`; }
  // Se houver mais de uma solicitação para o mesmo residente (ex.: uma recusada e uma nova), mostra a mais relevante.
  function linkStatusFor(elderId) { const user=currentUser(); if (user.role!=='family') return 'approved'; const statuses=db.links.filter(link=>link.userId===user.id&&link.elderId===elderId).map(link=>link.status); return ['approved','pending','rejected'].find(status=>statuses.includes(status))||'none'; }
  function hasActiveLink(userId,elderId) { return db.links.some(link=>link.userId===userId&&link.elderId===elderId&&['pending','approved'].includes(link.status)); }
  function recordTimelineItem(record) { const elder=DataService.get('elders',record.elderId); return `<article class="timeline-item"><span aria-hidden="true" class="timeline-icon ${record.category==='activity'?'':record.category==='food'?'peach':'lilac'}">${categoryIcon(record.category)}</span><div><h4>${escapeHTML(record.title)} ${record.priority?'<span class="priority-tag">IMPORTANTE</span>':''}</h4><p>${escapeHTML(record.description)}</p><div class="timeline-meta">${escapeHTML(elder?.name||'Residente')} · ${formatDate(record.dateTime,true)}</div></div></article>`; }
  function renderRoutine() { const user=currentUser(); const elders=linkedElders(); const actions=(can('recordRoutine')||can('recordIncident'))?`<button class="btn btn-primary" data-action="open-modal" data-modal="new-record">＋ Novo registro</button>`:''; const records=db.records.filter(record=>elders.some(elder=>elder.id===record.elderId)).sort((a,b)=>new Date(b.dateTime)-new Date(a.dateTime)); return `${pageHeading('Rotina e histórico','Registros organizados por data e categoria. Este espaço não é um prontuário médico.',actions)}${user.role==='family'?'<div class="inline-notice">Os registros são compartilhados pela instituição. Para esclarecer qualquer informação, envie uma mensagem à equipe.</div>':''}<section class="panel"><div class="filter-row"><input id="routine-search" class="search-field" placeholder="Buscar nos registros..." aria-label="Buscar registros"><select id="routine-elder-filter" aria-label="Filtrar por residente"><option value="all">Todos os residentes</option>${elders.map(elder=>`<option value="${escapeHTML(elder.id)}">${escapeHTML(elder.name)}</option>`).join('')}</select><select id="routine-category-filter" aria-label="Filtrar por categoria"><option value="all">Todas as categorias</option>${categoryOptions()}</select><input id="routine-date-filter" type="date" aria-label="Filtrar a partir da data"></div><div id="routine-record-list" class="record-list">${records.map(recordCard).join('')||'<div class="empty-state"><strong>Nenhum registro encontrado</strong><p>Quando houver atualizações, elas serão exibidas nesta lista.</p></div>'}</div></section>`; }
  function recordCard(record) { const elder=DataService.get('elders',record.elderId); return `<article class="record-card" data-record-id="${escapeHTML(record.id)}" data-elder-id="${escapeHTML(record.elderId)}" data-category="${escapeHTML(record.category)}" data-date="${escapeHTML(String(record.dateTime).slice(0,10))}" data-search="${escapeHTML(`${record.title} ${record.description} ${elder?.name||''} ${categoryName(record.category)}`.toLowerCase())}"><span aria-hidden="true" class="timeline-icon ${record.priority?'peach':''}">${categoryIcon(record.category)}</span><div class="record-card-main"><h3>${escapeHTML(record.title)} ${record.priority?'<span class="priority-tag">IMPORTANTE</span>':''}</h3><p>${escapeHTML(record.description)}</p>${record.observations?`<p style="margin-top:5px"><strong>Observação:</strong> ${escapeHTML(record.observations)}</p>`:''}<div class="record-card-meta"><span>${escapeHTML(elder?.name||'Residente')}</span><span>${categoryName(record.category)}</span><span>${formatDate(record.dateTime,true)}</span><span>Registrado por ${escapeHTML(record.authorName||'Equipe')}</span></div></div></article>`; }
  function renderMedia() { const elders=linkedElders(); const media=db.media.filter(item=>elders.some(elder=>elder.id===item.elderId)).sort((a,b)=>new Date(b.dateTime)-new Date(a.dateTime)); const action=can('uploadMedia')?`<button class="btn btn-primary" data-action="open-modal" data-modal="upload-media">＋ Compartilhar momento</button>`:''; return `${pageHeading('Fotos e vídeos','Momentos compartilhados pela equipe, com data e legenda.',action)}<div class="inline-notice">O sistema não usa câmera ao vivo nem vigilância. Os arquivos adicionados são apenas uma demonstração no navegador.</div><section class="panel"><div class="filter-row"><select id="media-elder-filter" aria-label="Filtrar mídia por residente"><option value="all">Todos os residentes</option>${elders.map(elder=>`<option value="${escapeHTML(elder.id)}">${escapeHTML(elder.name)}</option>`).join('')} </select><select id="media-type-filter" aria-label="Filtrar mídia por tipo"><option value="all">Fotos e vídeos</option><option value="photo">Fotos</option><option value="video">Vídeos</option></select></div><div id="media-list" class="media-grid">${media.map(mediaCard).join('')||'<div class="empty-state"><strong>Nenhum momento compartilhado ainda</strong><p>Quando a equipe publicar fotos ou vídeos, eles aparecerão nesta galeria.</p></div>'}</div></section>`; }
  function mediaCard(item) { const elder=DataService.get('elders',item.elderId); const icon=item.type==='video'?'▷':'✿'; const content=item.dataUrl?`<img src="${escapeHTML(item.dataUrl)}" alt="${escapeHTML(item.title)}" style="width:100%;height:100%;object-fit:cover">`:`<span aria-hidden="true">${icon}</span>`; return `<article class="media-card" data-media-id="${escapeHTML(item.id)}" data-elder-id="${escapeHTML(item.elderId)}" data-type="${escapeHTML(item.type)}"><div class="media-art ${mediaColor(item.color)}">${content}</div><div class="media-card-body"><h3>${escapeHTML(item.title)}</h3><p>${escapeHTML(item.caption||'Sem legenda.')}</p><small>${escapeHTML(elder?.name||'Residente')} · ${formatDate(item.dateTime,true)}</small>${can('uploadMedia')?`<button class="text-button" style="font-size:.8rem;margin-top:8px" data-action="delete-media" data-id="${escapeHTML(item.id)}">Remover mídia</button>`:''}</div></article>`; }
  function renderMessagePreview() { const msgs=db.messages.filter(msg=>linkedElders().some(elder=>elder.id===msg.elderId)).sort((a,b)=>new Date(b.dateTime)-new Date(a.dateTime)).slice(0,2); return msgs.length?msgs.map(msg=>`<div class="timeline-item"><span aria-hidden="true" class="timeline-icon lilac">▤</span><div><h4>${escapeHTML(msg.senderName)}</h4><p>${escapeHTML(msg.text)}</p><div class="timeline-meta">${formatDate(msg.dateTime,true)}</div></div></div>`).join(''):'<div class="empty-state"><strong>Nenhuma mensagem</strong><p>As conversas com a equipe aparecerão aqui.</p></div>'; }
  function renderMessages() { const elders=linkedElders(); const elder=elders.find(item=>item.id===state.activeElderId)||elders[0]; if (!elder) return `${pageHeading('Mensagens','Converse com a equipe da instituição.')}<div class="panel empty-state"><strong>Nenhum familiar vinculado</strong><p>Depois que o vínculo for aprovado, você poderá trocar mensagens.</p><button class="btn btn-primary" data-action="navigate" data-page="links">Gerenciar vínculos</button></div>`; state.activeElderId=elder.id; const messages=db.messages.filter(msg=>msg.elderId===elder.id).sort((a,b)=>new Date(a.dateTime)-new Date(b.dateTime)); const mayReply=currentUser().role==='family'||can('replyMessages'); return `${pageHeading('Mensagens','Um canal de comunicação entre a família e a instituição.')}<div class="message-layout"><aside class="conversation-list">${elders.map(item=>`<button class="conversation-item ${item.id===elder.id?'active':''}" data-action="select-conversation" data-id="${escapeHTML(item.id)}"><span class="avatar ${'avatar-peach'}">${escapeHTML(item.avatar||item.name.charAt(0))}</span><span><strong>${escapeHTML(item.name)}</strong><small>Conversa com a equipe</small></span></button>`).join('')}</aside><section class="chat-panel"><header class="chat-header"><span class="avatar avatar-green">⌂</span><div><strong>${escapeHTML(elder.name)} · Equipe</strong><small>Mensagens</small></div></header><div id="chat-messages" class="chat-messages">${messages.map(messageBubble).join('')||'<div class="empty-state"><strong>Inicie a conversa</strong><p>Envie uma mensagem para a equipe da instituição.</p></div>'}</div>${mayReply?`<form id="message-form" class="chat-compose"><input id="message-text" placeholder="Escreva uma mensagem..." maxlength="1000" required aria-label="Escreva uma mensagem"><button class="btn btn-primary" type="submit" aria-label="Enviar mensagem">Enviar →</button></form>`:'<div class="inline-notice">Sua permissão atual não permite responder mensagens.</div>'}</section></div>`; }
  function messageBubble(msg) { const mine=msg.senderId===currentUser().id; return `<article class="chat-bubble ${mine?'mine':''}"><p>${escapeHTML(msg.text)}${msg.assisted?'<br><small>Resposta registrada pela equipe em nome do residente</small>':''}</p><small>${escapeHTML(msg.senderName)} · ${formatDate(msg.dateTime,true)}</small></article>`; }
  function scrollChatToBottom() { const chat=$('#chat-messages'); if (chat) chat.scrollTop=chat.scrollHeight; }
  async function handleMessage(event) { event.preventDefault(); const text=$('#message-text').value.trim(); const elder=DataService.get('elders',state.activeElderId); if (!text || !elder) return; const user=currentUser(); if (user.role==='staff'&&!can('replyMessages')) return toast('Seu perfil não tem permissão para responder mensagens.','error'); const isFamily=user.role==='family'; const saved=await DataService.create('messages',{conversationId:`conv-${elder.id}`,elderId:elder.id,senderId:user.id,senderName:isFamily?user.name:`${user.name} · Equipe`,text,dateTime:new Date().toISOString(),assisted:false}); if (!saved) return; const input=$('#message-text'); if (input) input.value=''; renderPage(); $('#message-text')?.focus(); toast('Mensagem enviada.'); }
  function renderVideo() { const elders=linkedElders(); const elder=elders.find(item=>item.id===state.activeElderId)||elders[0]; if (!elder) return `${pageHeading('Chamada de vídeo','Simulação visual de uma chamada.')}<div class="panel empty-state"><strong>Vínculo necessário</strong><p>Para simular uma chamada, primeiro conecte sua conta a um familiar.</p></div>`; const status=state.video.status; const label={ready:'Pronto para iniciar',calling:'Chamando...',answered:'Chamada conectada · simulação',ended:'Chamada encerrada'}[status]; return `${pageHeading('Chamada de vídeo','Experimente os controles de uma chamada. Nenhuma conexão real será iniciada.')}<div class="content-grid"><section class="panel"><div class="panel-heading"><div><h2>Conversa com ${escapeHTML(elder.name)}</h2><p>Simulação visual · sem áudio ou vídeo real</p></div><span class="status-pill neutral">Simulação</span></div><div class="video-stage"><span class="video-status">● ${label}</span><div class="video-person">${escapeHTML(elder.avatar||elder.name.charAt(0))}</div></div><div class="video-controls"><button class="video-control ${state.video.mic?'':'off'}" data-action="toggle-mic"><span>${state.video.mic?'♬':'♩'}</span>${state.video.mic?'Microfone ligado':'Microfone desligado'}</button><button class="video-control ${state.video.camera?'':'off'}" data-action="toggle-camera"><span>${state.video.camera?'▣':'▧'}</span>${state.video.camera?'Câmera ligada':'Câmera desligada'}</button>${status==='ready'||status==='ended'?`<button class="video-control end" data-action="start-video"><span>☎</span>Iniciar chamada</button>`:`<button class="video-control end" data-action="end-video"><span>☎</span>Encerrar</button>`}</div></section><section class="panel"><div class="panel-heading"><div><h2>Como funciona</h2><p>Somente estados visuais para validar a interface.</p></div></div><div class="timeline"><article class="timeline-item"><span aria-hidden="true" class="timeline-icon">✓</span><div><h4>Controles interativos</h4><p>Você pode ligar/desligar os indicadores de microfone e câmera.</p></div></article><article class="timeline-item"><span aria-hidden="true" class="timeline-icon peach">!</span><div><h4>Sem conexão real</h4><p>Esta tela não acessa câmera, microfone nem utiliza WebRTC.</p></div></article><article class="timeline-item"><span aria-hidden="true" class="timeline-icon lilac">♡</span><div><h4>Combine com a instituição</h4><p>Para uma chamada real, a instituição precisaria oferecer um serviço integrado e seguro.</p></div></article></div><button class="btn btn-outline btn-full" data-action="open-modal" data-modal="schedule-video">Solicitar horário de chamada</button></section></div>`; }
  function unreadNotifications() { const user=currentUser(); return user?db.notifications.filter(item=>item.userId===user.id&&!item.read):[]; }
  function renderNotifications() { const user=currentUser(); const notifications=db.notifications.filter(item=>item.userId===user.id).sort((a,b)=>new Date(b.dateTime)-new Date(a.dateTime)); return `${pageHeading('Notificações','Avisos importantes, solicitações e atualizações relevantes.',notifications.some(item=>!item.read)?'<button class="btn btn-outline" data-action="mark-all-read">Marcar todas como lidas</button>':'')}<div class="inline-notice">Atualizações rotineiras ficam no histórico do familiar. Esta área reúne avisos importantes e notificações relevantes.</div>${notifications.length?notifications.map(notificationCard).join(''):'<section class="panel empty-state"><div class="empty-icon" aria-hidden="true">♧</div><strong>Nenhuma notificação por enquanto</strong><p>Quando houver avisos relevantes, eles aparecerão aqui.</p></section>'}`; }
  function notificationCard(item) { return `<article class="notice-card ${item.read?'':'unread'}"><span aria-hidden="true" class="notice-symbol">${item.kind==='media'?'▧':item.kind==='message'?'▤':item.kind==='routine'?'◷':'♧'}</span><div class="notice-content"><h3>${escapeHTML(item.title)}</h3><p>${escapeHTML(item.text)}</p><small>${formatDate(item.dateTime,true)}</small></div><div class="notice-actions">${item.read?'<span class="status-pill neutral">Lida</span>':`<button class="subtle-link" data-action="mark-read" data-id="${escapeHTML(item.id)}">Marcar lida</button>`}</div></article>`; }
  function renderLinks() { const user=currentUser(); if (user.role==='family') { const links=db.links.filter(link=>link.userId===user.id); return `${pageHeading('Vínculos familiares','Solicite acesso aos registros do idoso acompanhado nesta instituição.',`<button class="btn btn-primary" data-action="open-modal" data-modal="request-link">＋ Solicitar vínculo</button>`)}<div class="inline-notice">A instituição precisa aprovar cada vínculo antes que os dados do residente sejam liberados. Não compartilhe informações privadas fora das pessoas autorizadas.</div><section class="panel"><div class="panel-heading"><div><h2>Minhas solicitações</h2><p>Estado atual de cada solicitação</p></div></div>${links.length?links.map(link=>{const elder=DataService.get('elders',link.elderId),inst=DataService.get('institutions',link.institutionId);return `<div class="notice-card"><span aria-hidden="true" class="notice-symbol">♡</span><div class="notice-content"><h3>${escapeHTML(elder?.name||'Familiar')}</h3><p>${escapeHTML(inst?.name||'Instituição')} · ${escapeHTML(inst?.city||'')}</p><small>Solicitado em ${formatDate(link.createdAt)}</small></div><span class="status-pill ${link.status==='pending'?'pending':link.status==='rejected'?'rejected':''}">${link.status==='approved'?'Aprovado':link.status==='pending'?'Pendente':'Recusado'}</span></div>`}).join(''):'<div class="empty-state"><strong>Você ainda não tem vínculos</strong><p>Solicite o vínculo com a instituição onde seu familiar recebe cuidado.</p><button class="btn btn-primary" data-action="open-modal" data-modal="request-link">Solicitar vínculo</button></div>'}</section>`; }
    if (user.role==='staff'&&!can('manageLinks')) return `${pageHeading('Solicitações de vínculo','Esta área exige permissão de gestão de vínculos.')}<section class="panel empty-state"><strong>Acesso restrito</strong><p>Solicite ao administrador da instituição a permissão necessária.</p></section>`;
    const links=db.links.filter(link=>link.status==='pending'&&link.institutionId===user.institutionId); return `${pageHeading('Vínculos familiares','Revise as solicitações antes de conceder acesso aos registros.')}<div class="inline-notice">Ao aprovar, os familiares vinculados poderão ver os registros e mídias do residente. Confira as informações antes de decidir.</div><section class="panel"><div class="panel-heading"><div><h2>Solicitações pendentes</h2><p>${links.length} aguardando análise</p></div></div>${links.length?links.map(linkRow).join(''):'<div class="empty-state"><strong>Nenhuma solicitação pendente</strong><p>Quando uma família solicitar acesso, ela aparecerá aqui.</p></div>'}</section>`; }
  function linkRow(link) { const user=DataService.get('users',link.userId), elder=DataService.get('elders',link.elderId); return `<div class="notice-card"><span class="avatar avatar-lilac">${escapeHTML((user?.name||'?').charAt(0))}</span><div class="notice-content"><h3>${escapeHTML(user?.name||'Conta não encontrada')}</h3><p>${escapeHTML(user?.email||'')} solicita acesso ao perfil de ${escapeHTML(elder?.name||'residente')}.</p><small>Solicitado em ${formatDate(link.createdAt,true)}</small></div><div class="notice-actions"><button class="btn btn-outline" data-action="review-link" data-id="${escapeHTML(link.id)}" data-status="rejected">Recusar</button><button class="btn btn-primary" data-action="review-link" data-id="${escapeHTML(link.id)}" data-status="approved">Aprovar</button></div></div>`; }
  function restrictedPage(title) { return `${pageHeading(title,'Somente o administrador da equipe pode acessar esta área.')}<section class="panel empty-state"><strong>Acesso restrito</strong><p>Peça ao administrador da instituição para realizar esta ação.</p></section>`; }
  function renderStaff() { const user=currentUser(); if (!isAdmin(user)) return restrictedPage('Equipe e permissões'); const staff=db.users.filter(item=>item.role==='staff'&&!item.isAdmin&&item.institutionId===user.institutionId); const admins=db.users.filter(item=>isAdmin(item)&&item.institutionId===user.institutionId); const inst=currentInstitution(); const keys=['viewElders','recordRoutine','recordIncident','uploadMedia','replyMessages','manageLinks']; return `${pageHeading('Equipe e permissões','Cadastre funcionários e defina quais ações cada integrante pode executar.',`<button class="btn btn-primary" data-action="open-modal" data-modal="add-staff">＋ Adicionar equipe</button>`)}<div class="inline-notice">As permissões são verificadas no JavaScript para demonstrar o fluxo. Em produção, a autorização precisa ser validada também no servidor.</div><section class="panel"><div class="panel-heading"><div><h2>Permissões da equipe</h2><p>${escapeHTML(inst?.name||'Instituição')} · administradores têm acesso total: ${admins.map(item=>escapeHTML(item.name)).join(', ')||'—'}</p></div></div><div class="table-wrap"><table class="permissions-table"><thead><tr><th>Integrante</th><th>Ver residentes</th><th>Registrar rotina</th><th>Ocorrências</th><th>Publicar mídia</th><th>Responder</th><th>Gerir vínculos</th><th>Ações</th></tr></thead><tbody>${staff.map(member=>`<tr><td>${escapeHTML(member.name)}<br><small style="color:var(--muted)">${escapeHTML(member.email)}</small></td>${keys.map(key=>`<td><input type="checkbox" aria-label="${key} para ${escapeHTML(member.name)}" data-action="permission-toggle" data-user="${escapeHTML(member.id)}" data-permission="${key}" ${member.permissions?.[key]?'checked':''}></td>`).join('')}<td><button class="text-button" data-action="delete-staff" data-id="${escapeHTML(member.id)}">Remover</button></td></tr>`).join('')||'<tr><td colspan="8">Nenhum integrante cadastrado.</td></tr>'}</tbody></table></div></section>`; }
  function renderElders() { const user=currentUser(); if (!isAdmin(user)) return restrictedPage('Residentes'); const elders=db.elders.filter(elder=>elder.institutionId===user.institutionId); return `${pageHeading('Residentes','Cadastre e mantenha os perfis dos residentes da instituição.',`<button class="btn btn-primary" data-action="open-modal" data-modal="new-elder">＋ Adicionar residente</button>`)}<div class="inline-notice">Não registre diagnósticos, prescrições ou dados médicos reais neste sistema.</div><section class="panel"><div class="table-wrap"><table class="permissions-table"><thead><tr><th>Residente</th><th>Idade</th><th>Contato de emergência</th><th>Telefone</th><th>Familiares vinculados</th><th>Ações</th></tr></thead><tbody>${elders.map(elder=>`<tr><td>${escapeHTML(elder.name)}</td><td>${ageFrom(elder.birthDate)}</td><td>${escapeHTML(elder.emergencyContactName||'—')}</td><td>${escapeHTML(elder.emergencyContactPhone||'—')}</td><td>${elder.familyIds.length}</td><td><button class="text-button" data-action="view-elder" data-id="${escapeHTML(elder.id)}">Ver</button> · <button class="text-button" data-action="open-modal" data-modal="edit-elder" data-id="${escapeHTML(elder.id)}">Editar</button> · <button class="text-button" data-action="delete-elder" data-id="${escapeHTML(elder.id)}">Remover</button></td></tr>`).join('')||'<tr><td colspan="6">Nenhum residente cadastrado.</td></tr>'}</tbody></table></div></section>`; }
  // ---- Histórico (tabela audit_logs, lida só pela função list_audit_logs, restrita ao administrador) ----
  const AUDIT_LABELS = { link_requested:'Vínculo solicitado', link_approved:'Vínculo aprovado', link_rejected:'Vínculo recusado', elder_created:'Residente cadastrado', elder_updated:'Residente atualizado', elder_deleted:'Residente removido', media_deleted:'Mídia removida', staff_created:'Funcionário cadastrado', staff_deleted:'Funcionário removido', staff_permission_changed:'Permissão alterada', admin_flag_changed:'Perfil de administrador alterado' };
  async function loadAudit() {
    if (!isAdmin() || !isSupabaseConnected()) return;
    state.audit = { loading:true, rows:[], error:null }; renderPage();
    const { data, error } = await supabaseClient.rpc('list_audit_logs', { p_limit: 50 });
    state.audit = error ? { loading:false, rows:[], error:error.message } : { loading:false, rows:data || [], error:null };
    if (state.page === 'audit') renderPage();
  }
  function auditDetailsText(row) {
    const d = row.details || {};
    if (d.changed_fields) return 'Campos: ' + d.changed_fields.join(', ');
    if (d.permissions) return Object.entries(d.permissions).map(([k,v]) => `${k}: ${v ? 'sim' : 'não'}`).join(', ');
    if (d.to_status) return `${d.from_status} → ${d.to_status}`;
    if (d.elder_id) return `Residente ${d.elder_id}`;
    return '';
  }
  function renderAudit() {
    if (!isAdmin()) return restrictedPage('Histórico');
    const { loading, rows, error } = state.audit;
    const body = loading ? '<p>Carregando…</p>' : error ? `<p class="auth-error">${escapeHTML(error)}</p>` : !rows.length ? '<div class="empty-state"><strong>Nenhum evento registrado ainda</strong><p>As ações importantes da instituição aparecerão aqui.</p></div>' : `<div class="timeline">${rows.map(row => `<article class="timeline-item"><span aria-hidden="true" class="timeline-icon">☰</span><div><h4>${escapeHTML(AUDIT_LABELS[row.action] || row.action)}</h4><p>${escapeHTML(row.actor_name || 'Sistema')} · ${formatDate(row.occurred_at, true)}</p>${auditDetailsText(row) ? `<small>${escapeHTML(auditDetailsText(row))}</small>` : ''}</div></article>`).join('')}</div>`;
    return `${pageHeading('Histórico','Registro das ações importantes feitas na instituição (últimos 50 eventos).')}<section class="panel">${body}</section>`;
  }
  function renderProfile() { const user=currentUser(); return `${pageHeading('Meu perfil','Confira e atualize os dados da sua conta.')}<section class="panel"><form id="profile-form" class="form-grid" novalidate><div class="form-field"><label for="profile-name-input">Nome</label><input id="profile-name-input" value="${escapeHTML(user.name)}" required maxlength="150" autocomplete="name"></div><div class="form-field"><label for="profile-phone-input">Telefone (opcional)</label><input id="profile-phone-input" type="tel" inputmode="tel" value="${escapeHTML(user.phone||'')}" placeholder="(15) 99999-9999" maxlength="15" autocomplete="tel"></div><div class="form-field"><label for="profile-email-input">E-mail</label><input id="profile-email-input" value="${escapeHTML(user.email)}" disabled><small class="field-hint">O e-mail não pode ser alterado por aqui.</small></div><div class="form-field"><label for="profile-role-input">Perfil de acesso</label><input id="profile-role-input" value="${escapeHTML(userRoleLabel(user))}" disabled></div><div class="form-field"><label for="profile-inst-input">Instituição</label><input id="profile-inst-input" value="${escapeHTML(currentInstitution()?.name||'Não vinculada')}" disabled></div><div class="form-field full" style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn btn-primary" type="submit">Salvar alterações</button><button class="btn btn-outline" type="button" data-action="open-modal" data-modal="change-password">Alterar senha</button></div></form></section>`; }
  function showModal(title,body,actions='',eyebrow='LAÇOS') { $('#modal-title').textContent=title; $('#modal-eyebrow').textContent=eyebrow; $('#modal-body').innerHTML=body; $('#modal-actions').innerHTML=actions; $('#modal').showModal(); state.modal=title; }
  function closeModal() { $('#modal').close(); state.modal=null; }
  function modalFormField(label,idValue,type='text',placeholder='',required=true,extra='') { return `<div class="form-field"><label for="${idValue}">${label}</label><input id="${idValue}" type="${type}" placeholder="${placeholder}" ${required?'required':''} ${extra}></div>`; }
  function openModal(name,targetId) { const user=currentUser(); const elders=linkedElders(); if (name==='new-record') { if (!(can('recordRoutine')||can('recordIncident'))) return toast('Seu perfil não tem permissão para registrar a rotina.','error'); showModal('Novo registro de rotina',`<form id="new-record-form" class="form-grid"><div class="form-field full"><label for="record-elder">Residente</label><select id="record-elder" required>${elders.map(elder=>`<option value="${escapeHTML(elder.id)}">${escapeHTML(elder.name)}</option>`).join('')}</select></div><div class="form-field"><label for="record-category">Categoria</label><select id="record-category" required>${categoryOptions()}</select></div><div class="form-field"><label for="record-date">Data e horário</label><input id="record-date" type="datetime-local" value="${toLocalDateTimeInput()}" required></div>${modalFormField('Título do registro','record-title','text','Ex.: Atividade no jardim',true,'class="field-control"')}<div class="form-field full"><label for="record-description">Descrição</label><textarea id="record-description" placeholder="Descreva objetivamente o que foi observado..." required maxlength="1500"></textarea></div><div class="form-field full"><label for="record-observations">Observações adicionais (opcional)</label><textarea id="record-observations" placeholder="Informações complementares, sem diagnóstico médico." maxlength="1000"></textarea></div><div class="form-field full"><label class="check-label"><input id="record-priority" type="checkbox"> Marcar como ocorrência importante</label><small class="field-hint">Não registre diagnóstico, prescrição ou dados médicos neste sistema.</small></div></form>`,'<button class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="submit-record">Salvar registro</button>'); return; }
    if (name==='upload-media') { if (!can('uploadMedia')) return toast('Seu perfil não tem permissão para publicar mídias.','error'); showModal('Compartilhar momento',`<form id="upload-media-form" class="form-grid"><div class="form-field full"><label for="media-elder">Residente</label><select id="media-elder" required>${elders.map(elder=>`<option value="${escapeHTML(elder.id)}">${escapeHTML(elder.name)}</option>`).join('')}</select></div><div class="form-field"><label for="media-type">Tipo</label><select id="media-type"><option value="photo">Foto</option><option value="video">Vídeo (simulado)</option></select></div><div class="form-field"><label for="media-date">Data e horário</label><input id="media-date" type="datetime-local" value="${toLocalDateTimeInput()}" required></div><div class="form-field full"><label for="media-title">Título</label><input id="media-title" placeholder="Ex.: Tarde no jardim" required maxlength="100"></div><div class="form-field full"><label for="media-caption">Legenda</label><textarea id="media-caption" placeholder="Conte brevemente sobre este momento..." maxlength="500"></textarea></div><div class="form-field full"><label for="media-file">Arquivo de imagem (opcional)</label><input id="media-file" type="file" accept="image/*"><small class="field-hint">Prévia antes de publicar. Arquivos podem ficar apenas na memória desta sessão.</small><div id="media-preview" class="media-art hidden"></div></div></form>`,'<button class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="submit-media">Publicar momento</button>'); return; }
    if (name==='request-link') { const available=db.elders.filter(elder=>!elder.familyIds.includes(user.id)&&!hasActiveLink(user.id,elder.id)); showModal('Solicitar vínculo familiar',`<form id="request-link-form" class="form-grid"><div class="form-field full"><label for="link-elder">Idoso</label><select id="link-elder" required><option value="">Selecione um residente</option>${available.map(elder=>`<option value="${escapeHTML(elder.id)}">${escapeHTML(elder.name)}</option>`).join('')}</select></div><div class="form-field full"><p class="field-hint">Instituição: ${escapeHTML(currentInstitution()?.name||'a instituição')}. O acesso só será liberado depois da aprovação da equipe ou do administrador.</p></div></form>`,'<button class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="submit-link">Enviar solicitação</button>'); return; }
    if (name==='new-elder') { if (!isAdmin(user)) return toast('Somente o administrador pode criar perfis de residentes.','error'); showModal('Adicionar residente',`<form id="new-elder-form" class="form-grid">${modalFormField('Nome completo','elder-name','text','Nome do residente')}<div class="form-field"><label for="elder-birth">Data de nascimento (opcional)</label><input id="elder-birth" type="date"></div><div class="form-field"><label for="elder-contact-name">Nome do contato de emergência</label><input id="elder-contact-name" placeholder="Ex.: Mariana Oliveira" required maxlength="150" autocomplete="off"></div><div class="form-field"><label for="elder-contact-phone">Telefone do contato</label><input id="elder-contact-phone" type="tel" inputmode="tel" placeholder="(15) 99999-9999" required maxlength="15" autocomplete="off"></div><div class="form-field full"><label for="elder-observations">Observações gerais (opcional)</label><textarea id="elder-observations" placeholder="Preferências e informações gerais, sem dados médicos."></textarea></div></form>`,'<button class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="submit-elder">Criar perfil</button>'); return; }
    if (name==='edit-elder') { if (!isAdmin(user)) return toast('Acesso restrito.','error'); const elder=DataService.get('elders',targetId); if (!elder||elder.institutionId!==user.institutionId) return toast('Perfil não encontrado.','error'); showModal('Editar residente',`<form id="edit-elder-form" class="form-grid">${modalFormField('Nome completo','edit-elder-name','text','Nome do residente',true,`value="${escapeHTML(elder.name)}"`)}<div class="form-field"><label for="edit-elder-birth">Data de nascimento (opcional)</label><input id="edit-elder-birth" type="date" value="${escapeHTML(elder.birthDate||'')}"></div><div class="form-field"><label for="edit-elder-contact-name">Nome do contato de emergência</label><input id="edit-elder-contact-name" value="${escapeHTML(elder.emergencyContactName||'')}" placeholder="Ex.: Mariana Oliveira" required maxlength="150" autocomplete="off"></div><div class="form-field"><label for="edit-elder-contact-phone">Telefone do contato</label><input id="edit-elder-contact-phone" type="tel" inputmode="tel" value="${escapeHTML(elder.emergencyContactPhone||'')}" placeholder="(15) 99999-9999" required maxlength="15" autocomplete="off"></div><div class="form-field full"><label for="edit-elder-observations">Observações gerais (opcional)</label><textarea id="edit-elder-observations" placeholder="Preferências e informações gerais, sem dados médicos.">${escapeHTML(elder.observations||'')}</textarea></div></form>`,`<button class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="submit-elder-edit" data-id="${escapeHTML(elder.id)}">Salvar alterações</button>`); return; }
    if (name==='add-staff') { if (!isAdmin(user)) return toast('Acesso restrito.','error'); showModal('Adicionar integrante da equipe',`<form id="add-staff-form" class="form-grid">${modalFormField('Nome completo','staff-name','text','Nome do integrante')}${modalFormField('E-mail','staff-email','email','equipe@instituicao.com.br')}<div class="form-field full"><label for="staff-password">Senha provisória</label><input id="staff-password" type="password" placeholder="Mínimo de 6 caracteres e um número" required></div></form><p class="field-hint">A conta criada será associada à instituição atual e terá permissões mínimas; o administrador poderá ajustá-las. Nenhum e-mail é enviado: informe a senha provisória ao funcionário, que poderá trocá-la em "Alterar senha".</p>`,'<button class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="submit-staff">Criar conta</button>'); return; }
    if (name==='change-password') { showModal('Alterar senha',`<form id="change-password-form" class="form-grid" novalidate><div class="form-field full"><label for="pw-current">Senha atual</label><input id="pw-current" type="password" autocomplete="current-password" required></div><div class="form-field full"><label for="pw-new">Nova senha</label><input id="pw-new" type="password" autocomplete="new-password" placeholder="Mínimo de 6 caracteres e 1 número" required></div><div class="form-field full"><label for="pw-confirm">Confirme a nova senha</label><input id="pw-confirm" type="password" autocomplete="new-password" required></div><button type="submit" hidden>Salvar</button></form>`,'<button class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="submit-password">Salvar nova senha</button>','CONTA'); return; }
    if (name==='schedule-video') { showModal('Solicitar horário de chamada',`<form id="schedule-video-form" class="form-grid"><div class="form-field"><label for="video-date">Data sugerida</label><input id="video-date" type="date" min="${new Date().toISOString().slice(0,10)}" required></div><div class="form-field"><label for="video-time">Horário sugerido</label><input id="video-time" type="time" required></div><div class="form-field full"><label for="video-note">Observação (opcional)</label><textarea id="video-note" placeholder="Alguma preferência de horário?"></textarea></div></form><p class="field-hint">O pedido fica registrado no sistema; a confirmação do horário depende da instituição.</p>`,'<button class="btn btn-outline" data-action="close-modal">Cancelar</button><button class="btn btn-primary" data-action="submit-video-request">Registrar pedido</button>'); return; }
  }
  async function submitRecord() { const form=$('#new-record-form'); if (!form?.reportValidity()) return; const elderId=$('#record-elder').value, category=$('#record-category').value, title=$('#record-title').value.trim(), description=$('#record-description').value.trim(), dateTime=$('#record-date').value, observations=$('#record-observations').value.trim(), priority=$('#record-priority').checked; if (category==='incident'&&!can('recordIncident')) return toast('Seu perfil não pode registrar ocorrências importantes.','error'); const user=currentUser(), elder=DataService.get('elders',elderId); if (!elder||!canSeeElder(elder)) return toast('Você não tem acesso a este perfil.','error'); const saved=await DataService.create('records',{elderId,category,title,description,dateTime,observations,priority,authorId:user.id,authorName:user.name,createdAt:new Date().toISOString()}); if (!saved) return; if (priority||category==='incident') toast('Registro salvo e notificação importante criada.'); else toast('Registro de rotina salvo.'); closeModal(); state.page='routine'; renderWorkspace(); }
  async function submitMedia() {
    const form=$('#upload-media-form'); if (!form?.reportValidity()) return;
    const elderId=$('#media-elder').value, title=$('#media-title').value.trim(), caption=$('#media-caption').value.trim(), type=$('#media-type').value, dateTime=$('#media-date').value, file=$('#media-file').files[0];
    const elder=DataService.get('elders',elderId);
    if (!can('uploadMedia')||!elder||!canSeeElder(elder)) return toast('Você não tem permissão para publicar neste perfil.','error');
    if (isSupabaseConnected()) {
      let storageKey = null;
      if (file) {
        if (!file.type.startsWith('image/')) return toast('Selecione um arquivo de imagem válido.','error');
        if (file.size>2*1024*1024) return toast('A imagem deve ter até 2 MB.','error');
        storageKey = `${elderId}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g,'_')}`;
        const {error:uploadError}=await supabaseClient.storage.from(SUPABASE_MEDIA_BUCKET).upload(storageKey,file,{upsert:false,contentType:file.type});
        if (uploadError) return remoteWriteError('Envio da mídia',uploadError);
      }
      const item=await DataService.create('media',{elderId,title,caption,type,dateTime,color:MEDIA_COLORS[db.media.length%MEDIA_COLORS.length],authorId:currentUser().id,storageKey,dataUrl:null});
      // Se o banco recusar o registro, apaga o arquivo já enviado para não deixar imagem órfã no Storage.
      if (!item) { await removeStoredFiles([storageKey]); return; }
      if (storageKey) await resolveMediaUrls([item]);
      closeModal(); renderWorkspace(); toast('Momento compartilhado.');
      return;
    }
  }
  async function submitLink() { const form=$('#request-link-form'); if (!form?.reportValidity()) return; const user=currentUser(), elder=DataService.get('elders',$('#link-elder').value); if (!elder || !db.institutions.some(inst=>inst.id===elder.institutionId)) return toast('Selecione um residente válido desta instituição.','error'); if (hasActiveLink(user.id,elder.id)) return toast('Você já possui uma solicitação ativa para este perfil.','error'); const link=await DataService.create('links',{userId:user.id,elderId:elder.id,institutionId:elder.institutionId,status:'pending',createdAt:new Date().toISOString(),reviewedBy:null}); if (!link) return; closeModal(); renderWorkspace(); toast('Solicitação enviada. O acesso depende da aprovação da instituição.'); }
  async function submitElder() { if (!isAdmin()) return toast('Acesso restrito.','error'); const form=$('#new-elder-form'); if (!form?.reportValidity()) return; const user=currentUser(), name=$('#elder-name').value.trim(); if (!name) return toast('Informe o nome do residente.','error'); const contactName=$('#elder-contact-name').value.trim(), contactPhone=formatPhone($('#elder-contact-phone').value); if (!contactName) return toast('Informe o nome do contato de emergência.','error'); if (!validPhone(contactPhone)) return toast('Informe um telefone válido com DDD, por exemplo (15) 99999-9999.','error'); const elder=await DataService.create('elders',{name,birthDate:$('#elder-birth').value||null,institutionId:user.institutionId,observations:$('#elder-observations').value.trim(),emergencyContactName:contactName,emergencyContactPhone:contactPhone,avatar:name.charAt(0).toUpperCase(),familyIds:[],createdAt:new Date().toISOString()}); if (!elder) return; closeModal(); state.activeElderId=elder.id; renderWorkspace(); toast('Perfil criado. Nenhum familiar tem acesso até um vínculo ser aprovado.'); }
  // Contas de equipe são criadas/removidas por funções SQL no banco (admin_create_staff/admin_delete_staff),
  // que só o administrador consegue executar. Nenhuma chave administrativa fica no navegador.
  async function callAdminStaff(functionName,params) {
    const {data,error}=await supabaseClient.rpc(functionName,params);
    if (error) throw new Error(error.message?.includes('function')&&error.message?.includes('not')?'Função não encontrada no Supabase. Execute os scripts SQL do projeto no Supabase.':(error.message||'Não foi possível concluir a operação.'));
    return data;
  }
  async function submitStaff() { if (!isAdmin()) return toast('Acesso restrito.','error'); const form=$('#add-staff-form'); if (!form?.reportValidity()) return; const name=$('#staff-name').value.trim(), email=$('#staff-email').value.trim().toLowerCase(), password=$('#staff-password').value; if (!name||!validEmail(email)||!validPassword(password)) return toast('Confira nome, e-mail e senha (6 caracteres e um número).','error'); { const button=$('[data-action=\"submit-staff\"]'); if (button) button.disabled=true; try { const created=await callAdminStaff('admin_create_staff',{p_name:name,p_email:email,p_password:password}); db.users=(db.users||[]).filter(item=>item.id!==created.id).concat(fromDbRow('users',created)); closeModal(); renderWorkspace(); toast(`Conta de equipe criada para ${created.name}. Informe a senha provisória ao funcionário e ajuste as permissões.`); } catch (error) { toast(error.message,'error'); if (button) button.disabled=false; } } }
  async function submitElderEdit(elderId) { const form=$('#edit-elder-form'); if (!form?.reportValidity()) return; const user=currentUser(), elder=DataService.get('elders',elderId); if (!isAdmin(user)||!elder||elder.institutionId!==user.institutionId) return toast('Você não tem permissão para editar este perfil.','error'); const name=$('#edit-elder-name').value.trim(); if (!name) return toast('Informe o nome do residente.','error'); const contactName=$('#edit-elder-contact-name').value.trim(), contactPhone=formatPhone($('#edit-elder-contact-phone').value); if (!contactName) return toast('Informe o nome do contato de emergência.','error'); if (!validPhone(contactPhone)) return toast('Informe um telefone válido com DDD, por exemplo (15) 99999-9999.','error'); const updated=await DataService.update('elders',elderId,{name,avatar:name.charAt(0).toUpperCase(),birthDate:$('#edit-elder-birth').value||null,emergencyContactName:contactName,emergencyContactPhone:contactPhone,observations:$('#edit-elder-observations').value.trim()}); if (!updated) return; closeModal(); renderWorkspace(); toast('Perfil do residente atualizado.'); }
  async function deleteElder(elderId) { const user=currentUser(), elder=DataService.get('elders',elderId); if (!isAdmin(user)||!elder||elder.institutionId!==user.institutionId) return toast('Você não tem permissão para remover este perfil.','error'); /* O banco remove os dados dependentes (ON DELETE CASCADE); as linhas abaixo apenas sincronizam a tela. */ if (!window.confirm(`Remover o perfil de ${elder.name}? Registros, mídias, mensagens e vínculos deste residente também serão removidos.`)) return; const storageKeys=db.media.filter(item=>item.elderId===elderId).map(item=>item.storageKey); if (!(await DataService.remove('elders',elderId))) return; void removeStoredFiles(storageKeys); db.records=db.records.filter(item=>item.elderId!==elderId); db.media=db.media.filter(item=>item.elderId!==elderId); db.messages=db.messages.filter(item=>item.elderId!==elderId); db.links=db.links.filter(item=>item.elderId!==elderId); db.notifications=db.notifications.filter(item=>item.elderId!==elderId); db.videoAppointments=db.videoAppointments.filter(item=>item.elderId!==elderId); if (state.activeElderId===elderId) state.activeElderId=linkedElders()[0]?.id||null; renderWorkspace(); toast('Perfil do residente removido.'); }
  async function deleteStaff(userId) { const user=currentUser(), member=DataService.get('users',userId); if (!member||member.role!=='staff'||member.isAdmin||!isAdmin(user)||member.institutionId!==user.institutionId) return toast('Você não tem permissão para remover este integrante.','error'); if (!window.confirm(`Remover a conta de ${member.name}? A conta de acesso será excluída definitivamente.`)) return; try { await callAdminStaff('admin_delete_staff',{p_user_id:userId}); } catch (error) { return toast(error.message,'error'); } db.users=db.users.filter(item=>item.id!==userId); renderWorkspace(); toast('Conta da equipe removida.'); }
  async function saveProfile(event) {
    event.preventDefault(); const user=currentUser(); if (!user) return;
    const name=$('#profile-name-input').value.trim(), phoneRaw=$('#profile-phone-input').value.trim(), phone=phoneRaw?formatPhone(phoneRaw):null;
    if (!name) return toast('Informe seu nome.','error');
    if (phone && !validPhone(phone)) return toast('Informe um telefone válido com DDD, por exemplo (15) 99999-9999.','error');
    if (isSupabaseConnected()) {
      // A RLS pode ignorar a atualização sem gerar erro; por isso conferimos as linhas devolvidas.
      const {data,error}=await supabaseClient.from('users').update({name,phone}).eq('id',user.id).select('id');
      if (error) return remoteWriteError('Atualização do perfil',error);
      if (!data?.length) return toast('Não foi possível atualizar o perfil. Confira as permissões (RLS) no Supabase.','error');
      Object.assign(user,{name,phone});
    }
    renderWorkspace(); toast('Perfil atualizado.');
  }
  async function submitPassword() {
    const form=$('#change-password-form'); if (!form) return; const user=currentUser();
    const current=$('#pw-current').value, next=$('#pw-new').value, confirm=$('#pw-confirm').value;
    if (!current) return toast('Informe sua senha atual.','error');
    if (!validPassword(next)) return toast('A nova senha precisa ter pelo menos 6 caracteres e um número.','error');
    if (next!==confirm) return toast('A confirmação não confere com a nova senha.','error');
    if (next===current) return toast('A nova senha precisa ser diferente da atual.','error');
    if (isSupabaseConnected()) {
      const {error:authError}=await supabaseClient.auth.signInWithPassword({email:user.email,password:current});
      if (authError) return toast(authError.status===429?friendlyAuthError(authError):'A senha atual está incorreta.','error');
      const {error}=await supabaseClient.auth.updateUser({password:next});
      if (error) return toast(friendlyAuthError(error),'error');
    }
    closeModal(); toast('Senha alterada com sucesso.');
  }
  async function submitVideoRequest() { const form=$('#schedule-video-form'); if (!form?.reportValidity()) return; const date=$('#video-date').value, time=$('#video-time').value; const saved=await DataService.create('videoAppointments',{userId:currentUser().id,elderId:state.activeElderId,date,time,note:$('#video-note').value.trim(),status:'pending',createdAt:new Date().toISOString()}); if (!saved) return; closeModal(); toast('Pedido de horário registrado.'); }
  async function reviewLink(linkId,status) { const link=DataService.get('links',linkId); if (!link||link.status!=='pending') return; const user=currentUser(); if (!(user.role==='staff'&&can('manageLinks')&&user.institutionId===link.institutionId)) return toast('Você não tem permissão para revisar este vínculo.','error'); const elder=DataService.get('elders',link.elderId); if (!(await DataService.update('links',linkId,{status,reviewedBy:user.id,reviewedAt:new Date().toISOString()}))) return; if (status==='approved'&&elder&&!elder.familyIds.includes(link.userId)) elder.familyIds.push(link.userId); if (status==='rejected'&&elder) elder.familyIds=elder.familyIds.filter(idValue=>idValue!==link.userId); toast(status==='approved'?'Vínculo aprovado. A família agora pode acessar os registros.':'Solicitação recusada.'); renderWorkspace(); }
  async function togglePermission(input) {
    const userId=input.dataset.user, permission=input.dataset.permission, checked=input.checked;
    const user=currentUser(), member=DataService.get('users',userId);
    // Em caso de recusa, a caixa volta ao estado anterior para não mostrar uma permissão que não foi salva.
    const revert=()=>{ input.checked=!checked; };
    if (!member||member.role!=='staff'||member.isAdmin||!(isAdmin(user)&&member.institutionId===user.institutionId)) { revert(); return toast('Você não tem permissão para alterar este acesso.','error'); }
    if (!isSupabaseConnected()) { revert(); return remoteUnavailable(); }
    input.disabled=true;
    try {
      const {error}=await supabaseClient.rpc('admin_set_staff_permission',{p_user_id:userId,p_permission:permission,p_enabled:checked});
      if (error) { revert(); return remoteWriteError('Atualização de permissão',error); }
      member.permissions={...(member.permissions||{}),[permission]:checked}; toast('Permissão atualizada.');
    } finally { input.disabled=false; }
  }
  function applyRoutineFilters() { const query=($('#routine-search')?.value||'').trim().toLowerCase(), elder=$('#routine-elder-filter')?.value||'all', category=$('#routine-category-filter')?.value||'all', date=$('#routine-date-filter')?.value||''; const cards=$$('#routine-record-list .record-card'); if (!cards.length) return; let visible=0; cards.forEach(card=>{const show=(!query||card.dataset.search.includes(query))&&(elder==='all'||card.dataset.elderId===elder)&&(category==='all'||card.dataset.category===category)&&(!date||card.dataset.date>=date); card.classList.toggle('hidden',!show); if(show)visible++;}); const list=$('#routine-record-list'); let empty=$('#routine-filter-empty'); if (!visible) { if(!empty){empty=document.createElement('div');empty.id='routine-filter-empty';empty.className='empty-state';empty.innerHTML='<strong>Nenhum registro encontrado</strong><p>Altere os filtros ou tente outra busca.</p>';list.append(empty);} } else empty?.remove(); }
  function applyMediaFilters() { const elder=$('#media-elder-filter')?.value||'all', type=$('#media-type-filter')?.value||'all'; $$('#media-list .media-card').forEach(card=>card.classList.toggle('hidden',!(elder==='all'||card.dataset.elderId===elder)||!(type==='all'||card.dataset.type===type))); }
  function viewElder(elderId) { const elder=DataService.get('elders',elderId); if (!elder||!canSeeElder(elder)) return toast('O vínculo precisa estar aprovado para acessar esse perfil.','error'); const inst=DataService.get('institutions',elder.institutionId); const records=db.records.filter(item=>item.elderId===elder.id).sort((a,b)=>new Date(b.dateTime)-new Date(a.dateTime)).slice(0,5); const media=db.media.filter(item=>item.elderId===elder.id).slice(0,3); const body=`<div style="display:flex;align-items:center;gap:14px;margin-bottom:20px"><div class="elder-photo">${escapeHTML(elder.avatar||elder.name.charAt(0))}</div><div><h3 style="margin:0 0 4px">${escapeHTML(elder.name)}</h3><p style="margin:0;font-size:.78rem">${ageFrom(elder.birthDate)}</p></div></div><div class="modal-detail-grid"><div class="detail-tile"><small>Instituição</small><strong>${escapeHTML(inst?.name||'—')}</strong></div><div class="detail-tile"><small>Data de nascimento</small><strong>${elder.birthDate?formatDate(`${elder.birthDate}T12:00:00`):'Não informada'}</strong></div></div><h3 style="margin:20px 0 8px;font-size:.9rem">Observações gerais</h3><p>${escapeHTML(elder.observations||'Nenhuma observação geral registrada.')}</p><h3 style="margin:20px 0 8px;font-size:.9rem">Contato de emergência</h3><p>${escapeHTML(emergencyContactText(elder)||'Não informado')}</p><h3 style="margin:20px 0 8px;font-size:.9rem">Registros recentes</h3>${records.map(recordTimelineItem).join('')||'<p>Nenhum registro publicado.</p>'}<h3 style="margin:20px 0 8px;font-size:.9rem">Momentos compartilhados</h3>${media.length?`<div class="media-grid">${media.map(mediaCard).join('')}</div>`:'<p>Nenhuma mídia compartilhada.</p>'}`; showModal('Perfil do residente',body,'<button class="btn btn-outline" data-action="close-modal">Fechar</button><button class="btn btn-primary" data-action="navigate-elder" data-page="routine" data-id="'+escapeHTML(elder.id)+'">Ver histórico completo</button>'); }

  document.addEventListener('click',event=>{ const control=event.target.closest('[data-action]'); if (!control) return; const action=control.dataset.action; if (action!=='toggle-account-menu') closeAccountMenu(); if (control.tagName==='A'&&control.getAttribute('href')==='#inicio') { event.preventDefault(); } switch(action) {
    case 'show-public': showPublic(); break; case 'show-login': showAuth('login'); break; case 'show-signup': showAuth('signup'); break; case 'logout': logout(); break; case 'navigate': navigate(control.dataset.page); break; case 'navigate-elder': state.activeElderId=control.dataset.id; closeModal(); navigate(control.dataset.page); break; case 'toggle-sidebar': setSidebarOpen(!$('#sidebar').classList.contains('open')); break; case 'close-sidebar': setSidebarOpen(false); break; case 'toggle-password': { const input=$('#'+control.dataset.target); input.type=input.type==='password'?'text':'password'; control.setAttribute('aria-label',input.type==='password'?'Mostrar senha':'Ocultar senha'); break; } case 'open-modal': openModal(control.dataset.modal,control.dataset.id); break; case 'close-modal': closeModal(); break; case 'view-elder': viewElder(control.dataset.id); break; case 'review-link': withBusy(control,()=>reviewLink(control.dataset.id,control.dataset.status)); break; case 'select-conversation': state.activeElderId=control.dataset.id; renderPage(); break; case 'mark-read': withBusy(control,async()=>{ if (await DataService.update('notifications',control.dataset.id,{read:true})) renderWorkspace(); }); break; case 'mark-all-read': withBusy(control,async()=>{ const ids=unreadNotifications().map(item=>item.id); if (!(await DataService.updateMany('notifications',ids,{read:true}))) return; renderWorkspace(); toast('Todas as notificações foram marcadas como lidas.'); }); break; case 'toggle-mic': state.video.mic=!state.video.mic; renderPage(); break; case 'toggle-camera': state.video.camera=!state.video.camera; renderPage(); break; case 'start-video': state.video.status='calling'; renderPage(); toast('Chamada simulada iniciada. Nenhum dispositivo foi acessado.'); break; case 'end-video': state.video.status='ended'; renderPage(); toast('Chamada simulada encerrada.'); break; case 'submit-record': withBusy(control,submitRecord); break; case 'submit-media': withBusy(control,submitMedia); break; case 'submit-link': withBusy(control,submitLink); break; case 'submit-elder': withBusy(control,submitElder); break; case 'submit-elder-edit': withBusy(control,()=>submitElderEdit(control.dataset.id)); break; case 'delete-elder': withBusy(control,()=>deleteElder(control.dataset.id)); break; case 'delete-staff': withBusy(control,()=>deleteStaff(control.dataset.id)); break; case 'submit-staff': submitStaff(); break; case 'submit-video-request': withBusy(control,submitVideoRequest); break; case 'delete-media': { if(!can('uploadMedia'))return toast('Permissão insuficiente.','error'); if(window.confirm('Remover esta mídia?')) withBusy(control,async()=>{ const item=DataService.get('media',control.dataset.id); if (!(await DataService.remove('media',control.dataset.id))) return; /* O arquivo só é apagado depois que o banco aceita a exclusão do registro. */ void removeStoredFiles([item?.storageKey]); renderWorkspace(); toast('Mídia removida.'); }); break; } case 'open-profile': navigate('profile'); break; case 'toggle-account-menu': toggleAccountMenu(); break; case 'account-profile': navigate('profile'); break; case 'account-password': openModal('change-password'); break; case 'submit-password': withBusy(control,submitPassword); break;
  }});
  // Os formulários nunca são enviados pelo navegador; o botão de envio fica desabilitado enquanto o Supabase responde.
  document.addEventListener('submit',event=>{ const handlers={'login-form':handleLogin,'signup-form':handleSignup,'message-form':handleMessage,'profile-form':saveProfile}; const form=event.target; if (form.id==='change-password-form') { event.preventDefault(); withBusy($('[data-action="submit-password"]'),submitPassword); return; } const handler=handlers[form.id]; if (!handler) return; event.preventDefault(); withBusy(form.querySelector('button[type="submit"]'),()=>handler(event)); });
  document.addEventListener('input',event=>{ if (['elder-contact-phone','edit-elder-contact-phone','profile-phone-input'].includes(event.target.id)) event.target.value=formatPhone(event.target.value); if (event.target.closest('#routine-search')||event.target.closest('#routine-date-filter')) applyRoutineFilters(); if(event.target.id==='media-file'){ const file=event.target.files[0],preview=$('#media-preview'); if(file&&file.type.startsWith('image/')&&file.size<=2*1024*1024){const reader=new FileReader();reader.onload=()=>{preview.innerHTML=`<img src="${reader.result}" alt="Prévia da imagem" style="width:100%;height:180px;object-fit:contain">`;preview.classList.remove('hidden');};reader.readAsDataURL(file);}else{preview.classList.add('hidden');preview.innerHTML='';}} });
  document.addEventListener('change',event=>{ if(event.target.id==='routine-elder-filter'||event.target.id==='routine-category-filter')applyRoutineFilters(); if(event.target.id==='media-elder-filter'||event.target.id==='media-type-filter')applyMediaFilters(); if(event.target.matches('[data-action="permission-toggle"]'))togglePermission(event.target); });
  document.addEventListener('click',event=>{ if (!event.target.closest('.account-menu')) closeAccountMenu(); });
  document.addEventListener('keydown',event=>{
    if (event.key!=='Escape') return;
    if (!$('#account-menu')?.classList.contains('hidden')) { toggleAccountMenu(false); $('#topbar-avatar')?.focus(); return; }
    if ($('#sidebar').classList.contains('open')) { setSidebarOpen(false); $('.mobile-menu')?.focus(); }
  });
  $('#modal').addEventListener('click',event=>{if(event.target===$('#modal'))closeModal();});
  $('#modal').addEventListener('close',()=>{ state.modal=null; });
  $('#login-form').addEventListener('reset',()=>clearValidation($('#login-form')));
  async function startApplication() {
    try {
      await loadSupabaseLibrary();
      supabaseClient = window.supabase.createClient(SUPABASE_URL.trim(), SUPABASE_KEY.trim(), {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
      const {data,error}=await supabaseClient.auth.getSession();
      if (error) throw error;
      if (data.session?.user) await loadRemoteWorkspace(data.session.user);
      supabaseClient.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT' && state.user) { resetSession(); showPublic(); }
      });
      // As URLs das imagens expiram em 1 hora; renova antes disso para não quebrar as fotos em sessões longas.
      window.setInterval(async () => {
        if (!state.user || !db.media.some(item => item.storageKey)) return;
        await resolveMediaUrls();
        if (['dashboard','media'].includes(state.page)) renderPage();
      }, (SIGNED_URL_SECONDS - 600) * 1000);
      console.info('[Laços/Supabase] Conectado. Dados e permissões vêm do Supabase.');
    } catch (error) {
      console.error('[Laços/Supabase] Falha de inicialização:',error);
      showPublic();
      toast('Não foi possível conectar ao Supabase. Confira a URL e a chave do projeto.','error');
    }
  }

  void startApplication();
})();
