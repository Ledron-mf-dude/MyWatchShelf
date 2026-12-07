// Проба 6а: чи можна без свого сервера тримати доступ до прихованої теки застосунку на
// Google Диску. Тимчасова сторінка: застосунку не імпортує (крім публічних ідентифікаторів
// з config.js), Firestore не чіпає, у сховищі пристрою пише лише ключі probe.*.
// У звіт не потрапляють ні токени, ні пошта, ні ідентифікатори людини.
import { FIREBASE, GOOGLE_CLIENT_ID } from '../js/config.js';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const FILE = 'ovion-probe.json';
const FB = 'https://www.gstatic.com/firebasejs/10.14.1/';
const KEYS = ['probe.log', 'probe.pending', 'probe.token', 'probe.sub', 'probe.client2', 'probe.useClient2', 'probe.device', 'probe.withId'];

const $ = id => document.getElementById(id);
const get = (k, d = null) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const drop = k => { try { localStorage.removeItem(k); } catch { /* нічого */ } };

// Чи відкрито як застосунок із головного екрана (iOS каже про це власним полем).
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const modeName = on => (on ? 'застосунок з головного екрана' : 'браузер');
const hhmmss = (d = new Date()) => d.toTimeString().slice(0, 8);
const mins = ms => Math.round(ms / 6000) / 10;

// ── звіт ──────────────────────────────────────────────────────────
// mark: '+' вийшло, '-' не вийшло, '·' довідка. Звіт переживає перехід до Google і назад.
function log(step, mark, text) {
  const lines = get('probe.log', []);
  lines.push(`[${hhmmss()}] ${mark} ${step}: ${text}`);
  put('probe.log', lines.slice(-300));
  $('last').textContent = lines.at(-1);
  render();
}
const short = s => String(s ?? '').replace(/\s+/g, ' ').slice(0, 300);

// ── налаштування ──────────────────────────────────────────────────
const isClient = v => /^[\w-]{10,120}\.apps\.googleusercontent\.com$/.test(v);
const second = () => !!get('probe.useClient2') && isClient(get('probe.client2', ''));
const clientId = () => (second() ? get('probe.client2') : GOOGLE_CLIENT_ID);
const clientName = () => (second() ? 'другий' : 'основний');
// Адреса повернення має збігатися з дозволеною в клієнті буква в букву.
const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');
const deviceName = () => get('probe.device', '') || guessDevice();
function guessDevice() {
  const u = navigator.userAgent;
  const os = /iPhone|iPad/.test(u) ? 'iOS' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac/.test(u) ? 'macOS' : 'інше';
  const br = /Edg\//.test(u) ? 'Edge' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /CriOS|Chrome/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : 'браузер';
  return `${os}, ${br}`;
}

// ── токен ─────────────────────────────────────────────────────────
// Лежить у сховищі пристрою лише на час проби (крок 4 дивиться, скільки він живе);
// кнопка «Стерти все» його прибирає. id_token — лише в пам'яті вкладки.
const token = () => get('probe.token');
let idToken = '';
try { idToken = sessionStorage.getItem('probe.idtoken') || ''; } catch { /* нічого */ }
// client — яким клієнтом виданий токен (а не що зараз стоїть у галочці); okAt — коли
// Диск востаннє пустив, dead — коли вперше відмовив: смерть токена сталась між ними.
function keepToken(access, expiresIn, scope, via, client = clientName()) {
  put('probe.token', { access, at: Date.now(), expiresIn: Number(expiresIn) || 0, scope: String(scope || ''), via, client, okAt: 0, dead: 0 });
}
const tokenClient = () => token()?.client || clientName();
const jwt = t => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));
const rnd = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

// ── 1 і 2: перехід сторінки ───────────────────────────────────────
// kind: 'login' — зі згодою; 'silent' — без жодних екранів (prompt=none).
function authUrl(kind, state, nonce, withId) {
  const q = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: redirectUri(),
    response_type: withId ? 'id_token token' : 'token',
    scope: (withId ? 'openid email profile ' : '') + SCOPE,
    include_granted_scopes: 'true',
    state,
    prompt: kind === 'silent' ? 'none' : 'select_account',
  });
  if (withId) q.set('nonce', nonce);
  // Підказка, чий саме акаунт: ідентифікатор людини в Google, а не пошта.
  const sub = get('probe.sub', '');
  if (kind === 'silent' && sub) q.set('login_hint', sub);
  return AUTH + '?' + q;
}
function go(kind) {
  const step = kind === 'silent' ? '2 тихе оновлення' : '1а вхід переходом';
  if (navigator.onLine === false) return log(step, '-', 'мережі немає — переходу не робимо (сторінка Google не відкрилась би, і повернення не було б)');
  if (kind === 'silent' && !get('probe.sub', '')) log(step, '·', 'підказки акаунта немає (спершу крок 1а з id_token) — Google може не знати, чий токен оновлювати');
  const state = rnd(), nonce = rnd(), withId = $('withId').checked;
  if (!put('probe.pending', { kind, state, nonce, withId, t0: Date.now(), mode: standalone(), client: clientName(), cid: clientId() })) {
    return log(step, '-', 'браузер не дає зберегти дані (приватний режим?) — перехід неможливий');
  }
  log(step, '·', `перехід до Google: ${modeName(standalone())}, клієнт ${clientName()}, ${withId ? 'id_token + токен' : 'лише токен'}`);
  location.assign(authUrl(kind, state, nonce, withId));
}
// Повернення з Google: відповідь лежить у хвості адреси.
function takeReturn() {
  const h = location.hash.slice(1);
  if (!/(^|&)(access_token|id_token|error)=/.test(h)) return;
  const p = new URLSearchParams(h), pend = get('probe.pending');
  history.replaceState(null, '', location.pathname + location.search);   // токену в адресі не місце
  drop('probe.pending');
  const step = pend?.kind === 'silent' ? '2 тихе оновлення' : '1а вхід переходом';
  if (!pend) return log(step, '-', 'повернулись, але запису про початок переходу в сховищі немає — схоже, повернення відкрилось в іншому місці, ніж починалось (інший браузер чи окреме сховище)');
  const took = Date.now() - pend.t0;
  // Це лише довідка про місце повернення; чи вдався сам крок, кажуть рядки нижче.
  log(step, pend.mode === standalone() ? '·' : '-', `починали: ${modeName(pend.mode)} → повернулись: ${modeName(standalone())}, за ${took} мс`);
  if (p.get('state') !== pend.state) return log(step, '-', 'state не збігся — відповідь відкинуто');
  if (p.get('error')) return log(step, '-', `Google відповів помилкою: ${short(p.get('error'))}${p.get('error_subtype') ? ' / ' + short(p.get('error_subtype')) : ''}`);
  const access = p.get('access_token'), idt = p.get('id_token'), scope = p.get('scope') || '';
  if (pend.withId) {
    if (!idt) log(step, '-', 'id_token не повернувся');
    else {
      try {
        const c = jwt(idt);
        idToken = idt;
        try { sessionStorage.setItem('probe.idtoken', idt); } catch { /* нічого */ }
        put('probe.sub', String(c.sub || ''));
        log(step, c.nonce === pend.nonce && c.aud === pend.cid ? '+' : '-', `id_token є; nonce ${c.nonce === pend.nonce ? 'збігся' : 'НЕ збігся'}; виданий ${c.aud === pend.cid ? 'тому клієнту, яким входили' : 'ІНШОМУ клієнту'}`);
      } catch (e) { log(step, '-', 'id_token не розібрався: ' + short(e.message)); }
    }
  }
  if (!access) return log(step, '-', 'токен доступу не повернувся');
  const drive = scope.split(' ').includes(SCOPE);
  keepToken(access, p.get('expires_in'), scope, pend.kind === 'silent' ? 'тихе оновлення' : 'перехід', pend.client);
  log(step, drive ? '+' : '-', `токен доступу є; заявлений термін ${p.get('expires_in')} с; дозвіл на теку Диска ${drive ? 'є' : 'НЕМАЄ (галочку зняли або не дали)'}`);
  check('після повернення');
}

// ── 1б: Firebase ──────────────────────────────────────────────────
// Окремий екземпляр з пам'яттю лише у вкладці: вхід справжнього застосунку на цьому
// пристрої не чіпаємо. У базу нічого не пишемо й не читаємо.
async function firebase() {
  const step = '1б Firebase';
  if (!idToken) return log(step, '-', 'немає id_token — спершу крок 1а з галочкою «просити й id_token»');
  if (second()) log(step, '·', 'увімкнено другий клієнт: Firebase приймає токени лише клієнтів зі свого списку, відмова тут очікувана');
  try {
    const [a, au] = await Promise.all([import(FB + 'firebase-app.js'), import(FB + 'firebase-auth.js')]);
    const app = a.getApps().find(x => x.name === 'probe') || a.initializeApp(FIREBASE, 'probe');
    let auth;
    try { auth = au.initializeAuth(app, { persistence: au.inMemoryPersistence }); } catch { auth = au.getAuth(app); }
    const r = await au.signInWithCredential(auth, au.GoogleAuthProvider.credential(idToken));
    log(step, '+', `Firebase прийняв id_token (uid ${r.user.uid.slice(0, 4)}…, ${r.user.uid.length} знаків)`);
    await au.signOut(auth);
  } catch (e) { log(step, '-', 'Firebase відмовив: ' + short(e.code || e.message)); }
}

// ── Диск ──────────────────────────────────────────────────────────
async function api(url, opts = {}) {
  const t = token();
  if (!t) throw new Error('немає токена — спершу крок 1а або 3а');
  const res = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + t.access, ...opts.headers } });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* не JSON */ }
  return { status: res.status, ok: res.ok, body, text };
}
const why = r => short(r.body?.error?.errors?.[0]?.reason || r.body?.error?.status || '') + (r.body?.error?.message ? ' — ' + short(r.body.error.message) : '');
const list = () => api(`${DRIVE}?spaces=appDataFolder&pageSize=100&fields=${encodeURIComponent('files(id,name,modifiedTime,size)')}`);
// Записи з файлу або null, коли прочитати не вдалося: невдале читання — не порожній файл,
// інакше запис стер би рядки інших пристроїв.
async function content(id, step) {
  const r = await api(`${DRIVE}/${encodeURIComponent(id)}?alt=media`);
  if (!r.ok) { log(step, '-', `вміст файлу не прочитався: ${r.status} ${why(r)}`); return null; }
  return Array.isArray(r.body?.writes) ? r.body.writes.slice(-20) : [];
}
async function write() {
  const step = '1в запис на Диск';
  try {
    const l = await list();
    if (!l.ok) return log(step, '-', `перелік теки: ${l.status} ${why(l)}`);
    const mine = (l.body.files || []).filter(f => f.name === FILE);
    const writes = mine.length ? await content(mine[0].id, step) : [];
    if (!writes) return;
    writes.push({ device: deviceName().slice(0, 40), mode: modeName(standalone()), client: tokenClient(), at: new Date().toISOString() });
    const data = JSON.stringify({ writes });
    let r;
    if (mine.length) {
      r = await api(`${UPLOAD}/${encodeURIComponent(mine[0].id)}?uploadType=media&fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: data });
    } else {
      const b = 'probe' + rnd();
      const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: FILE, parents: ['appDataFolder'] })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${data}\r\n--${b}--`;
      r = await api(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${b}` }, body });
    }
    log(step, r.ok ? '+' : '-', r.ok ? `${mine.length ? 'файл оновлено' : 'файл створено'}; записів у ньому: ${writes.length}; у теці файлів: ${(l.body.files || []).length + (mine.length ? 0 : 1)}` : `${r.status} ${why(r)}`);
  } catch (e) { log(step, '-', short(e.message)); }
}
async function read() {
  const step = '1г читання з Диска';
  try {
    const l = await list();
    if (!l.ok) return log(step, '-', `перелік теки: ${l.status} ${why(l)}`);
    const files = l.body.files || [], mine = files.filter(f => f.name === FILE);
    if (!mine.length) return log(step, '·', `тестового файлу в теці немає; усього файлів у теці: ${files.length} (токен клієнта ${tokenClient()})`);
    const writes = await content(mine[0].id, step);
    if (!writes) return;
    log(step, '+', `токен клієнта ${tokenClient()} бачить файл; записали: ${writes.map(w => `${short(w.device)} / ${short(w.mode)} / клієнт ${short(w.client)} / ${short(w.at).slice(11, 19)}`).join('; ') || 'нічого'}`);
    if (mine.length > 1) log(step, '·', `файлів із цією назвою: ${mine.length} (Диск дозволяє однакові назви)`);
  } catch (e) { log(step, '-', short(e.message)); }
}
async function remove() {
  const step = 'видалення файлу';
  try {
    const l = await list();
    if (!l.ok) return log(step, '-', `перелік теки: ${l.status} ${why(l)}`);
    const mine = (l.body.files || []).filter(f => f.name === FILE);
    let gone = 0;
    for (const f of mine) { const r = await api(`${DRIVE}/${encodeURIComponent(f.id)}`, { method: 'DELETE' }); if (r.ok) gone++; else log(step, '-', `${r.status} ${why(r)}`); }
    const after = await list();
    log(step, gone === mine.length ? '+' : '-', `видалено ${gone} з ${mine.length}; лишилось файлів у теці: ${after.ok ? (after.body.files || []).length : '?'}`);
  } catch (e) { log(step, '-', short(e.message)); }
}

// ── 4: скільки живе токен ─────────────────────────────────────────
// quiet — фонова перевірка: пишемо у звіт лише момент, коли Диск перестав пускати.
async function check(note = '', quiet = false) {
  const step = '4 токен', t = token();
  if (!t) { if (!quiet) log(step, '-', 'токена немає'); return; }
  const age = mins(Date.now() - t.at);
  try {
    const r = await list();
    if (r.ok) {
      put('probe.token', { ...t, okAt: Date.now() });
      if (!quiet) log(step, '+', `вік ${age} хв (${t.via}, клієнт ${t.client})${note ? ', ' + note : ''}: Диск пускає (200)`);
    } else if (r.status === 401 && !t.dead) {
      // Сторінка могла спати (погашений екран), тож знаємо лише проміжок, а не мить.
      put('probe.token', { ...t, dead: Date.now() });
      log(step, '-', `Диск перестав пускати: 401 ${why(r)}; токен помер між ${t.okAt ? mins(t.okAt - t.at) : 0}-ю і ${age}-ю хв`);
    } else if (!quiet) {
      log(step, '-', `вік ${age} хв (${t.via}): Диск відповів ${r.status} ${why(r)}`);
    }
  } catch (e) { if (!quiet) log(step, '-', `вік ${age} хв: запит не пройшов (${short(e.message)}); мережа: ${navigator.onLine ? 'є' : 'немає'}`); }
  render();
}

// ── 3: бібліотека Google Identity Services (спливне вікно) ────────
let gisLoading = null;
const loadGis = () => (gisLoading ??= new Promise((ok, fail) => {
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client';
  s.onload = ok; s.onerror = () => { gisLoading = null; fail(new Error('бібліотека не завантажилась')); };
  document.head.append(s);
}));
// Бібліотеку вантажимо заздалегідь: виклик має йти одразу з натискання, інакше
// браузер вважає спливне вікно непроханим.
async function gis(silent) {
  const step = silent ? '3б спливне вікно, тихо' : '3а спливне вікно';
  if (!globalThis.google?.accounts?.oauth2) {
    try { await loadGis(); } catch (e) { return log(step, '-', short(e.message)); }
    return log(step, '·', 'бібліотека щойно завантажилась — натисни кнопку ще раз (вікно має відкритись прямо з натискання)');
  }
  const t0 = Date.now(), mode = standalone(), name = clientName();
  // У застосунку з головного екрана вікно може не відповісти взагалі: тоді так і пишемо.
  let answered = false;
  setTimeout(() => { if (!answered) log(step, '-', 'за 60 с вікно не відповіло ні токеном, ні помилкою'); }, 60000);
  const client = google.accounts.oauth2.initTokenClient({
    client_id: clientId(), scope: SCOPE,
    callback: r => {
      answered = true;
      if (r.error) return log(step, '-', `відмова: ${short(r.error)} ${short(r.error_description || '')}`);
      const drive = google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE);
      keepToken(r.access_token, r.expires_in, r.scope, silent ? 'спливне вікно, тихо' : 'спливне вікно', name);
      log(step, drive ? '+' : '-', `токен є за ${Date.now() - t0} мс; ${modeName(mode)} → ${modeName(standalone())}; заявлений термін ${r.expires_in} с; дозвіл на теку Диска ${drive ? 'є' : 'НЕМАЄ'}`);
      check('після спливного вікна');
    },
    error_callback: e => (answered = true, log(step, '-', `вікно не спрацювало: ${short(e.type)} ${short(e.message || '')}`)),
  });
  log(step, '·', `відкриваємо вікно: ${modeName(mode)}, клієнт ${clientName()}`);
  const sub = get('probe.sub', '');
  client.requestAccessToken(silent ? { prompt: '', ...(sub ? { login_hint: sub } : {}) } : { prompt: 'consent' });
}

// ── екран ─────────────────────────────────────────────────────────
function render() {
  const t = token();
  const tok = !t ? 'немає' : `${t.via}, клієнт ${t.client}, вік ${mins(Date.now() - t.at)} хв, заявлено ${t.expiresIn} с${t.dead ? `, помер між ${t.okAt ? mins(t.okAt - t.at) : 0}-ю і ${mins(t.dead - t.at)}-ю хв` : ''}`;
  $('status').textContent = [
    `пристрій: ${deviceName()}`,
    `зараз: ${modeName(standalone())}; мережа: ${navigator.onLine ? 'є' : 'немає'}`,
    `клієнт: ${clientName()}`,
    `адреса повернення (має бути в клієнті): ${redirectUri()}`,
    `джерело (JavaScript origin): ${location.origin}`,
    `токен: ${tok}`,
    `id_token у вкладці: ${idToken ? 'є' : 'немає'}; підказка акаунта: ${get('probe.sub', '') ? 'є' : 'немає'}`,
  ].join('\n');
  $('log').textContent = get('probe.log', []).join('\n') || 'поки порожньо';
}
const report = () => `${$('status').textContent}\n\n${$('log').textContent}`;

const acts = {
  login: () => go('login'),
  silent: () => go('silent'),
  firebase, write, read,
  gis: () => gis(false),
  'gis-silent': () => gis(true),
  check: () => check(),
  delete: remove,
  copy: () => navigator.clipboard.writeText(report()).then(() => log('звіт', '·', 'скопійовано'), () => log('звіт', '-', 'буфер недоступний — зроби скріншот')),
  clear: () => { drop('probe.log'); $('last').textContent = ''; render(); },
  wipe: () => {
    KEYS.forEach(drop);
    try { sessionStorage.removeItem('probe.idtoken'); } catch { /* нічого */ }
    idToken = '';
    $('last').textContent = 'стерто все, що проба зберегла на цьому пристрої';
    init();
  },
};
document.addEventListener('click', e => {
  const act = e.target.closest('button[data-act]')?.dataset.act;
  if (!act || !acts[act]) return;
  // Одразу видно, що натискання прийнято; результат замінить цей рядок.
  $('last').textContent = `виконую: ${e.target.closest('button').textContent.trim()} …`;
  acts[act]();
});

function init() {
  $('device').value = get('probe.device', '');
  $('client2').value = get('probe.client2', '');
  $('useClient2').checked = !!get('probe.useClient2');
  $('withId').checked = get('probe.withId', true) !== false;
  render();
}
$('device').addEventListener('input', e => { put('probe.device', e.target.value.trim().slice(0, 40)); render(); });
$('client2').addEventListener('input', e => { put('probe.client2', e.target.value.trim()); render(); });
$('useClient2').addEventListener('change', e => {
  if (e.target.checked && !isClient(get('probe.client2', ''))) { e.target.checked = false; log('5 інший клієнт', '-', 'ID другого клієнта не схожий на справжній'); }
  put('probe.useClient2', e.target.checked);
  // Токен і id_token видані попереднім клієнтом: з ними перевірка «другий клієнт бачить
  // теку» показала б чуже. Прибираємо — новим клієнтом треба ввійти наново.
  if (token() || idToken) {
    drop('probe.token'); idToken = '';
    try { sessionStorage.removeItem('probe.idtoken'); } catch { /* нічого */ }
    log('5 інший клієнт', '·', `тепер клієнт ${clientName()}; попередній токен прибрано — увійди наново (1а або 3а)`);
  }
  render();
});
$('withId').addEventListener('change', e => put('probe.withId', e.target.checked));
setInterval(() => { if ($('auto').checked && token() && !token().dead) check('', true); else render(); }, 60000);
addEventListener('online', render); addEventListener('offline', render);
// Повернулись на сторінку (екран гас, застосунок був у фоні): одразу дивимось, чи живий токен.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if ($('auto').checked && token() && !token().dead) check('', true); else render();
});

init();
takeReturn();
loadGis().catch(() => {});   // щоб крок 3 відкривав вікно з першого натискання
