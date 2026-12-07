// Особисте на Диску Google: лише рішення — який режим, чи свіжий токен,
// чи можна тихо його поновити, чи треба вивантажити файл, які дублікати
// прибрати. Без мережі, DOM і localStorage, тому все це покрито тестами.

// Доступ лише до прихованої теки застосунку на Диску, не до файлів людини.
export const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

// Файли в теці застосунку: по одному на кожен вид особистого.
export const FILES = { entries: 'entries.json', friends: 'friends.json', listdefs: 'listdefs.json', prefs: 'prefs.json' };

const FILE_VERSION = 1;
const SILENT_GAP = 300000;   // тиха спроба поновити токен — не частіше ніж раз на 5 хв

// Чи ввімкнена нова схема цій людині (PERSONAL.driveFor у config.js).
export function enabledFor(personal, uid) {
  const list = personal?.driveFor;
  return list === 'all' || (Array.isArray(list) && list.includes(uid));
}

// Чи ще можна лишатись у старому режимі (особисте у Firestore). Дата, що не
// розбирається, вважається відкритою: описка в config.js не має вимкнути старий
// режим усім одразу.
export function legacyOpen(personal, now) {
  const until = Date.parse(personal?.legacyUntil);
  return !Number.isFinite(until) || now < until;
}

// Режим роботи. Порядок правил важливий: аварійне повернення й вимкнений
// перемикач перемагають усе; хто вже перейшов на Диск — лишається там,
// навіть коли токена зараз немає (це пауза, а не інший режим).
export function pickMode({ rollback, enabled, legacyOpen, stored, hasToken, firestoreHasData, marker }) {
  if (rollback || !enabled) return 'legacy';
  if (stored === 'drive') return 'drive';
  if (hasToken) return 'migrate';
  if (legacyOpen && firestoreHasData && !marker) return 'legacy';
  return 'local';
}

// Режим, коли вибрати за станом Firestore не вийшло: перенесення не вдалось або
// сервер не відповів. known — { firestoreHasData, marker } зі справжнього читання
// або null. save — чи записати режим (лише коли збереженого не було, а стан відомий).
// Після дати вимкнення legacy не синхронізується: тоді local, нічого не записуючи.
// moved — збережена разом із local позначка «дані вже на Диску» (storedMoved); у
// відповіді moved — чи цей local застарілий: збережене moved або відома позначка переходу.
export function fallbackMode({ stored, moved = false, known, legacyOpen }) {
  const out = (mode, save) => ({ mode, save, moved: mode === 'local' && ((stored === 'local' && !!moved) || !!known?.marker) });
  if (stored === 'drive' || stored === 'local') return out(stored, false);
  if (stored === 'legacy') return out(legacyOpen ? 'legacy' : 'local', false);
  if (!known) return out(legacyOpen ? 'legacy' : 'local', false);
  return out(pickMode({ rollback: false, enabled: true, legacyOpen, stored: '', hasToken: false, ...known }), true);
}

// Повторний вибір (мережа зʼявилась), коли режим лишився тим самим. local тут означає, що
// сервер щойно прочитано (без токена й без збереженого drive), тож marker — справжній стан:
// moved змінюється лише за ним ('mark'), інакше нічого не перезапускаємо ('keep').
export function againPlan({ mode, current, moved, marker }) {
  if (mode !== current) return 'restart';
  return mode === 'local' && !!marker !== !!moved ? 'mark' : 'keep';
}

// Чи можна записати режим next поверх збереженого: хто вже перейшов на Диск, лишається
// там — local (напр. з сусідньої вкладки, що побачила позначку) його не перезаписує.
export function canSaveMode(stored, next) {
  return !(stored === 'drive' && next === 'local');
}

// Збережений режим пристрою (mws.personal = { uid, mode, moved }); запис іншої людини
// чи щось незрозуміле — '' (режиму немає).
export function storedMode(rec, uid) {
  return rec && typeof rec === 'object' && rec.uid === uid && ['legacy', 'drive', 'local'].includes(rec.mode) ? rec.mode : '';
}
// Чи збережений local — застарілий пристрій (дані вже на Диску). Старі записи без поля — ні.
export const storedMoved = (rec, uid) => storedMode(rec, uid) === 'local' && rec.moved === true;

// Позначка переходу users/{uid}/prefs/storage — не налаштування: у сховище prefs
// (а з ним і в prefs.json на Диску) вона не потрапляє.
export const MARKER = 'storage';
export const withoutMarker = recs => (recs || []).filter(r => r?.id !== MARKER);
export const hasMarker = recs => (recs || []).some(r => r?.id === MARKER && r.mode === 'drive');

// Стан Диска (drive.state) → стан у шапці. 'off' — Диск ще не запущено.
export function headerState(s) {
  if (s === 'ok' || s === 'syncing') return 'synced';
  if (s === 'paused' || s === 'signin') return 'paused';
  if (s === 'offline' || s === 'error') return s;
  return 'connecting';
}

// Хвіст адреси після повернення від Google. null — це не наша відповідь
// (немає state або немає ні токенів, ні помилки).
export function parseReturn(hash) {
  const p = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  const state = p.get('state');
  const idToken = p.get('id_token') || '';
  const accessToken = p.get('access_token') || '';
  const error = p.get('error') || '';
  if (!state || !(idToken || accessToken || error)) return null;
  const expiresIn = Number(p.get('expires_in')) || 0;
  const scopes = (p.get('scope') || '').split(' ').filter(Boolean);
  return { state, idToken, accessToken, expiresIn, scopes, error };
}

// Чи людина дала доступ до теки застосунку (галочку на екрані Google можна зняти).
export function hasDriveScope(scopes) {
  return Array.isArray(scopes) && scopes.includes(SCOPE);
}

// Рядкове поле із середньої частини JWT (base64url без доповнення, UTF-8);
// '' — токен не розібрали або поля немає чи воно не рядок. Підпис не перевіряється:
// це робить Firebase, а нам треба лише прочитати sub і nonce.
export function jwtClaim(idToken, name) {
  try {
    const parts = String(idToken).split('.');
    if (parts.length !== 3 || !parts[1]) return '';
    const part = parts[1];
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const v = JSON.parse(new TextDecoder().decode(bytes))?.[name];
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}

// sub (незмінний ідентифікатор акаунта Google); '' — не розібрали.
export function jwtSub(idToken) {
  return jwtClaim(idToken, 'sub');
}

// Токен видано тому самому акаунту, яким людина увійшла.
export function sameAccount(expectedSub, idToken) {
  return !!expectedSub && jwtSub(idToken) === expectedSub;
}

// Токен свіжий, якщо до кінця його дії лишається більше за запас (типово 10 хв).
export function tokenFresh(tok, now, marginMs = 600000) {
  return !!tok?.token && tok.exp - now > marginMs;
}

// Чи можна зараз тихо (без вікна) поновити токен: одна спроба на запуск,
// не частіше ніж раз на 5 хв і не поверх відкритого вікна, панелі чи поля вводу.
// margin — запас до кінця дії токена: на запуску поновлюємо наперед (10 хв), а коли
// вкладка повернулась на екран — лише мертвий токен (0). lastTry у майбутньому
// (годинник переводили назад) вважаємо відсутнім: інакше автоспроби стояли б, доки час не наздожене.
export function maySilent({ signedIn, online, mode, tok, now, lastTry, triedThisLaunch, busy, margin = 600000 }) {
  const last = lastTry && lastTry <= now ? lastTry : 0;
  return !!signedIn && !!online && mode === 'drive' && !tokenFresh(tok, now, margin)
    && !triedThisLaunch && now - last >= SILENT_GAP && !busy;
}

// Режим для maySilent. Під аварійним поверненням — жодного (нова схема мовчить).
// Режим цього сеансу вже вибрано — він; ще ні (запуск до SDK Firebase) — лише
// збережений drive того, кому схему й досі ввімкнено. Решта не бачить жодної зміни.
export function silentMode({ mode, rollback, enabled, stored }) {
  if (rollback) return '';
  if (mode) return mode;
  return enabled && stored === 'drive' ? 'drive' : '';
}

// Тиха спроба цього запуску вже була, а живого токена так і немає — це «Диск:
// потрібен вхід», а не пауза (і після перезавантаження вкладки теж).
export function signinAfterTry(tried, tok, now) {
  return !!tried && !tokenFresh(tok, now, 0);
}

// Розбір файла з Диска. 'version' — файл записала новіша версія сайту,
// його не можна чіпати; 'json' — файл зіпсований.
export function parseFile(text) {
  let data;
  try { data = JSON.parse(text); } catch { return { ok: false, reason: 'json' }; }
  if (!data || typeof data !== 'object') return { ok: false, reason: 'json' };
  if (typeof data.v === 'number' && data.v > FILE_VERSION) return { ok: false, reason: 'version' };
  // Будь-що інше, ніж рівно відома версія (немає, рядок, 0…), — файл зіпсований.
  if (data.v !== FILE_VERSION || !Array.isArray(data.recs)) return { ok: false, reason: 'json' };
  if (!data.recs.every(r => r && typeof r === 'object' && typeof r.id === 'string' && r.id)) return { ok: false, reason: 'json' };
  return { ok: true, recs: data.recs };
}

export function fileBody(recs) {
  return JSON.stringify({ v: FILE_VERSION, recs });
}

// Запис r є на Диску (у remote) не старішим за місцевий: updated і metaAt
// не менші. Відсутні мітки вважаються нулем.
function onRemote(r, remote) {
  const d = remote.get(r.id);
  return !!d && (d.updated || 0) >= (r.updated || 0) && (d.metaAt || 0) >= (r.metaAt || 0);
}

function byId(recs) {
  return new Map((recs || []).map(r => [r.id, r]));
}

// Кожен місцевий запис уже є на Диску (перевірка, що перенесення вдалося).
export function covered(localRecs, remoteRecs) {
  const remote = byId(remoteRecs);
  return (localRecs || []).every(r => onRemote(r, remote));
}

// Чи є на пристрої щось, чого бракує на Диску (новий запис, новіша зміна
// або мітка видалення). Порожній пристрій нічого не пише.
export function needsUpload(localRecs, remoteRecs) {
  return (localRecs || []).length > 0 && !covered(localRecs, remoteRecs);
}

// Кілька файлів з однією назвою (два пристрої створили одночасно):
// лишаємо найстаріший, за рівного часу — з меншим id.
export function pickDuplicates(files) {
  const sorted = [...files].sort((a, b) =>
    a.createdTime < b.createdTime ? -1 : a.createdTime > b.createdTime ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { keep: sorted[0], drop: sorted.slice(1) };
}

// Вміст теки, згрупований за назвою; чужі назви (не з FILES) відкидаються.
export function byName(files) {
  const known = new Set(Object.values(FILES));
  const out = {};
  for (const f of files || []) {
    if (known.has(f.name)) (out[f.name] ||= []).push(f);
  }
  return out;
}
