// Особисте на Диску Google: запити до прихованої теки застосунку й цикл звірки
// чотирьох сховищ пристрою з файлами там. Самі рішення (який файл лишити,
// чи треба писати, чи свіжий токен) — у drivesync.js; тут лише мережа,
// розклад і стан. Головне правило: не перезаписувати те, чого не прочитали.
// localStorage, document, navigator і fetch беремо лише всередині функцій —
// так модуль імпортується й під Node.

import { FILES, byName, pickDuplicates, parseFile, fileBody, needsUpload, covered, tokenFresh } from './drivesync.js';

const TOKEN_KEY = 'mws.drive.token';
const STATE_KEY = 'mws.drive.state';
const DEBOUNCE = 3000;                    // запис через 3 с після останньої місцевої зміни
const TICK = 60000;                       // щохвилинна перевірка, поки вкладка на екрані
const RETRY = [5000, 15000, 60000];       // повтор після помилки, далі щохвилини
const REQ_TIMEOUT = 30000;                // довше запит не чекаємо
const STOPPED = new Error('drive: зупинено');

let base = 'https://www.googleapis.com';
let stores = {};
let st = { uid: null, files: {} };       // { uid, files: { [сховище]: { id, version, dirty } } }
let state = 'off';
let active = false;
let session = 0;                         // росте на кожен stop(): запити старого сеансу вже нічого не змінюють
let halted = false;                      // був 401 — чекаємо нового setToken
let tokGen = 0;                          // росте на кожен setToken: 401 від старого токена не зупиняє новий
let fails = 0;
let running = null, queued = null, lastOk = false, ranSession = 0, ranTok = 0;
const inflight = new Set();              // AbortController запитів у дорозі
let debounce = null, tick = null, retry = null;
const subs = new Set();
const seen = new Set();                  // сховища, що в цьому сеансі вже отримали стан із Диска
const gen = {};                          // лічильник місцевих змін: чи не прийшла нова під час запису
const hooked = new WeakSet();

function load(key) {
  try { return JSON.parse(globalThis.localStorage.getItem(key)); } catch { return null; }
}
function persist() {
  try { globalThis.localStorage.setItem(STATE_KEY, JSON.stringify(st)); } catch { /* приватне вікно — живемо в пам'яті */ }
}
function setState(s) {
  if (s === state) return;
  state = s;
  // Помилка підписника не має зламати цикл.
  subs.forEach(fn => { try { fn(s); } catch { /* нічого */ } });
}
const fileState = name => (st.files[name] ||= { id: '', version: '', dirty: false });
const online = () => globalThis.navigator?.onLine !== false;

// Помилка запиту: status — код відповіді, net — мережа не відповіла зовсім,
// tokGen — з яким токеном ішов запит.
function failure(status, net, tokGen) {
  return Object.assign(new Error(`drive: ${status || 'мережа'}`), { status, net, tokGen });
}

// Один запит до Диска. Завислий запит обривається за REQ_TIMEOUT (як збій мережі),
// stop() обриває всі, що в дорозі; відповідь старого сеансу відкидається.
async function req(method, path, { body, type, text = false } = {}) {
  const my = session, myTok = tokGen;
  const headers = { Authorization: 'Bearer ' + (token()?.token || '') };
  if (type) headers['Content-Type'] = type;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), REQ_TIMEOUT);
  inflight.add(ctl);
  try {
    let res;
    try { res = await globalThis.fetch(base + path, { method, headers, body, signal: ctl.signal }); } catch {
      throw my !== session ? STOPPED : failure(0, true, myTok);
    }
    if (my !== session) throw STOPPED;
    if (!res.ok) throw failure(res.status, false, myTok);
    let out;
    try { out = res.status === 204 ? null : text ? await res.text() : await res.json(); } catch {
      throw my !== session ? STOPPED : failure(0, true, myTok);
    }
    if (my !== session) throw STOPPED;
    return out;
  } finally {
    clearTimeout(timer);
    inflight.delete(ctl);
  }
}

// Вміст файла; null — файла вже немає (404).
async function download(id) {
  try { return await req('GET', `/drive/v3/files/${id}?alt=media`, { text: true }); } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}

// Файл, що лише створено метаданими, ще порожній (запис вмісту не дійшов) —
// у ньому нема чого губити, тож це порожній список, а не зіпсований файл.
const parse = text => (text === '' ? { ok: true, recs: [] } : parseFile(text));

// Записати сховище цілком. 404 за відомим id — файл зник: створити наново.
async function write(name, again = false) {
  const f = fileState(name), g = gen[name] || 0;
  let r;
  try {
    r = await req('PATCH', `/upload/drive/v3/files/${f.id}?uploadType=media&fields=id,version`,
      { body: fileBody(stores[name].raw()), type: 'application/json' });
  } catch (e) {
    if (e.status !== 404 || again) throw e;
    f.id = ''; f.version = ''; persist();
    return create(name);
  }
  f.version = String(r.version);
  // Зміна, що прийшла під час запису, у файл могла не потрапити — лишаємо позначку.
  if ((gen[name] || 0) === g) f.dirty = false;
  persist();
}

// Створення — двома запитами: метадані, потім вміст (без multipart).
async function create(name) {
  const m = await req('POST', '/drive/v3/files?fields=id,version',
    { body: JSON.stringify({ name: FILES[name], parents: ['appDataFolder'] }), type: 'application/json' });
  const f = fileState(name);
  f.id = m.id; f.version = ''; persist();
  await write(name, true);
}

// Звірка одного сховища; found — файли з цією назвою зі списку теки.
// false — файл не розібрано: ні файл, ні сховище не чіпаємо.
async function syncStore(name, found) {
  const store = stores[name], f = fileState(name);
  // Крок 4: файла немає — створити з того, що на пристрої (навіть порожнього).
  if (!found?.length) {
    await create(name);
    seen.add(name);
    return true;
  }
  const { keep, drop } = pickDuplicates(found);
  let remote = null;
  // Крок 2: завантажуємо, коли версія інша, ніж бачена, або є дублікати. Перший раз
  // у сеансі — завжди: збережена версія з минулого сеансу не доводить, що сховище
  // справді її містить (запис у localStorage міг не вдатись, сховище могли очистити).
  if (!seen.has(name) || drop.length || keep.id !== f.id || !f.version || String(keep.version) !== f.version) {
    const got = [];
    for (const file of [keep, ...drop]) {
      const text = await download(file.id);
      if (text === null) continue;                    // зник між списком і читанням
      const p = parse(text);
      if (!p.ok) return false;
      got.push({ file, recs: p.recs });
    }
    for (const g of got) store.applyRemote(g.recs);
    remote = got.find(g => g.file === keep)?.recs;
    if (!remote) {
      // Основний файл зник — забути id і створити наново з уже злитого.
      f.id = ''; f.version = ''; persist();
      await create(name);
      seen.add(name);
      return true;
    }
    f.id = keep.id; f.version = String(keep.version); persist();
  }
  seen.add(name);
  // Крок 3: записати, коли є незаписані зміни або на пристрої свіжіше за завантажене.
  if (f.dirty || (remote && needsUpload(store.raw(), remote))) await write(name);
  // Дублікати прибираємо лише тепер: усе з них уже злито й записано в основний.
  for (const d of drop) {
    try { await req('DELETE', `/drive/v3/files/${d.id}`); } catch (e) { if (e.status !== 404) throw e; }
  }
  return true;
}

function scheduleRetry() {
  clearTimeout(retry);
  retry = setTimeout(() => { retry = null; syncNow(); }, RETRY[Math.min(fails, RETRY.length - 1)]);
  fails++;
}

// Повний цикл по всіх сховищах; true — обійшлось без помилки.
async function cycle() {
  if (!active) return false;
  if (halted || !tokenFresh(token(), Date.now(), 0)) {
    setState(state === 'signin' ? 'signin' : 'paused');
    return false;
  }
  setState('syncing');
  try {
    // Крок 1: один запит списку теки.
    const list = await req('GET', '/drive/v3/files?spaces=appDataFolder&fields=files(id,name,version,createdTime)');
    const groups = byName(list?.files);
    let ok = true;
    for (const name of Object.keys(FILES)) {
      if (stores[name] && !(await syncStore(name, groups[FILES[name]]))) ok = false;
    }
    fails = 0;
    clearTimeout(retry); retry = null;
    setState(ok ? 'ok' : 'error');
    return ok;
  } catch (e) {
    if (e === STOPPED) return false;
    if (e.status === 401) {
      // 401 на запит зі старим токеном не зупиняє новий: його цикл уже в черзі.
      if (e.tokGen === tokGen) { halted = true; setState('paused'); }
      return false;
    }
    setState(e.net || !online() ? 'offline' : 'error');
    scheduleRetry();
    return false;
  }
}

const anyDirty = () => Object.values(st.files).some(f => f.dirty);

// Цикли не накладаються: виклик під час циклу чекає його й запускає ще один,
// лише якщо тим часом зʼявились незаписані зміни (або цикл був зі старого сеансу
// чи зі старим токеном).
function syncNow() {
  if (running) {
    queued ||= running.then(() => {
      queued = null;
      return anyDirty() || ranSession !== session || ranTok !== tokGen ? syncNow() : lastOk;
    });
    return queued;
  }
  ranSession = session; ranTok = tokGen;
  running = cycle().then(ok => { lastOk = ok; return ok; }).finally(() => { running = null; });
  return running;
}

// Місцева зміна: позначка (переживає перезавантаження) і запис через 3 с.
function onLocalChange(name) {
  if (!active) return;
  gen[name] = (gen[name] || 0) + 1;
  fileState(name).dirty = true;
  persist();
  clearTimeout(debounce);
  debounce = setTimeout(() => { debounce = null; syncNow(); }, DEBOUNCE);
}

function onVisible() {
  if (!globalThis.document?.hidden) syncNow();
}
function onOnline() {
  syncNow();
}

function token() {
  return load(TOKEN_KEY);
}

export const drive = {
  get state() { return state; },
  onState(fn) { subs.add(fn); },
  synced: name => seen.has(name),
  configure(opts = {}) {
    if (opts.base) base = opts.base;
    if (opts.stores) stores = opts.stores;
  },
  setToken(tok) {
    try {
      if (tok) globalThis.localStorage.setItem(TOKEN_KEY, JSON.stringify(tok));
      else globalThis.localStorage.removeItem(TOKEN_KEY);
    } catch { /* приватне вікно */ }
    tokGen++;
    halted = false;
    if (tok && active) syncNow();
  },
  token,
  start(uid) {
    if (active) drive.stop();
    const saved = load(STATE_KEY);
    if (saved && saved.uid === uid && saved.files && typeof saved.files === 'object') {
      st = { uid, files: {} };
      for (const name of Object.keys(FILES)) {
        const f = saved.files[name];
        if (f) st.files[name] = { id: String(f.id || ''), version: String(f.version || ''), dirty: f.dirty === true };
      }
    } else {
      // Інший власник (або стану нема) — чужий стан відкидаємо.
      if (st.uid !== uid) seen.clear();
      st = { uid, files: {} };
      persist();
    }
    active = true;
    for (const [name, s] of Object.entries(stores)) {
      if (FILES[name] && !hooked.has(s)) { hooked.add(s); s.onLocal(() => onLocalChange(name)); }
    }
    tick = setInterval(() => { if (!globalThis.document?.hidden && online()) syncNow(); }, TICK);
    globalThis.document?.addEventListener?.('visibilitychange', onVisible);
    globalThis.addEventListener?.('online', onOnline);
    return syncNow();
  },
  stop() {
    active = false;
    session++;
    clearTimeout(debounce); clearTimeout(retry); clearInterval(tick);
    debounce = retry = tick = null;
    inflight.forEach(c => c.abort());         // разом із ними знімаються й їхні таймери
    globalThis.document?.removeEventListener?.('visibilitychange', onVisible);
    globalThis.removeEventListener?.('online', onOnline);
    setState('off');
  },
  // Вихід чи зміна власника: стерти токен і стан звірки.
  forget() {
    drive.stop();
    try {
      globalThis.localStorage.removeItem(TOKEN_KEY);
      globalThis.localStorage.removeItem(STATE_KEY);
    } catch { /* нічого */ }
    st = { uid: null, files: {} };
    seen.clear();
    halted = false;
    fails = 0;
  },
  syncNow,
  // Сховище змінилось не місцевою правкою (applyRemote з іншого джерела, напр.
  // хвіст із Firestore): записати його на Диск так само, як місцеву зміну.
  touch(name) { onLocalChange(name); },
  // Перечитати всі файли й перевірити, що кожен запис пристрою вже на Диску.
  async verify() {
    if (!tokenFresh(token(), Date.now(), 0)) return false;
    try {
      const groups = byName((await req('GET', '/drive/v3/files?spaces=appDataFolder&fields=files(id,name,version,createdTime)'))?.files);
      for (const name of Object.keys(FILES)) {
        if (!stores[name]) continue;
        const found = groups[FILES[name]];
        const text = found?.length ? await download(pickDuplicates(found).keep.id) : null;
        const p = text === null ? { ok: true, recs: [] } : parse(text);
        if (!p.ok || !covered(stores[name].raw(), p.recs)) return false;
      }
      return true;
    } catch {
      return false;
    }
  },
  setSignin() { setState('signin'); },
};
