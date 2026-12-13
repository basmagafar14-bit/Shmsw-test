/* shmsw admin dashboard.
   Plain browser JS, no build step. All data is rendered with textContent (never innerHTML),
   and every privileged action goes through admin-only RPCs / RLS policies in the database —
   hiding a button here is a convenience, not the security boundary. */
(() => {
'use strict';

const cfg = window.SHMSW_CONFIG;
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
});

/* ------------------------------------------------------------------ constants */
const ADMIN_ROLES = new Set(['owner', 'super_admin', 'admin']);
const ROLE_LABEL = {
  owner: 'المالك', super_admin: 'مشرف عام', admin: 'أدمن', moderator: 'مشرف',
  verified_expert: 'خبير موثّق', mentor: 'مرشد', premium: 'مميّز', member: 'عضو', new_member: 'عضو جديد',
};
const PRESETS = [
  { id: 'openai', label: 'OpenAI', type: 'openai_compatible', base: 'https://api.openai.com/v1' },
  { id: 'openrouter', label: 'OpenRouter', type: 'openai_compatible', base: 'https://openrouter.ai/api/v1' },
  { id: 'groq', label: 'Groq', type: 'openai_compatible', base: 'https://api.groq.com/openai/v1' },
  { id: 'deepseek', label: 'DeepSeek', type: 'openai_compatible', base: 'https://api.deepseek.com/v1' },
  { id: 'together', label: 'Together AI', type: 'openai_compatible', base: 'https://api.together.xyz/v1' },
  { id: 'mistral', label: 'Mistral', type: 'openai_compatible', base: 'https://api.mistral.ai/v1' },
  { id: 'xai', label: 'xAI', type: 'openai_compatible', base: 'https://api.x.ai/v1' },
  { id: 'anthropic', label: 'Anthropic', type: 'anthropic', base: '' },
  { id: 'gemini', label: 'Google Gemini', type: 'gemini', base: '' },
  { id: 'custom', label: 'مزوّد آخر (متوافق مع OpenAI)', type: 'openai_compatible', base: '' },
];
const MODEL_COLS = 'id, display_name, slug, provider_type, base_url, model_id, key_hint, supports_vision, max_output_tokens, input_price_per_1m, output_price_per_1m, is_active, is_default, sort_order, created_at';
const LOG_PAGE = 50;
const USER_PAGE = 30;

const state = { me: null, range: 30, nav: 0, userSearch: '', userPage: 0, names: new Map() };

/* ------------------------------------------------------------------ dom helpers */
const $ = (s, r = document) => r.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';

function append(el, kids) {
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
}
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  let value;
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'value') value = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, kids);
  if (value !== undefined) el.value = value;
  return el;
}
function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(NS, tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  append(el, kids);
  return el;
}

const ICONS = {
  pulse: 'M3 12h3l3-8 4 16 3-8h5',
  cube: 'M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 21v-2a4 4 0 0 0-3-3.9 M16 3.1a4 4 0 0 1 0 7.8',
  sliders: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  list: 'M8 6h13 M8 12h13 M8 18h13 M3 6h.01 M3 12h.01 M3 18h.01',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10 M12 1v2 M12 21v2 M4.2 4.2l1.4 1.4 M18.4 18.4l1.4 1.4 M1 12h2 M21 12h2 M4.2 19.8l1.4-1.4 M18.4 5.6l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
  plus: 'M12 5v14 M5 12h14',
  play: 'M6 4l14 8-14 8z',
  edit: 'M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  trash: 'M3 6h18 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2 M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6',
  star: 'M12 2l3 7 7 .6-5.3 4.7 1.6 7.2L12 17.8 5.7 21.5l1.6-7.2L2 9.6 9 9z',
};
function icon(name) {
  return svg('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    svg('path', { d: ICONS[name] }));
}
function logo(size = 32) {
  return svg('svg', { viewBox: '0 0 32 32', width: size, height: size, 'aria-hidden': 'true' },
    svg('rect', { width: 32, height: 32, rx: 8, fill: '#0e1a3d', stroke: 'rgba(120,140,200,.35)' }),
    svg('rect', { x: 9, y: 13, width: 3, height: 6, rx: 1.5, fill: '#3a9ae8' }),
    svg('rect', { x: 14.5, y: 8, width: 3, height: 16, rx: 1.5, fill: '#ffffff' }),
    svg('rect', { x: 20, y: 11, width: 3, height: 10, rx: 1.5, fill: '#3a9ae8' }));
}

/* ------------------------------------------------------------------ formatting */
const nf = new Intl.NumberFormat('en-US');
const fmt = (n) => nf.format(Math.round(Number(n) || 0));
function compact(n) {
  n = Number(n) || 0;
  const t = (v, s) => v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2).replace(/\.?0+$/, '') + s;
  if (n >= 1e9) return t(n / 1e9, 'B');
  if (n >= 1e6) return t(n / 1e6, 'M');
  if (n >= 1e3) return t(n / 1e3, 'K');
  return String(Math.round(n));
}
function money(n) {
  n = Number(n) || 0;
  if (n === 0) return '$0';
  if (n < 1) return '$' + n.toFixed(4);
  return '$' + n.toFixed(n >= 100 ? 0 : 2);
}
const dtf = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' });
const dayf = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtDT = (iso) => (iso ? dtf.format(new Date(iso)) : '—');
const fmtDay = (d) => dayf.format(new Date(`${d}T00:00:00Z`));
const num = (v) => { const s = String(v ?? '').trim(); if (s === '') return null; const n = Number(s); return Number.isFinite(n) ? n : NaN; };
const roleLabel = (r) => ROLE_LABEL[r] || r;

const ERR_MAP = [
  [/not authorized|permission denied|42501|only the owner|only the owner or a super admin/i, 'لا تملك صلاحية لهذه العملية'],
  [/ai_models_slug_key|models.*slug.*already|duplicate key.*ai_models/i, 'هذا المعرّف مستخدم لنموذج آخر، اختر معرّفاً مختلفاً'],
  [/plans_slug_key|duplicate key.*plans/i, 'هذا المعرّف مستخدم لخطة أخرى'],
  [/cannot delete the default plan/i, 'لا يمكن حذف الخطة الافتراضية. اجعل خطة أخرى افتراضية أولاً'],
  [/api key is required/i, 'مفتاح الـ API مطلوب عند إضافة نموذج جديد'],
  [/base_url is required/i, 'عنوان الـ API مطلوب لهذا النوع من المزودين'],
  [/base_url must/i, 'عنوان الـ API يجب أن يكون https وعنواناً عاماً'],
  [/owner (role )?cannot|owner cannot/i, 'لا يمكن تعديل المالك'],
  [/cannot ban yourself/i, 'لا يمكنك حظر نفسك'],
  [/Failed to fetch|NetworkError/i, 'تعذّر الاتصال بالخادم، تحقق من الإنترنت'],
];
function errMsg(e) {
  const m = (e && (e.message || e.error_description || e.msg)) || String(e);
  for (const [re, text] of ERR_MAP) if (re.test(m)) return text;
  return m;
}

/* ------------------------------------------------------------------ ui helpers */
function toast(msg, bad = false) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : '') }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), bad ? 6500 : 3200);
}
function openDialog(dlg) {
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
function confirmBox({ title, body, confirm = 'تأكيد', danger = false }) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'modal' },
      h('div', { class: 'modal-in' },
        h('h2', null, title),
        body && h('p', { class: 'muted' }, body),
        h('div', { class: 'modal-foot' },
          h('button', { class: 'btn ' + (danger ? 'danger solid' : 'primary'), type: 'button', onclick: () => { resolve(true); dlg.close(); } }, confirm),
          h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'إلغاء'))));
    dlg.addEventListener('close', () => resolve(false));
    openDialog(dlg);
  });
}
function emptyBlock(title, text, action) {
  return h('div', { class: 'empty' }, h('b', null, title), h('div', null, text), action);
}
function errorBlock(e) {
  return h('div', { class: 'notice bad', role: 'alert' }, 'تعذّر تحميل البيانات: ', errMsg(e));
}
let uid = 0;
const nextId = (p) => `${p}-${++uid}`;

/* ------------------------------------------------------------------ theme */
function applyTheme(t) {
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
  else document.documentElement.removeAttribute('data-theme');
}
function currentTheme() {
  return document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
try { const saved = localStorage.getItem('shmsw-theme'); if (saved) applyTheme(saved); } catch { /* storage unavailable */ }

/* ------------------------------------------------------------------ auth screens */
function brand(sub) {
  return h('a', { class: 'brand', href: '#/overview', 'aria-label': 'shmsw' }, logo(34), h('div', null, h('b', null, 'shmsw'), sub && h('small', null, sub)));
}
function renderSignIn(message) {
  state.me = null;
  const heights = Array.from({ length: 44 }, (_, i) => {
    const a = Math.abs(Math.sin(i * 0.37) * 0.55 + Math.sin(i * 0.11 + 1) * 0.35) + 0.08;
    const b = Math.abs(Math.sin(i * 0.29 + 2) * 0.5 + Math.sin(i * 0.17) * 0.4) + 0.08;
    return [Math.min(a, 1), Math.min(b, 1)];
  });
  const wave = h('div', { class: 'gate-wave', 'aria-hidden': 'true' },
    heights.map(([a, b], i) => h('span', { style: `--h:${a.toFixed(2)};--h2:${b.toFixed(2)};--i:${i}` })));
  const oauth = (provider, label, mark) =>
    h('button', {
      class: 'btn', type: 'button',
      onclick: async (ev) => {
        ev.currentTarget.disabled = true;
        const { error } = await sb.auth.signInWithOAuth({ provider, options: { redirectTo: location.origin + location.pathname } });
        if (error) { toast(errMsg(error), true); ev.currentTarget.disabled = false; }
      },
    }, mark, label);
  const google = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' },
    svg('circle', { cx: 12, cy: 12, r: 10, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 }),
    svg('text', { x: 12, y: 16.4, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: 'currentColor', 'font-family': 'sans-serif' }, 'G'));
  const github = svg('svg', { viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': 'true' },
    svg('path', { d: 'M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 0-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.3-3.1-.2-.4-.6-1.6 0-3.2 0 0 1-.3 3.4 1.2a11.5 11.5 0 0 1 6 0c2.4-1.5 3.4-1.2 3.4-1.2.6 1.6.2 2.8.1 3.2.8.8 1.3 1.9 1.3 3.1 0 4.6-2.8 5.7-5.5 6 .5.4.9 1.1.9 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3' }));
  $('#app').replaceChildren(
    h('div', { class: 'gate' },
      h('div', { class: 'gate-art' }, wave),
      h('main', { class: 'gate-card' },
        brand(),
        h('div', null, h('h1', null, 'لوحة إدارة shmsw'), h('p', { class: 'muted', style: 'margin-top:8px' }, 'للأدمن فقط. أدر نماذج الذكاء الاصطناعي والمستخدمين وحدود الاستهلاك.')),
        message && h('div', { class: 'notice bad', role: 'alert' }, message),
        h('div', { class: 'oauth' }, oauth('google', 'الدخول عبر Google', google), oauth('github', 'الدخول عبر GitHub', github)))));
}
function renderDenied(profile, email) {
  $('#app').replaceChildren(
    h('div', { class: 'gate', style: 'grid-template-columns:1fr' },
      h('main', { class: 'gate-card', style: 'margin:0 auto' },
        brand(),
        h('h1', null, 'هذا الحساب ليس أدمن'),
        h('p', { class: 'muted' }, `سجّلت الدخول بـ ${email || 'حساب'}${profile ? ` بدور «${roleLabel(profile.role)}»` : ''}، لكن اللوحة متاحة للمالك والأدمن فقط.`),
        h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: signOut }, 'الدخول بحساب آخر')))));
}
async function signOut() {
  await sb.auth.signOut();
  state.me = null;
  renderSignIn();
}

/* ------------------------------------------------------------------ shell & router */
const ROUTES = {
  overview: { title: 'نظرة عامة', icon: 'pulse', render: pageOverview },
  models: { title: 'النماذج', icon: 'cube', render: pageModels },
  users: { title: 'المستخدمون', icon: 'users', render: pageUsers },
  plans: { title: 'الخطط', icon: 'sliders', render: pagePlans },
  logs: { title: 'السجل', icon: 'list', render: pageLogs },
};
const routeKey = () => { const k = location.hash.replace(/^#\/?/, '').split('?')[0]; return ROUTES[k] ? k : 'overview'; };

function renderShell() {
  const themeBtn = h('button', { class: 'btn ghost small', type: 'button', 'aria-label': 'تبديل الوضع الفاتح والغامق', onclick: () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem('shmsw-theme', next); } catch { /* ignore */ }
    paintThemeIcon();
  } });
  const paintThemeIcon = () => themeBtn.replaceChildren(icon(currentTheme() === 'dark' ? 'sun' : 'moon'), h('span', { class: 'sr' }, 'الوضع'));
  paintThemeIcon();
  const initial = (state.me.full_name || state.me.username || '?').trim().charAt(0).toUpperCase();
  $('#app').replaceChildren(
    h('div', { class: 'shell' },
      h('aside', { class: 'side' },
        brand('لوحة الإدارة'),
        h('nav', { class: 'nav', 'aria-label': 'التنقل الرئيسي' },
          Object.entries(ROUTES).map(([k, r]) => h('a', { href: `#/${k}`, 'data-k': k }, icon(r.icon), r.title))),
        h('div', { class: 'side-foot' },
          h('div', { class: 'me' },
            h('div', { class: 'avatar', 'aria-hidden': 'true' }, initial),
            h('div', { class: 'who' }, h('b', null, state.me.full_name || state.me.username), h('span', { class: 'small muted' }, roleLabel(state.me.role)))),
          h('div', { class: 'row' }, themeBtn,
            h('button', { class: 'btn ghost small', type: 'button', onclick: signOut }, icon('logout'), 'خروج')))),
      h('main', { class: 'main' }, h('div', { class: 'page', id: 'view' }))));
}

async function navigate() {
  if (!state.me) return;
  const key = routeKey();
  const route = ROUTES[key];
  document.title = `${route.title} · shmsw`;
  document.querySelectorAll('.nav a').forEach((a) => (a.dataset.k === key ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const view = $('#view');
  if (!view) return;
  const mine = ++state.nav;
  const alive = () => mine === state.nav;
  view.replaceChildren(h('div', { class: 'skeleton' }));
  try {
    await route.render(view, alive);
  } catch (e) {
    if (alive()) view.replaceChildren(h('div', { class: 'page-head' }, h('div', null, h('h1', null, route.title))), errorBlock(e));
  }
}
function pageHead(title, sub, ...actions) {
  return h('div', { class: 'page-head' }, h('div', null, h('h1', null, title), sub && h('p', null, sub)), actions.length ? h('div', { class: 'row' }, actions) : null);
}

/* ------------------------------------------------------------------ overview */
function niceMax(max) {
  const p = 10 ** Math.floor(Math.log10(max));
  const m = max / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}
function stat(label, value, sub) {
  return h('div', { class: 'stat' }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, value), sub && h('div', { class: 's' }, sub));
}

function waveChart(days) {
  const raw = Math.max(0, ...days.flatMap((d) => [Number(d.input_tokens), Number(d.output_tokens)]));
  const empty = raw === 0;
  const top = niceMax(Math.max(raw, 1));
  const tip = h('div', { class: 'tip', hidden: true, role: 'presentation' });
  const cols = h('div', { class: 'wave-cols' });
  const plot = h('div', { class: 'wave-plot' });
  const wave = h('div', { class: 'wave' });

  const showTip = (col, d) => {
    tip.replaceChildren(
      h('b', null, fmtDay(d.day)),
      h('div', null, h('span', null, h('i', { class: 'sw in' }), 'مدخلات'), h('span', null, fmt(d.input_tokens))),
      h('div', null, h('span', null, h('i', { class: 'sw out' }), 'مخرجات'), h('span', null, fmt(d.output_tokens))),
      h('div', null, h('span', null, 'طلبات'), h('span', null, fmt(d.requests))),
      h('div', null, h('span', null, 'تكلفة'), h('span', null, money(d.cost))));
    tip.hidden = false;
    const w = wave.getBoundingClientRect();
    const r = col.getBoundingClientRect();
    const x = r.left - w.left + r.width / 2;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.max(0, Math.min(w.width - tw, x - tw / 2))}px`;
    tip.style.top = '4px';
  };

  days.forEach((d) => {
    const inPct = (Number(d.input_tokens) / top) * 100;
    const outPct = (Number(d.output_tokens) / top) * 100;
    const col = h('div', {
      class: 'wave-col', tabindex: '0', role: 'listitem',
      'aria-label': `${fmtDay(d.day)}: مدخلات ${fmt(d.input_tokens)}، مخرجات ${fmt(d.output_tokens)}، طلبات ${fmt(d.requests)}`,
    },
    h('span', { class: 'up' }, Number(d.input_tokens) > 0 && h('i', { style: `height:${Math.max(inPct, 0.6)}%` })),
    h('span', { class: 'down' }, Number(d.output_tokens) > 0 && h('i', { style: `height:${Math.max(outPct, 0.6)}%` })));
    col.addEventListener('pointerenter', () => showTip(col, d));
    col.addEventListener('focus', () => showTip(col, d));
    col.addEventListener('pointerleave', () => { tip.hidden = true; });
    col.addEventListener('blur', () => { tip.hidden = true; });
    cols.append(col);
  });
  cols.setAttribute('role', 'list');
  cols.setAttribute('aria-label', 'الاستهلاك اليومي للتوكنات');

  const axis = (pct, text) => h('span', { class: 'wave-ax', style: `top:${pct}%` }, text);
  plot.append(
    h('div', { class: 'wave-grid', style: 'top:25%' }), h('div', { class: 'wave-grid', style: 'top:75%' }),
    axis(0, compact(top)), axis(25, compact(top / 2)), axis(50, '0'), axis(75, compact(top / 2)), axis(100, compact(top)),
    h('span', { class: 'wave-key up' }, h('i', { class: 'sw in' }), 'مدخلات'),
    h('span', { class: 'wave-key down' }, h('i', { class: 'sw out' }), 'مخرجات'),
    cols);
  if (empty) plot.append(h('div', { class: 'chart-empty' }, h('div', null, h('b', null, 'لا يوجد استهلاك في هذه الفترة'), h('div', { class: 'small' }, 'أول طلب يمر عبر بوابة shmsw سيظهر هنا.'))));
  const mid = days[Math.floor(days.length / 2)];
  wave.append(plot,
    h('div', { class: 'wave-x' }, h('span', null, fmtDay(days[0].day)), days.length > 2 && h('span', null, fmtDay(mid.day)), h('span', null, fmtDay(days[days.length - 1].day))),
    tip);
  return wave;
}

function dailyTable(days) {
  const rows = [...days].reverse();
  return h('div', { class: 'tablewrap' }, h('table', null,
    h('thead', null, h('tr', null, h('th', null, 'اليوم'), h('th', { class: 'num' }, 'مدخلات'), h('th', { class: 'num' }, 'مخرجات'), h('th', { class: 'num' }, 'طلبات'), h('th', { class: 'num' }, 'تكلفة تقديرية'))),
    h('tbody', null, rows.map((d) => h('tr', null,
      h('td', null, fmtDay(d.day)), h('td', { class: 'num' }, fmt(d.input_tokens)), h('td', { class: 'num' }, fmt(d.output_tokens)),
      h('td', { class: 'num' }, fmt(d.requests)), h('td', { class: 'num' }, money(d.cost)))))));
}

async function pageOverview(view, alive) {
  const { data: d, error } = await sb.rpc('admin_dashboard_stats', { p_days: state.range });
  if (!alive()) return;
  if (error) throw error;
  const t = d.totals;
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'الفترة الزمنية' },
    [7, 30, 90].map((n) => h('button', { type: 'button', 'aria-pressed': String(state.range === n), onclick: () => { state.range = n; navigate(); } }, `${n} يوماً`)));

  let asTable = false;
  const chartHost = h('div');
  const toggle = h('button', { class: 'btn small', type: 'button', onclick: () => { asTable = !asTable; paint(); } });
  const paint = () => {
    toggle.textContent = asTable ? 'عرض كرسم' : 'عرض كجدول';
    chartHost.replaceChildren(asTable ? dailyTable(d.by_day) : waveChart(d.by_day));
  };
  paint();

  const maxModel = Math.max(1, ...d.by_model.map((m) => Number(m.tokens)));
  const models = d.by_model.length
    ? h('div', { class: 'bars' }, d.by_model.map((m) => h('div', { class: 'b' },
      h('div', null, h('span', { class: 'cell-main' }, m.name), ' ', h('span', { class: 'cell-sub' }, `${fmt(m.requests)} طلب · ${money(m.cost)}`)),
      h('b', null, compact(m.tokens)),
      h('div', { class: 'track', role: 'img', 'aria-label': `${m.name}: ${fmt(m.tokens)} توكن` }, h('i', { style: `width:${(Number(m.tokens) / maxModel) * 100}%` })))))
    : emptyBlock('لا بيانات بعد', 'سيظهر هنا توزيع الاستهلاك على النماذج.');

  const topUsers = d.top_users.length
    ? h('div', { class: 'tablewrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'المستخدم'), h('th', { class: 'num' }, 'توكنات'), h('th', { class: 'num' }, 'طلبات'), h('th', { class: 'num' }, 'تكلفة'))),
      h('tbody', null, d.top_users.map((u) => h('tr', { class: 'click', tabindex: '0', onclick: () => { state.userSearch = u.email || u.username || ''; state.userPage = 0; location.hash = '#/users'; }, onkeydown: (e) => { if (e.key === 'Enter') e.currentTarget.click(); } },
        h('td', null, h('div', { class: 'cell-main' }, u.username || 'حساب محذوف'), h('div', { class: 'cell-sub ltr' }, u.email || '')),
        h('td', { class: 'num' }, compact(u.tokens)), h('td', { class: 'num' }, fmt(u.requests)), h('td', { class: 'num' }, money(u.cost)))))))
    : emptyBlock('لا بيانات بعد', 'سيظهر هنا أكثر المستخدمين استهلاكاً.');

  view.replaceChildren(
    pageHead('نظرة عامة', 'استهلاك الذكاء الاصطناعي عبر بوابة shmsw. اليوم يبدأ ويتحدّد بتوقيت القاهرة.', seg),
    h('div', { class: 'stats' },
      stat('توكنات اليوم', compact(d.today.tokens), `${fmt(d.today.requests)} طلب`),
      stat(`توكنات آخر ${d.range_days} يوماً`, compact(t.tokens), `${compact(t.input_tokens)} مدخلات · ${compact(t.output_tokens)} مخرجات`),
      stat('الطلبات الناجحة', fmt(t.requests), t.errors > 0 ? `${fmt(t.errors)} فشل` : 'بلا أخطاء'),
      stat('التكلفة التقديرية', money(t.cost), 'حسب أسعار النماذج المدخلة'),
      stat('مستخدمون نشطون', fmt(t.active_users), `من ${fmt(d.users_total)} حساب`)),
    h('section', { 'aria-labelledby': 'h-daily' },
      h('div', { class: 'sec-head' }, h('h2', { id: 'h-daily' }, 'الاستهلاك اليومي'),
        h('div', { class: 'row' }, h('div', { class: 'wave-legend' }, h('span', null, h('i', { class: 'sw in' }), 'مدخلات'), h('span', null, h('i', { class: 'sw out' }), 'مخرجات')), toggle)),
      h('div', { class: 'surface surface-pad' }, chartHost)),
    h('div', { class: 'cols2 sec' },
      h('section', null, h('div', { class: 'sec-head' }, h('h2', null, 'حسب النموذج')), h('div', { class: 'surface surface-pad' }, models)),
      h('section', null, h('div', { class: 'sec-head' }, h('h2', null, 'أعلى المستخدمين')), h('div', { class: 'surface' }, topUsers))));
}

/* ------------------------------------------------------------------ models */
const presetById = (id) => PRESETS.find((p) => p.id === id) || PRESETS[PRESETS.length - 1];
function presetOf(m) {
  if (m.provider_type !== 'openai_compatible') return m.provider_type;
  const base = (m.base_url || '').replace(/\/+$/, '');
  const p = PRESETS.find((x) => x.type === 'openai_compatible' && x.base && x.base === base);
  return p ? p.id : 'custom';
}
const providerLabel = (m) => presetById(presetOf(m)).label;

async function pageModels(view, alive) {
  const { data, error } = await sb.from('ai_models').select(MODEL_COLS).order('sort_order').order('created_at');
  if (!alive()) return;
  if (error) throw error;
  const reload = () => navigate();
  const add = h('button', { class: 'btn primary', type: 'button', onclick: () => openModelSheet(null, reload) }, icon('plus'), 'إضافة نموذج');

  let body;
  if (!data.length) {
    body = emptyBlock('لا توجد نماذج بعد', 'أضف أول نموذج ليتمكن تطبيق shmsw من الرد. مفتاح الـ API يُخزَّن مشفّراً ولا يظهر مرة أخرى.', h('button', { class: 'btn primary', type: 'button', onclick: () => openModelSheet(null, reload) }, icon('plus'), 'إضافة نموذج'));
  } else {
    body = h('div', { class: 'tablewrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'الاسم'), h('th', null, 'المزوّد والنموذج'), h('th', null, 'المفتاح'), h('th', null, 'السعر لكل مليون'), h('th', null, 'الحالة'), h('th', null, ''))),
      h('tbody', null, data.map((m) => h('tr', null,
        h('td', null, h('div', { class: 'cell-main' }, m.display_name), h('div', { class: 'cell-sub' }, h('span', { class: 'mono' }, m.slug), m.supports_vision && ' · صور')),
        h('td', null, h('div', null, providerLabel(m)), h('div', { class: 'cell-sub' }, h('span', { class: 'mono' }, m.model_id))),
        h('td', null, h('span', { class: 'mono' }, `••••${m.key_hint || ''}`)),
        h('td', null, h('div', { class: 'small' }, `مدخلات ${money(m.input_price_per_1m)}`), h('div', { class: 'small' }, `مخرجات ${money(m.output_price_per_1m)}`)),
        h('td', null, h('div', { class: 'row', style: 'gap:6px' }, h('span', { class: 'badge ' + (m.is_active ? 'ok' : '') }, m.is_active ? 'نشط' : 'متوقف'), m.is_default && h('span', { class: 'badge plain' }, 'افتراضي'))),
        h('td', null, h('div', { class: 'actions' },
          h('button', { class: 'btn small', type: 'button', onclick: () => testModel(m) }, icon('play'), 'جرّب'),
          h('button', { class: 'btn small', type: 'button', onclick: () => openModelSheet(m, reload) }, icon('edit'), 'تعديل'),
          h('button', { class: 'btn small danger', type: 'button', 'aria-label': `حذف ${m.display_name}`, onclick: async () => {
            if (!(await confirmBox({ title: `حذف «${m.display_name}»؟`, body: 'سيتوقف التطبيق عن استخدامه فوراً. سجل الاستهلاك القديم يبقى كما هو.', confirm: 'حذف النموذج', danger: true }))) return;
            const { error: e } = await sb.rpc('admin_delete_model', { p_id: m.id });
            if (e) return toast(errMsg(e), true);
            toast('تم حذف النموذج');
            reload();
          } }, icon('trash')))))))));
  }
  view.replaceChildren(
    pageHead('النماذج', 'النماذج التي يراها المستخدمون في التطبيق. الاسم الظاهر والمعرّف من اختيارك، ومفتاح الـ API لا يغادر الخادم.', add),
    h('div', { class: 'surface' }, body));
}

function openModelSheet(model, onSaved) {
  const editing = !!model;
  const f = {};
  const id = (n) => nextId(n);
  const mk = (key, label, el, hint) => { f[key] = el; const i = el.id || (el.id = id(key)); return h('div', { class: 'field' }, h('label', { for: i }, label), el, hint != null && h('div', { class: 'hint' }, hint)); };

  f.preset = h('select', null, PRESETS.map((p) => h('option', { value: p.id }, p.label)));
  const startPreset = editing ? presetOf(model) : 'openai';
  f.preset.value = startPreset;
  const err = h('div', { class: 'form-err', role: 'alert', hidden: true });

  const nameF = mk('name', 'الاسم الظاهر', h('input', { type: 'text', required: true, maxlength: 80, value: model?.display_name ?? '', placeholder: 'مثال: شمسو السريع' }), 'الاسم الذي يراه المستخدم في التطبيق.');
  const slugF = mk('slug', 'المعرّف', h('input', { type: 'text', required: true, dir: 'ltr', pattern: '[a-z0-9][a-z0-9._-]{0,39}', maxlength: 40, value: model?.slug ?? '', placeholder: 'fast' }), 'حروف إنجليزية صغيرة وأرقام و - . _ . التطبيق يطلب النموذج بهذا المعرّف.');
  const presetF = mk('presetWrap', 'المزوّد', f.preset);
  const baseF = mk('base', 'عنوان الـ API', h('input', { type: 'url', dir: 'ltr', value: model?.base_url ?? '', placeholder: 'https://api.openai.com/v1' }), '');
  const hintBase = baseF.querySelector('.hint');
  const modelF = mk('model', 'اسم النموذج عند المزوّد', h('input', { type: 'text', required: true, dir: 'ltr', value: model?.model_id ?? '', placeholder: 'gpt-4o-mini' }), 'كما يظهر في وثائق المزوّد.');
  const keyF = mk('key', editing ? 'مفتاح الـ API (اتركه فارغاً للإبقاء على الحالي)' : 'مفتاح الـ API', h('input', { type: 'password', dir: 'ltr', autocomplete: 'new-password', spellcheck: 'false', required: !editing, placeholder: editing ? `••••${model.key_hint || ''}` : 'sk-…' }), 'يُحفظ مشفّراً ولا يمكن قراءته بعد الحفظ، ولا من هذه اللوحة.');
  const visionF = h('label', { class: 'check' }, f.vision = h('input', { type: 'checkbox', checked: !!model?.supports_vision }), 'يدعم تحليل الصور');
  const maxF = mk('max', 'أقصى توكنات للرد', h('input', { type: 'number', min: 1, max: 200000, step: 1, required: true, value: model?.max_output_tokens ?? 2048 }));
  const sortF = mk('sort', 'الترتيب', h('input', { type: 'number', step: 1, value: model?.sort_order ?? 0 }));
  const pinF = mk('pin', 'سعر المدخلات لكل مليون ($)', h('input', { type: 'number', min: 0, step: 'any', dir: 'ltr', value: model?.input_price_per_1m ?? 0 }));
  const poutF = mk('pout', 'سعر المخرجات لكل مليون ($)', h('input', { type: 'number', min: 0, step: 'any', dir: 'ltr', value: model?.output_price_per_1m ?? 0 }));
  const activeF = h('label', { class: 'check' }, f.active = h('input', { type: 'checkbox', checked: model ? model.is_active : true }), 'نشط (متاح للمستخدمين)');
  const defaultF = h('label', { class: 'check' }, f.def = h('input', { type: 'checkbox', checked: !!model?.is_default }), 'النموذج الافتراضي عندما لا يحدد التطبيق نموذجاً');

  let lastBase = editing ? (model.base_url || '') : presetById(startPreset).base;
  const syncPreset = (initial) => {
    const p = presetById(f.preset.value);
    if (!initial && (f.base.value.trim() === '' || f.base.value.trim() === lastBase)) f.base.value = p.base;
    lastBase = p.base;
    f.base.required = p.type === 'openai_compatible';
    f.base.placeholder = p.base || 'https://…';
    hintBase.textContent = p.type === 'openai_compatible'
      ? 'العنوان الذي ينتهي قبل /chat/completions، مثل https://api.openai.com/v1'
      : 'اتركه فارغاً لاستخدام العنوان الرسمي، أو ضع عنوان وسيط خاص بك.';
  };
  if (!editing) f.base.value = presetById(startPreset).base;
  syncPreset(true);
  f.preset.addEventListener('change', () => syncPreset(false));
  f.active.addEventListener('change', () => { if (!f.active.checked) f.def.checked = false; });
  f.def.addEventListener('change', () => { if (f.def.checked) f.active.checked = true; });

  const saveBtn = h('button', { class: 'btn primary', type: 'submit' }, editing ? 'حفظ التعديلات' : 'إضافة النموذج');
  const form = h('form', { class: 'sheet-in', novalidate: false },
    h('div', { class: 'sheet-head' }, h('h2', null, editing ? `تعديل «${model.display_name}»` : 'إضافة نموذج'),
      h('button', { class: 'btn ghost small', type: 'button', onclick: () => dlg.close() }, 'إغلاق')),
    h('div', { class: 'sheet-body' },
      h('div', { class: 'group' }, h('h3', null, 'العرض'), nameF, slugF),
      h('div', { class: 'group' }, h('h3', null, 'الاتصال بالمزوّد'), presetF, baseF, modelF, keyF),
      h('div', { class: 'group' }, h('h3', null, 'القدرات والتسعير'), visionF, h('div', { class: 'grid2' }, maxF, sortF), h('div', { class: 'grid2' }, pinF, poutF),
        h('div', { class: 'hint' }, 'الأسعار تُستخدم فقط لتقدير التكلفة في اللوحة.')),
      h('div', { class: 'group' }, h('h3', null, 'الإتاحة'), activeF, defaultF),
      err),
    h('div', { class: 'sheet-foot' }, saveBtn, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'إلغاء')));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const p = presetById(f.preset.value);
    const prices = [num(f.pin.value) ?? 0, num(f.pout.value) ?? 0];
    const maxTok = num(f.max.value);
    if (prices.some((x) => Number.isNaN(x) || x < 0) || !Number.isInteger(maxTok)) { err.textContent = 'تحقق من الأرقام المدخلة'; err.hidden = false; return; }
    saveBtn.disabled = true;
    const { error } = await sb.rpc('admin_upsert_model', {
      p_id: model?.id ?? null,
      p_display_name: f.name.value, p_slug: f.slug.value, p_provider_type: p.type,
      p_base_url: f.base.value.trim() || null, p_model_id: f.model.value,
      p_api_key: f.key.value || null,
      p_supports_vision: f.vision.checked, p_max_output_tokens: maxTok,
      p_input_price: prices[0], p_output_price: prices[1],
      p_is_active: f.active.checked, p_is_default: f.def.checked, p_sort_order: Math.trunc(num(f.sort.value) ?? 0),
    });
    saveBtn.disabled = false;
    if (error) { err.textContent = errMsg(error); err.hidden = false; return; }
    toast(editing ? 'تم حفظ التعديلات' : 'تمت إضافة النموذج');
    dlg.close();
    onSaved();
  });
  const dlg = h('dialog', { class: 'sheet' }, form);
  openDialog(dlg);
}

async function testModel(m) {
  const out = h('div', { class: 'pre muted' }, 'جارٍ الاتصال بالنموذج…');
  const dlg = h('dialog', { class: 'modal' }, h('div', { class: 'modal-in' },
    h('h2', null, `تجربة «${m.display_name}»`), out,
    h('p', { class: 'hint' }, 'التجربة تمر عبر البوابة الحقيقية وتُحتسب ضمن استهلاك حسابك.'),
    h('div', { class: 'modal-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'إغلاق'))));
  openDialog(dlg);
  try {
    const { data: { session } } = await sb.auth.getSession();
    const t0 = performance.now();
    const res = await fetch(`${cfg.supabaseUrl}/functions/v1/shmsw-gateway`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${session.access_token}`, apikey: cfg.supabaseKey },
      body: JSON.stringify({ model: m.slug, messages: [{ role: 'user', content: 'أجب بكلمة واحدة فقط: جاهز' }], max_tokens: 40 }),
    });
    const json = await res.json().catch(() => ({}));
    const ms = Math.round(performance.now() - t0);
    if (!res.ok) {
      const e = json.error || {};
      out.className = 'notice bad';
      out.textContent = `${e.message || `خطأ ${res.status}`}${e.code ? ` (${e.code})` : ''}${e.code === 'model_not_found' ? ' — فعّل النموذج أولاً.' : ''}`;
      return;
    }
    out.className = 'pre';
    out.replaceChildren(h('div', null, json.message.content || '(رد فارغ)'),
      h('div', { class: 'small muted', style: 'margin-top:10px' }, `${fmt(json.usage.input_tokens)} مدخلات · ${fmt(json.usage.output_tokens)} مخرجات · ${ms} ms${json.usage.estimated ? ' · الأرقام تقديرية' : ''}`));
  } catch (e) {
    out.className = 'notice bad';
    out.textContent = `تعذّر الاتصال بالبوابة: ${errMsg(e)}`;
  }
}

/* ------------------------------------------------------------------ users */
function quotaCell(used, limit) {
  used = Number(used) || 0;
  const unlimited = limit == null;
  const pct = unlimited ? 0 : Math.min(100, (used / Math.max(Number(limit), 1)) * 100);
  const cls = unlimited ? '' : used >= Number(limit) ? 'full' : pct >= 80 ? 'hot' : '';
  return h('div', { class: `quota ${cls}` },
    h('div', { class: 't' }, h('b', null, compact(used)), h('span', { class: 'muted' }, unlimited ? 'بلا حد' : `من ${compact(limit)}`)),
    !unlimited && h('div', { class: 'bar', role: 'img', 'aria-label': `${Math.round(pct)}%` }, h('i', { style: `width:${pct}%` })));
}

async function pageUsers(view, alive) {
  const input = h('input', { type: 'search', placeholder: 'ابحث بالاسم أو البريد…', 'aria-label': 'بحث عن مستخدم', value: state.userSearch });
  const out = h('div', { class: 'surface' });
  let timer;
  let reqId = 0;
  const load = async () => {
    const mine = ++reqId;
    out.replaceChildren(h('div', { class: 'skeleton', style: 'height:160px;border:0' }));
    const { data, error } = await sb.rpc('admin_list_users', { p_search: state.userSearch || null, p_limit: USER_PAGE, p_offset: state.userPage * USER_PAGE });
    if (!alive() || mine !== reqId) return;
    if (error) { out.replaceChildren(errorBlock(error)); return; }
    paint(data);
  };
  const paint = (rows) => {
    if (!rows.length) { out.replaceChildren(emptyBlock(state.userSearch ? 'لا نتائج' : 'لا يوجد مستخدمون', state.userSearch ? 'جرّب اسماً أو بريداً آخر.' : '')); return; }
    const total = Number(rows[0].total_count);
    const pages = Math.ceil(total / USER_PAGE);
    out.replaceChildren(
      h('div', { class: 'tablewrap' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'المستخدم'), h('th', null, 'الدور'), h('th', null, 'الخطة'), h('th', null, 'توكنات اليوم'), h('th', null, 'توكنات الشهر'), h('th', null, 'الحالة'), h('th', null, 'آخر دخول'))),
        h('tbody', null, rows.map((u) => h('tr', { class: 'click', tabindex: '0', onclick: () => openUserSheet(u, load), onkeydown: (e) => { if (e.key === 'Enter') openUserSheet(u, load); } },
          h('td', null, h('div', { class: 'cell-main' }, u.full_name || u.username), h('div', { class: 'cell-sub ltr' }, `${u.email} · ${u.provider}`)),
          h('td', null, roleLabel(u.role)),
          h('td', null, u.plan_name || '—', (u.ov_daily_tokens != null || u.ov_monthly_tokens != null || u.ov_daily_requests != null) && h('div', { class: 'cell-sub' }, 'حدود مخصصة')),
          h('td', null, quotaCell(u.used_day_tokens, u.eff_daily_tokens)),
          h('td', null, quotaCell(u.used_month_tokens, u.eff_monthly_tokens)),
          h('td', null, h('div', { class: 'row', style: 'gap:6px' }, u.is_banned && h('span', { class: 'badge bad' }, 'محظور'), u.ai_blocked && h('span', { class: 'badge warn' }, 'الذكاء موقوف'), !u.is_banned && !u.ai_blocked && h('span', { class: 'badge ok' }, 'نشط'))),
          h('td', { class: 'small muted' }, fmtDT(u.last_sign_in_at))))))),
      pages > 1 ? h('div', { class: 'row', style: 'padding:12px 16px;justify-content:space-between' },
        h('span', { class: 'small muted' }, `${fmt(total)} مستخدم · صفحة ${state.userPage + 1} من ${pages}`),
        h('div', { class: 'row' },
          h('button', { class: 'btn small', type: 'button', disabled: state.userPage === 0, onclick: () => { state.userPage--; load(); } }, 'السابق'),
          h('button', { class: 'btn small', type: 'button', disabled: state.userPage + 1 >= pages, onclick: () => { state.userPage++; load(); } }, 'التالي'))) : document.createComment(''));
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.userSearch = input.value.trim(); state.userPage = 0; load(); }, 300); });
  view.replaceChildren(
    pageHead('المستخدمون', 'تحكم في الحدود والوصول لكل مستخدم. الأرقام تُحسب من سجل البوابة.', h('div', { style: 'width:min(320px,100%)' }, input)),
    out);
  await load();
}

function limitField(label, initial, placeholder) {
  const inp = h('input', { type: 'number', min: 0, step: 1, inputmode: 'numeric', dir: 'ltr', placeholder, id: nextId('lim') });
  const chk = h('input', { type: 'checkbox' });
  if (initial === -1) chk.checked = true; else if (initial != null) inp.value = initial;
  const sync = () => { inp.disabled = chk.checked; if (chk.checked) inp.value = ''; };
  chk.addEventListener('change', sync); sync();
  return {
    el: h('div', { class: 'field' }, h('label', { for: inp.id }, label), h('div', { class: 'inline-opt' }, inp, h('label', { class: 'check small' }, chk, 'بلا حد'))),
    get: () => (chk.checked ? -1 : num(inp.value)),
  };
}

async function openUserSheet(u, refresh) {
  const me = state.me;
  const isSelf = u.id === me.id;
  const canRole = ['owner', 'super_admin'].includes(me.role) && u.role !== 'owner' && !(me.role !== 'owner' && ['admin', 'super_admin'].includes(u.role));
  const canBan = !isSelf && u.role !== 'owner' && !(me.role !== 'owner' && ['admin', 'super_admin'].includes(u.role));

  const { data: plans } = await sb.from('plans').select('id, name, is_default').order('created_at');
  const def = (plans || []).find((p) => p.is_default);
  const planSel = h('select', { id: 'u-plan' },
    h('option', { value: '' }, def ? `الخطة الافتراضية (${def.name})` : 'بلا خطة'),
    (plans || []).filter((p) => !p.is_default).map((p) => h('option', { value: p.id }, p.name)));
  planSel.value = u.plan_id && !(plans || []).find((p) => p.id === u.plan_id && p.is_default) ? u.plan_id : '';
  const lDay = limitField('حد التوكنات اليومي', u.ov_daily_tokens, 'من الخطة');
  const lMonth = limitField('حد التوكنات الشهري', u.ov_monthly_tokens, 'من الخطة');
  const lReq = limitField('حد الطلبات اليومي', u.ov_daily_requests, 'من الخطة');
  const notes = h('textarea', { id: 'u-notes', maxlength: 500, placeholder: 'ملاحظات داخلية عن هذا المستخدم…' });
  notes.value = u.notes || '';
  const limErr = h('div', { class: 'form-err', role: 'alert', hidden: true });

  const saveLimits = h('button', { class: 'btn primary', type: 'button' }, 'حفظ الحدود');
  saveLimits.addEventListener('click', async () => {
    limErr.hidden = true;
    const vals = [lDay.get(), lMonth.get(), lReq.get()];
    if (vals.some((v) => v !== null && (!Number.isInteger(v) || v < -1))) { limErr.textContent = 'الحدود يجب أن تكون أعداداً صحيحة موجبة'; limErr.hidden = false; return; }
    saveLimits.disabled = true;
    const { error } = await sb.rpc('admin_set_user_limits', { p_user_id: u.id, p_plan_id: planSel.value || null, p_daily_tokens: vals[0], p_monthly_tokens: vals[1], p_daily_requests: vals[2], p_notes: notes.value });
    saveLimits.disabled = false;
    if (error) { limErr.textContent = errMsg(error); limErr.hidden = false; return; }
    toast('تم حفظ الحدود');
    dlg.close();
    refresh();
  });

  const reason = h('input', { type: 'text', id: 'u-reason', maxlength: 200, placeholder: 'سبب الإيقاف (اختياري)', value: '' });
  const act = (btn, fn, okMsg) => btn.addEventListener('click', async () => {
    btn.disabled = true;
    const error = await fn();
    btn.disabled = false;
    if (error) return toast(errMsg(error), true);
    toast(okMsg);
    dlg.close();
    refresh();
  });
  const aiBtn = h('button', { class: 'btn' + (u.ai_blocked ? '' : ' danger'), type: 'button' }, u.ai_blocked ? 'إعادة تفعيل الذكاء الاصطناعي' : 'إيقاف الذكاء الاصطناعي');
  act(aiBtn, async () => (await sb.rpc('admin_set_ai_block', { p_user_id: u.id, p_blocked: !u.ai_blocked, p_reason: reason.value })).error, u.ai_blocked ? 'تمت إعادة التفعيل' : 'تم إيقاف الذكاء الاصطناعي لهذا المستخدم');
  const banBtn = h('button', { class: 'btn' + (u.is_banned ? '' : ' danger'), type: 'button', disabled: !canBan }, u.is_banned ? 'فك الحظر' : 'حظر الحساب');
  banBtn.addEventListener('click', async () => {
    if (!u.is_banned && !(await confirmBox({ title: `حظر ${u.username}؟`, body: 'لن يستطيع تسجيل الدخول إلى أي جزء من التطبيق حتى تفك الحظر.', confirm: 'حظر الحساب', danger: true }))) return;
    banBtn.disabled = true;
    const { error } = await sb.rpc('admin_set_user_ban', { p_user_id: u.id, p_banned: !u.is_banned, p_until: null });
    banBtn.disabled = !canBan;
    if (error) return toast(errMsg(error), true);
    toast(u.is_banned ? 'تم فك الحظر' : 'تم حظر الحساب');
    dlg.close();
    refresh();
  });

  const roleOptions = Object.keys(ROLE_LABEL).filter((r) => r !== 'owner' && (me.role === 'owner' || !['admin', 'super_admin'].includes(r)));
  const roleSel = h('select', { id: 'u-role', disabled: !canRole }, (roleOptions.includes(u.role) ? roleOptions : [...roleOptions, u.role]).map((r) => h('option', { value: r }, roleLabel(r))));
  roleSel.value = u.role;
  const roleBtn = h('button', { class: 'btn', type: 'button', disabled: !canRole }, 'تغيير الدور');
  act(roleBtn, async () => (await sb.rpc('admin_set_user_role', { p_user_id: u.id, p_role: roleSel.value })).error, 'تم تغيير الدور');

  const logsHost = h('div', { class: 'muted small' }, 'جارٍ التحميل…');
  sb.from('usage_logs').select('created_at, model_name, input_tokens, output_tokens, status, error').eq('user_id', u.id).order('created_at', { ascending: false }).limit(12)
    .then(({ data, error }) => {
      if (error) { logsHost.textContent = errMsg(error); return; }
      if (!data.length) { logsHost.textContent = 'لا توجد طلبات بعد.'; return; }
      logsHost.className = '';
      logsHost.replaceChildren(h('div', { class: 'tablewrap' }, h('table', null, h('tbody', null, data.map((l) => h('tr', null,
        h('td', { class: 'small' }, fmtDT(l.created_at)), h('td', { class: 'small' }, l.model_name || '—'),
        h('td', { class: 'small num' }, l.status === 'ok' ? `${compact(l.input_tokens)} / ${compact(l.output_tokens)}` : h('span', { class: 'badge bad' }, 'فشل'))))))));
    });

  const initial = (u.full_name || u.username || '?').trim().charAt(0).toUpperCase();
  const dlg = h('dialog', { class: 'sheet' }, h('div', { class: 'sheet-in' },
    h('div', { class: 'sheet-head' },
      h('div', { class: 'row', style: 'gap:12px;flex-wrap:nowrap' }, h('div', { class: 'avatar', style: 'width:44px;height:44px', 'aria-hidden': 'true' }, initial),
        h('div', null, h('h2', null, u.full_name || u.username), h('div', { class: 'small muted ltr' }, u.email), h('div', { class: 'small muted' }, `${roleLabel(u.role)} · انضم ${fmtDT(u.created_at)}`))),
      h('button', { class: 'btn ghost small', type: 'button', onclick: () => dlg.close() }, 'إغلاق')),
    h('div', { class: 'sheet-body' },
      h('div', { class: 'group' }, h('h3', null, 'الاستهلاك الحالي'),
        h('div', { class: 'grid2' }, h('div', null, h('div', { class: 'small muted' }, 'توكنات اليوم'), quotaCell(u.used_day_tokens, u.eff_daily_tokens)),
          h('div', null, h('div', { class: 'small muted' }, 'توكنات الشهر'), quotaCell(u.used_month_tokens, u.eff_monthly_tokens))),
        h('div', null, h('div', { class: 'small muted' }, 'طلبات اليوم'), quotaCell(u.used_day_requests, u.eff_daily_requests))),
      h('div', { class: 'group' }, h('h3', null, 'الحدود'),
        h('div', { class: 'field' }, h('label', { for: 'u-plan' }, 'الخطة'), planSel),
        h('div', { class: 'hint' }, 'اترك الحقول فارغة لاتباع حدود الخطة، أو اكتب رقماً مخصصاً لهذا المستخدم فقط.'),
        lDay.el, lMonth.el, lReq.el,
        h('div', { class: 'field' }, h('label', { for: 'u-notes' }, 'ملاحظات'), notes), limErr, h('div', null, saveLimits)),
      h('div', { class: 'group' }, h('h3', null, 'الوصول'),
        h('div', { class: 'field' }, h('label', { for: 'u-reason' }, 'سبب إيقاف الذكاء الاصطناعي'), reason),
        h('div', { class: 'row' }, aiBtn, banBtn),
        !canBan && h('div', { class: 'hint' }, isSelf ? 'لا يمكنك حظر نفسك.' : 'لا يمكن حظر هذا الحساب من حسابك.')),
      h('div', { class: 'group' }, h('h3', null, 'الدور'), h('div', { class: 'inline-opt' }, roleSel, roleBtn),
        !canRole && h('div', { class: 'hint' }, 'تغيير الأدوار للمالك والمشرف العام فقط، والمالك لا يُغيَّر.')),
      h('div', { class: 'group' }, h('h3', null, 'آخر الطلبات'), logsHost))));
  openDialog(dlg);
}

/* ------------------------------------------------------------------ plans */
async function pagePlans(view, alive) {
  const { data, error } = await sb.from('plans').select('*').order('created_at');
  if (!alive()) return;
  if (error) throw error;
  const reload = () => navigate();
  const lim = (v) => (v == null ? 'بلا حد' : fmt(v));
  view.replaceChildren(
    pageHead('الخطط', 'الحدود التي يرثها المستخدم ما لم تُخصَّص له. المستخدم الجديد يأخذ الخطة الافتراضية.',
      h('button', { class: 'btn primary', type: 'button', onclick: () => openPlanSheet(null, reload) }, icon('plus'), 'خطة جديدة')),
    h('div', { class: 'surface' }, h('div', { class: 'tablewrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'الخطة'), h('th', { class: 'num' }, 'توكنات يومياً'), h('th', { class: 'num' }, 'توكنات شهرياً'), h('th', { class: 'num' }, 'طلبات يومياً'), h('th', null, ''))),
      h('tbody', null, data.map((p) => h('tr', null,
        h('td', null, h('div', { class: 'row', style: 'gap:8px' }, h('span', { class: 'cell-main' }, p.name), p.is_default && h('span', { class: 'badge plain' }, 'افتراضية')), h('div', { class: 'cell-sub mono' }, p.slug)),
        h('td', { class: 'num' }, lim(p.daily_token_limit)), h('td', { class: 'num' }, lim(p.monthly_token_limit)), h('td', { class: 'num' }, lim(p.daily_request_limit)),
        h('td', null, h('div', { class: 'actions' },
          !p.is_default && h('button', { class: 'btn small', type: 'button', onclick: async () => {
            const { error: e } = await sb.rpc('admin_set_default_plan', { p_id: p.id });
            if (e) return toast(errMsg(e), true);
            toast(`«${p.name}» أصبحت الخطة الافتراضية`); reload();
          } }, icon('star'), 'اجعلها افتراضية'),
          h('button', { class: 'btn small', type: 'button', onclick: () => openPlanSheet(p, reload) }, icon('edit'), 'تعديل'),
          !p.is_default && h('button', { class: 'btn small danger', type: 'button', 'aria-label': `حذف ${p.name}`, onclick: async () => {
            if (!(await confirmBox({ title: `حذف خطة «${p.name}»؟`, body: 'المستخدمون عليها يعودون إلى الخطة الافتراضية.', confirm: 'حذف الخطة', danger: true }))) return;
            const { error: e } = await sb.from('plans').delete().eq('id', p.id);
            if (e) return toast(errMsg(e), true);
            toast('تم حذف الخطة'); reload();
          } }, icon('trash')))))))))));
}

function openPlanSheet(plan, onSaved) {
  const editing = !!plan;
  const name = h('input', { type: 'text', id: 'p-name', required: true, maxlength: 60, value: plan?.name ?? '' });
  const slug = h('input', { type: 'text', id: 'p-slug', required: true, dir: 'ltr', pattern: '[a-z0-9][a-z0-9_-]{1,39}', maxlength: 40, value: plan?.slug ?? '', placeholder: 'pro' });
  const mkNum = (id, v) => h('input', { type: 'number', id, min: 0, step: 1, dir: 'ltr', placeholder: 'بلا حد', value: v ?? '' });
  const d = mkNum('p-d', plan?.daily_token_limit), m = mkNum('p-m', plan?.monthly_token_limit), r = mkNum('p-r', plan?.daily_request_limit);
  const err = h('div', { class: 'form-err', role: 'alert', hidden: true });
  const field = (label, el, hint) => h('div', { class: 'field' }, h('label', { for: el.id }, label), el, hint && h('div', { class: 'hint' }, hint));
  const save = h('button', { class: 'btn primary', type: 'submit' }, editing ? 'حفظ' : 'إنشاء الخطة');
  const form = h('form', { class: 'sheet-in' },
    h('div', { class: 'sheet-head' }, h('h2', null, editing ? `تعديل «${plan.name}»` : 'خطة جديدة'), h('button', { class: 'btn ghost small', type: 'button', onclick: () => dlg.close() }, 'إغلاق')),
    h('div', { class: 'sheet-body' }, field('اسم الخطة', name), field('المعرّف', slug, 'حروف إنجليزية صغيرة وأرقام و - _'),
      field('توكنات يومياً', d, 'اترك الحقل فارغاً لجعله بلا حد.'), field('توكنات شهرياً', m), field('طلبات يومياً', r), err),
    h('div', { class: 'sheet-foot' }, save, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'إلغاء')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const vals = [num(d.value), num(m.value), num(r.value)];
    if (vals.some((v) => v !== null && (!Number.isInteger(v) || v < 0))) { err.textContent = 'الحدود يجب أن تكون أعداداً صحيحة موجبة أو فارغة'; err.hidden = false; return; }
    const row = { name: name.value.trim(), slug: slug.value.trim(), daily_token_limit: vals[0], monthly_token_limit: vals[1], daily_request_limit: vals[2] };
    save.disabled = true;
    const { error } = editing ? await sb.from('plans').update(row).eq('id', plan.id) : await sb.from('plans').insert(row);
    save.disabled = false;
    if (error) { err.textContent = errMsg(error); err.hidden = false; return; }
    toast(editing ? 'تم حفظ الخطة' : 'تم إنشاء الخطة');
    dlg.close();
    onSaved();
  });
  const dlg = h('dialog', { class: 'sheet' }, form);
  openDialog(dlg);
}

/* ------------------------------------------------------------------ logs */
async function loadNames(ids) {
  const missing = [...new Set(ids.filter((i) => i && !state.names.has(i)))];
  if (!missing.length) return;
  const { data } = await sb.from('profiles').select('id, username').in('id', missing);
  (data || []).forEach((p) => state.names.set(p.id, p.username));
  missing.forEach((i) => { if (!state.names.has(i)) state.names.set(i, 'حساب محذوف'); });
}

async function pageLogs(view, alive) {
  const { data: models } = await sb.from('ai_models').select('slug, display_name').order('sort_order');
  if (!alive()) return;
  const status = h('select', { 'aria-label': 'الحالة' }, h('option', { value: '' }, 'كل الحالات'), h('option', { value: 'ok' }, 'ناجح'), h('option', { value: 'error' }, 'فاشل'));
  const model = h('select', { 'aria-label': 'النموذج' }, h('option', { value: '' }, 'كل النماذج'), (models || []).map((m) => h('option', { value: m.slug }, m.display_name)));
  const tbody = h('tbody');
  const more = h('button', { class: 'btn', type: 'button', hidden: true }, 'تحميل المزيد');
  const info = h('div');
  let offset = 0;
  let epoch = 0;

  const load = async (reset) => {
    if (reset) { offset = 0; tbody.replaceChildren(); info.replaceChildren(); }
    const mine = ++epoch;
    let q = sb.from('usage_logs').select('id, created_at, user_id, model_name, model_slug, input_tokens, output_tokens, status, error, latency_ms, est_cost')
      .order('created_at', { ascending: false }).range(offset, offset + LOG_PAGE);
    if (status.value) q = q.eq('status', status.value);
    if (model.value) q = q.eq('model_slug', model.value);
    const { data, error } = await q;
    if (!alive() || mine !== epoch) return;
    if (error) { info.replaceChildren(errorBlock(error)); return; }
    const rows = data.slice(0, LOG_PAGE);
    await loadNames(rows.map((r) => r.user_id));
    if (!alive() || mine !== epoch) return;
    rows.forEach((l) => tbody.append(h('tr', null,
      h('td', { class: 'small' }, fmtDT(l.created_at)),
      h('td', null, l.user_id ? state.names.get(l.user_id) : '—'),
      h('td', null, l.model_name || l.model_slug || '—'),
      h('td', { class: 'num' }, fmt(l.input_tokens)), h('td', { class: 'num' }, fmt(l.output_tokens)),
      h('td', { class: 'num small' }, l.latency_ms != null ? `${fmt(l.latency_ms)} ms` : '—'),
      h('td', { class: 'num small' }, money(l.est_cost)),
      h('td', null, l.status === 'ok' ? h('span', { class: 'badge ok' }, 'ناجح') : h('div', null, h('span', { class: 'badge bad' }, 'فاشل'), l.error && h('div', { class: 'cell-sub ltr', style: 'max-width:340px;overflow-wrap:anywhere' }, l.error))))));
    offset += rows.length;
    more.hidden = data.length <= LOG_PAGE;
    if (!tbody.children.length) info.replaceChildren(emptyBlock('لا توجد طلبات', 'ستظهر هنا كل طلبات التطبيق التي تمر عبر البوابة.'));
  };
  status.addEventListener('change', () => load(true));
  model.addEventListener('change', () => load(true));
  more.addEventListener('click', () => load(false));
  view.replaceChildren(
    pageHead('السجل', 'أرقام فقط: لا يُحفظ محتوى الرسائل أبداً.', h('div', { class: 'row' }, status, model)),
    h('div', { class: 'surface' }, h('div', { class: 'tablewrap' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'الوقت'), h('th', null, 'المستخدم'), h('th', null, 'النموذج'), h('th', { class: 'num' }, 'مدخلات'), h('th', { class: 'num' }, 'مخرجات'), h('th', { class: 'num' }, 'الزمن'), h('th', { class: 'num' }, 'التكلفة'), h('th', null, 'الحالة'))), tbody)), info),
    h('div', { class: 'row', style: 'justify-content:center;margin-top:16px' }, more));
  await load(true);
}

/* ------------------------------------------------------------------ boot */
async function start(session) {
  const { data: prof, error } = await sb.from('profiles').select('id, username, full_name, role').eq('id', session.user.id).maybeSingle();
  if (error || !prof) { renderDenied(null, session.user.email); return; }
  if (!ADMIN_ROLES.has(prof.role)) { renderDenied(prof, session.user.email); return; }
  state.me = prof;
  renderShell();
  navigate();
}

window.addEventListener('hashchange', navigate);
sb.auth.onAuthStateChange((event, session) => {
  // Never await supabase calls inside this callback (deadlock risk), so defer.
  setTimeout(() => {
    if (event === 'SIGNED_OUT') { if (state.me) renderSignIn(); }
    else if (event === 'SIGNED_IN' && session && state.me?.id !== session.user.id) start(session);
  }, 0);
});
(async () => {
  const params = new URLSearchParams(location.search);
  if (params.get('error_description')) {
    renderSignIn(params.get('error_description'));
    history.replaceState(null, '', location.pathname);
    return;
  }
  const { data: { session } } = await sb.auth.getSession();
  if (session) await start(session); else renderSignIn();
})();
})();
