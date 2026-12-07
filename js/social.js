// Чиста логіка друзів і добірок за фільтром: без DOM і localStorage, тож
// працює й під Node. synced.js бере звідси очищення записів.
import { KIND_IDS, STATUS_IDS, filterSort, isId, str, half, cleanRecs, recItem, ANTI_KEY } from './logic.js';

export const PUBLIC_MAX = 500, LISTS_MAX = 8, FRIENDS_MAX = 100;

// Назва добірки йде в id документа Firestore: «/» і крапки там небезпечні
// (шлях, «.» і «..»), тому префікс і кодування. Живе тут, а не в synced.js,
// щоб не було циклу імпорту (synced.js імпортує cleanListDef звідси).
export const defId = name => 'l_' + encodeURIComponent(name);

const year = v => { const s = String(v ?? '').trim(); return /^\d{4}$/.test(s) ? s : ''; };

// Фільтр добірки з чого завгодно (хмара, посилання, localStorage) → відомий вигляд.
// rec — «лише з позначкою „раджу“»; поле є тільки коли ввімкнено, тож старі
// збережені умови лишаються тими самими. Роки навпаки міняємо місцями.
export function cleanListFilter(f) {
  f = f && typeof f === 'object' ? f : {};
  const mine = +f.mine;
  let from = year(f.from), to = year(f.to);
  if (from && to && from > to) [from, to] = [to, from];
  return {
    kinds: [...new Set(Array.isArray(f.kinds) ? f.kinds.filter(k => KIND_IDS.includes(k)) : [])],
    from, to,
    status: STATUS_IDS.includes(f.status) ? f.status : 'all',
    genres: [...new Set(Array.isArray(f.genres) ? f.genres.filter(g => typeof g === 'string' && g && g.length <= 40) : [])].slice(0, 6),
    mine: Number.isInteger(mine) && mine >= 1 && mine <= 10 ? String(mine) : '',
    ...(f.rec === true ? { rec: true } : {}),
  };
}

export const isEmptyFilter = f => {
  const c = cleanListFilter(f);
  return !c.kinds.length && !c.from && !c.to && c.status === 'all' && !c.genres.length && !c.mine && !c.rec;
};

// Що з полиці підходить під умови добірки. Роки тут свої, не як у бібліотеці:
// лише «від» — від того року й далі, лише «до» — до того року включно.
export function listMatch(entries, f, sort = 'title', dir = 1) {
  const c = cleanListFilter(f), a = +c.from || 0, b = +c.to || 9999;
  const out = filterSort(entries, { ...c, from: '', to: '', status: c.status === 'all' ? undefined : c.status }, sort, dir);
  return c.from || c.to ? out.filter(e => { const y = parseInt(e.year, 10); return y >= a && y <= b; }) : out;
}

// Ручний вибір поверх умов: plus — позначене рукою, minus — зняте рукою.
// Показане = (те, що підходить під умови ∪ plus) \ minus; зміна умов їх не чіпає.
export const manualPick = (matchIds, plus, minus) => {
  const no = new Set(minus);
  return new Set([...matchIds, ...plus].filter(id => !no.has(id)));
};
// Клік по галочці: m = { plus, minus } (Set), matches — чи підходить запис під умови.
export function tickManual(m, id, matches, on) {
  if (on) { m.minus.delete(id); if (!matches) m.plus.add(id); }
  else { m.plus.delete(id); if (matches) m.minus.add(id); }
}

// Тайтл додали до добірки за умовами чи зняли з неї просто з картки: та сама
// позначка «рукою», що й у діалозі, — щоб «Сформувати знову» цього не скасувало.
// Повертає нові plus/minus для запису умов; сам def не змінює.
export function manualNote(def, id, matches, on) {
  const m = { plus: new Set(def?.plus), minus: new Set(def?.minus) };
  tickManual(m, id, matches, on);
  return { plus: [...m.plus], minus: [...m.minus] };
}

// Чи зайнята назва добірки (без огляду на регістр і пробіли по краях); except —
// добірка, яку саме редагують. Повертає наявну назву або ''.
export const nameTaken = (names, name, except = '') => {
  const k = v => String(v).trim().toLowerCase();
  return names.find(n => n !== except && k(n) === k(name)) || '';
};

// Сталий ключ добірки для посилання: 10 знаків [a-z0-9], створюється один раз.
const KEY_ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const listKey = (bytes = crypto.getRandomValues(new Uint8Array(10))) => Array.from(bytes, b => KEY_ABC[b % 36]).join('');
const isKey = v => typeof v === 'string' && /^[a-z0-9]{6,16}$/.test(v) && !(v in Object.prototype);
// Мапа «ключ → назва» для публічного документа: лише добірки, що ще існують.
export const colsOf = (defs, names) =>
  Object.fromEntries(defs.filter(d => isKey(d.key) && !d.priv && names.includes(d.name)).slice(0, 60).map(d => [d.key, d.name]));

// ── публічні й особисті списки ────────────────────────────────────
// Список публічний, доки його не зробили особистим: добірка — полем priv у своєму
// записі listdefs, автоматичні «Раджу» й «Не раджу» — записом 'lists' у prefs.
// vis — що з цього особисте: { recPriv, antiPriv, priv: Set назв добірок }.
export const listVis = (defs, pref) => ({
  recPriv: !!pref?.recPriv, antiPriv: !!pref?.antiPriv,
  priv: new Set((defs || []).filter(d => d.priv).map(d => d.name)),
});
// Публічний вигляд запису або null, коли показувати нічого. Особисте не виходить
// назовні нічим: ні тайтлом, ні назвою добірки, ні позначкою з особистого списку.
export function pubItem(e, vis) {
  const rec = !!e.rec && !vis.recPriv, anti = !!e.anti && !e.rec && !vis.antiPriv;
  const lists = (e.lists || []).filter(n => !vis.priv.has(n));
  return rec || anti || lists.length ? recItem({ ...e, rec, anti, lists }) : null;
}
// Чи можна оновлювати публічний документ: з входом — лише коли налаштування й добірки
// вже приїхали з хмари. Пристрій зі старою копією не знає, що список зробили особистим.
export const publishReady = (signedIn, prefsSynced, listdefsSynced) => !signedIn || (!!prefsSynced && !!listdefsSynced);

// «А, Б, В +2» — назви в підтвердженні й повідомленнях.
export const nameList = (titles, max = 6) =>
  titles.slice(0, max).join(', ') + (titles.length > max ? ` +${titles.length - max}` : '');

// Збереження добірки: які записи отримують який перелік міток. old — стара назва
// (порожньо — нова добірка), name — нова, picked — позначені id. Під час
// редагування склад замінюється рівно позначеним, а мітка перейменовується на місці.
// left — скільки записів нестиме назву після плану: нуль — добірки не стало б
// (усе позначене вже у 8 добірках), такий план застосовувати не можна.
export function listPlan(entries, old, name, picked) {
  const want = new Set(picked), out = { set: [], added: [], skipped: 0, left: 0 };
  for (const e of entries) {
    const cur = e.lists || [], has = !!old && cur.includes(old);
    let next = cur;
    if (want.has(e.id)) {
      if (has) next = [...new Set(cur.map(l => (l === old ? name : l)))];
      else if (cur.includes(name)) next = cur;
      else if (cur.length >= LISTS_MAX) out.skipped++;
      else { next = [...cur, name]; out.added.push(e.id); }
    } else if (has) next = cur.filter(l => l !== old);
    if (next.includes(name)) out.left++;
    if (next.length !== cur.length || next.some((l, i) => l !== cur[i])) out.set.push([e.id, next]);
  }
  return out;
}

// Запис сховища listdefs; мітки видалення проходять повз очищення (synced.js).
// Є для кожної добірки (у зібраної вручну умови порожні): key — сталий ключ для
// посилання, plus/minus — додане й зняте рукою поверх умов. Необов'язкові поля
// пишемо лише коли вони є, тож старі записи не змінюються.
const ids = v => [...new Set(Array.isArray(v) ? v.filter(isId) : [])].slice(0, 500);
export function cleanListDef(r) {
  const name = typeof r?.name === 'string' ? r.name.trim().slice(0, 40) : '';
  if (!name || r.id !== defId(name)) return null;
  const plus = ids(r.plus), minus = ids(r.minus);
  return {
    id: r.id, name, f: cleanListFilter(r.f), updated: Number.isFinite(r.updated) ? r.updated : 0,
    ...(isKey(r.key) ? { key: r.key } : {}), ...(plus.length ? { plus } : {}), ...(minus.length ? { minus } : {}),
    ...(r.priv === true ? { priv: true } : {}),
  };
}

// Що змінить «переформувати добірку»: додати відповідні без мітки, прибрати
// мітку з тих, що вже не підходять; записи з 8 добірками пропускаємо.
// manual — { plus, minus } з умов добірки: додане рукою не прибираємо, зняте не додаємо.
export function listDiff(entries, name, f, manual = {}) {
  const hit = manualPick(listMatch(entries, f).map(e => e.id), ids(manual.plus), ids(manual.minus));
  const has = e => (e.lists || []).includes(name);
  const out = { add: [], drop: [], skip: [] };
  for (const e of entries) {
    if (hit.has(e.id) && !has(e)) (e.lists?.length >= LISTS_MAX ? out.skip : out.add).push(e);
    else if (!hit.has(e.id) && has(e)) out.drop.push(e);
  }
  return out;
}

// Скільки записів понад межу публікації вийде, якщо addIds отримають мітку:
// опублікований — це рекомендований або такий, що вже в якійсь добірці.
export function publicOver(entries, addIds) {
  const isPub = e => e.rec || e.anti || e.lists?.length;
  const add = new Set(addIds);
  const total = entries.filter(e => isPub(e) || add.has(e.id)).length;
  return Math.max(0, total - PUBLIC_MAX);
}

// ── відповідь друга ───────────────────────────────────────────────
// Один документ на друга: його оцінки й коментарі до тайтлів чужого списку.
// Назва, тип і рік лежать у самому елементі, щоб власник бачив відповідь і без
// тайтла у своїй полиці. Ключ — лише справжній id IMDb: інакше в документ
// потрапить що завгодно.
// Мітка часу з хмари не може бути з далекого майбутнього: її пише сам автор, а нею
// міряємо «нове». Допускаємо добу запасу на розбіг годинників.
export const SKEW = 864e5;
const stamp = (v, now) => (Number.isFinite(v) ? Math.min(Math.max(v, 0), now + SKEW) : 0);

export function cleanReply(data, now = Date.now()) {
  const raw = data?.items && typeof data.items === 'object' ? data.items : {};
  const items = {};
  let count = 0;
  for (const [id, x] of Object.entries(raw)) {
    if (count >= 500) break;
    if (!isId(id) || !x || typeof x !== 'object') continue;
    const s = half(x.s), n = str(x.n, 500);
    if (!s && !n) continue;   // без оцінки й слів відповіді немає
    items[id] = {
      s, n, at: stamp(x.at, now), t: str(x.t, 300) || id,   // як у cleanRecs: без назви — id
      k: KIND_IDS.includes(x.k) ? x.k : 'series',
      y: str(typeof x.y === 'number' ? String(x.y) : x.y, 20),   // рік міг прийти числом
    };
    count++;
  }
  return { name: str(data?.name, 80), items, updated: stamp(Number(data?.updated), now) };
}

// x — елемент рекомендацій ({ id, k, t, y }).
export const replyItem = (x, s, n, now) => ({ s, n, at: now, t: x.t, k: x.k, y: x.y });

// Чи показувати другові оцінювання: у знімку (без ownerUid) і на власному
// посиланні оцінювати нікому; без входу — пропонуємо ввійти.
export const replyMode = ({ ownerUid, meUid, signedIn }) =>
  !ownerUid || ownerUid === meUid ? 'none' : signedIn ? 'rate' : 'signin';

// Мої оцінки з полиці для тайтлів чужого списку («Надіслати мої оцінки»).
export function shelfScores(entries, items) {
  const have = new Set(items.map(x => x.id));
  const out = {};
  for (const e of entries) if (have.has(e.id) && e.score > 0) out[e.id] = e.score;
  return out;
}

// Звідки «моя оцінка» в позначці збігу смаків. Правило одне: для збігу береться
// оцінка з полиці, а коли її там немає — поставлена на цьому списку; підпис має
// казати те саме. 'here' — поставлена тут (або тут надіслано ту саму, що на полиці);
// 'unsent' — є лише на полиці, на цей список не надіслана (і надіслати можна);
// 'shelf' — з полиці (надсилати нікуди або тут стоїть інша).
export const scoreFrom = ({ shelf, sent, canRate }) => (!shelf || sent === shelf ? 'here' : canRate && !sent ? 'unsent' : 'shelf');

// Вердикт збігу смаків — за відсотком; але «дуже схоже» не кажемо, коли хоч один
// тайтл позначено «розійшлись»: тоді «здебільшого схоже».
export const tasteVerdict = (pct, differ) => (pct >= 75 ? (differ ? 'taste.mostly' : 'taste.high') : pct >= 50 ? 'taste.mid' : 'taste.low');

// Куди повернути людину після входу: лише адреса чужого списку (#u=…).
// Значення лежить у localStorage, тож перевіряємо і при записі, і при читанні.
export const returnHash = h => (typeof h === 'string' && /^#u=[\w-]{1,128}(&c=[a-z0-9]{6,16})?(&l=[^#&]{1,400})?(&me=1)?$/.test(h) ? h : '');

// «Надіслати мої оцінки»: тайтли списку, які я оцінив на полиці, а тут ще ні.
// skip — id, з яких я навмисно зняв оцінку на списках цього автора: їх не пропонуємо.
export function sendList(entries, items, mineItems, skip) {
  const sc = shelfScores(entries, items), no = new Set(skip);
  return items.filter(x => Object.hasOwn(sc, x.id) && !no.has(x.id) && !(Object.hasOwn(mineItems, x.id) && mineItems[x.id].s))
    .map(x => ({ id: x.id, t: x.t, s: sc[x.id] }));
}
// Перелік «назва — оцінка» для підтвердження; довгий обрізаємо до «+N».
export const scoreLines = (rows, max = 12) =>
  [...rows.slice(0, max).map(r => `${r.t} — ${r.s}`), ...(rows.length > max ? [`+${rows.length - max}`] : [])].join('\n');

// Пам'ять оцінювача на цьому пристрої, за автором списку: skip — з яких тайтлів я
// сам зняв оцінку, open — яким я востаннє бачив перемикач «оцінки бачать усі».
// Лежить у localStorage, тож чистимо: справжні uid та id, не більше 50 авторів
// (найсвіжіші за at) і 500 тайтлів на автора; мапа без прототипа.
export function cleanReplyMem(raw) {
  const rows = Object.entries(raw && typeof raw === 'object' ? raw : {})
    .filter(([k, v]) => isUid(k) && !(k in Object.prototype) && v && typeof v === 'object')
    .map(([k, v]) => [k, { skip: ids(v.skip), at: Number.isFinite(v.at) ? v.at : 0, ...(typeof v.open === 'boolean' ? { open: v.open } : {}) }]);
  return Object.assign(Object.create(null), Object.fromEntries(rows.sort((a, b) => b[1].at - a[1].at).slice(0, 50)));
}
// Чи казати помітно, що список тепер відкритий: у мене вже є оцінки на ньому, а
// відкритим я його ще не бачив (seen — останнє побачене значення перемикача).
export const openNotice = (open, nRated, seen) => open === true && nRated > 0 && seen !== true;

// Чи це власник дивиться власне посилання: з входом — за uid; без входу чи на
// знімку — коли відкрито кнопкою «Як бачить гість» (me) і всі тайтли є на полиці.
export const ownView = ({ uid, meUid, me, items, shelfIds }) => {
  if (uid && meUid) return uid === meUid;
  const have = new Set(shelfIds);
  return !!me && items.length > 0 && items.every(x => have.has(x.id));
};

// Записи сховища prefs: 'social' — чи відкриті оцінки друзям, 'seen' — коли
// власник востаннє дивився відповіді. Окремо, бо запис цілком замінюється
// свіжішим: позначка «бачив» зі старого пристрою тягла б за собою і старий
// перемикач приватності. Мітки видалення йдуть повз очищення.
export function cleanPrefs(r, now = Date.now()) {
  const updated = Number.isFinite(r?.updated) ? r.updated : 0;
  if (r?.id === 'seen') return { id: 'seen', seenAt: stamp(r.seenAt, now), updated };
  // 'lists' — чи особисті автоматичні списки «Раджу» й «Не раджу».
  if (r?.id === 'lists') return { id: 'lists', recPriv: r.recPriv === true, antiPriv: r.antiPriv === true, updated };
  // 'profile' — ім'я людини: частина акаунта, а не пристрою.
  if (r?.id === 'profile') return { id: 'profile', name: str(r.name, 200).trim().slice(0, 80), updated };
  if (r?.id !== 'social') return null;
  // Раніше seenAt жив тут же: уже збережене значення лишаємо, щоб seenAtOf міг
  // його прочитати; нового сюди ніхто не пише.
  const old = stamp(r.seenAt, now);
  return { id: 'social', open: !!r.open, ...(old ? { seenAt: old } : {}), updated };
}
// Типове ім'я — частина пошти до «@»: без імені не лишається ніхто, хто ввійшов.
export const defaultName = email => str(email, 400).split('@')[0].trim().slice(0, 80);
// Що робити з ім'ям після входу, коли налаштування вже приїхали з хмари:
// 'adopt' — взяти ім'я з акаунта на цей пристрій; 'push' — ім'я з пристрою записати
// в акаунт; 'ask' — щойно ввійшли, імені немає ніде: питаємо, підставивши типове;
// 'fill' — давній користувач без імені: тихо ставимо типове й кажемо про це.
export function nameStep({ signedIn, prefsSynced, profileName, localName, email, fresh }) {
  if (!signedIn || !prefsSynced) return { do: 'none', name: '' };
  if (profileName) return { do: profileName === localName ? 'none' : 'adopt', name: profileName };
  if (localName) return { do: 'push', name: localName };
  return { do: fresh ? 'ask' : 'fill', name: defaultName(email) || 'user' };
}
// Позначка «бачив»: власний запис, а поки його немає — стара з 'social'.
export const seenAtOf = (seen, social) => (seen ? seen.seenAt : social?.seenAt) || 0;

// Чи можна писати в синхронізоване сховище: без входу воно лише локальне, а з
// входом — тільки коли хмара вже віддала свій стан. Інакше запис із порожнього
// чи застарілого пристрою виграв би за часом і затер справжній.
export const canWrite = (signedIn, synced) => !signedIn || !!synced;

// Чи джерело особистого вже віддало стан сховища в цьому сеансі (cloud.synced).
// drive — Диск, legacy (і поки режим не вибрано) — перший серверний знімок Firestore.
// local — пристрій сам є джерелом, крім випадку moved: дані вже на Диску людини (переніс
// інший пристрій), а цей Диска не бачить — тоді його сховища застарілі чи порожні, і
// записи з них за часом затерли б справжні. Як і drive без стану, — «ще ні».
// Застарілий пристрій: людина ввійшла, режим local, а її дані вже на Диску (переніс інший
// пристрій) — тут друзі й добірки застарілі чи порожні, тож місцеві записи в них
// заборонені зовсім (і офлайн теж). Так само — поки режим ще не вибрано (mode ''), але лише
// тому, кому нову схему ввімкнено (enabled): цей пристрій може виявитись застарілим.
// В усіх інших випадках — false: там нічого не змінюється.
export const staleDevice = ({ signedIn, mode, moved, enabled }) =>
  !!signedIn && ((mode === 'local' && !!moved) || (mode === '' && !!enabled));

export function sourceSynced({ signedIn, mode, moved, driveHas, legacyHas }) {
  if (!signedIn) return false;
  if (mode === 'drive') return !!driveHas;
  if (mode === 'local') return !moved;
  return !!legacyHas;
}

// ── особисте на Диску: що бачить людина ───────────────────────────
// Дія, що лагодить Диск у режимі drive: пауза — тихе оновлення токена, «потрібен
// вхід» — звичайний вхід із дозволом. Та сама кнопка — у меню й у повідомленні.
const DRIVE_FIX = { paused: ['drive-refresh', 'drive.row.refresh'], signin: ['drive-signin', 'drive.row.signin'] };
export const driveFix = (mode, drive) =>
  (mode === 'drive' && Object.hasOwn(DRIVE_FIX, drive) ? { act: DRIVE_FIX[drive][0], label: DRIVE_FIX[drive][1] } : null);

// Рядок у меню під блоком акаунта (не більше одного) або null. enabled — нову схему
// ввімкнено тому, хто ввійшов. text — ключ тексту ('' — лише кнопка: стан і так
// написано в блоці акаунта), label — підпис кнопки, act — дія, until — показати дату.
export function driveRow({ signedIn, mode, drive, moved, enabled }) {
  if (!signedIn) return null;
  if (mode === 'legacy') return enabled ? { text: 'drive.row.move', label: 'drive.notice.move', act: 'drive-move', until: true } : null;
  if (mode === 'local') {
    return moved ? { text: 'drive.row.moved', label: 'drive.row.connect', act: 'drive-connect', until: false }
      : { text: 'drive.row.none', label: 'drive.row.allow', act: 'drive-connect', until: false };
  }
  const fix = driveFix(mode, drive);
  return fix ? { text: '', ...fix, until: false } : null;
}

// Ключ стану в шапці й меню (без «state.»): у drive — стан Диска, бо шапка
// показує однакову «паузу» і для паузи, і для «потрібен вхід».
export function stateKey({ available, state, mode, drive }) {
  if (!available) return 'local';
  if (mode === 'drive') {
    if (drive === 'paused' || drive === 'signin') return drive;
    if (state === 'synced') return 'drive';
  }
  return state;
}

// Повідомлення, коли запис заборонено (canWrite === false): у drive на паузі чи без
// входу — пояснення з кнопкою, яка це лагодить; у local, коли дані вже на Диску (moved), —
// «підключи Диск»; інакше — як завжди, «ще синхронізується».
export const lockNote = ({ mode, drive, moved }) => {
  if (mode === 'local' && moved) return { text: 'drive.locked.connect', act: 'drive-connect', label: 'drive.row.connect' };
  const fix = driveFix(mode, drive);
  return fix ? { text: 'drive.locked', ...fix } : { text: 'toast.syncing', act: '', label: '' };
};

// Чи показати нинішньому користувачу (legacy) вікно «перенеси на Диск» саме зараз:
// раз на uid, лише коли список уже синхронізовано (state 'synced'), не після
// невдалого перенесення, не на сторінці чужого списку й не поверх іншого вікна чи картки.
export const moveAsk = ({ mode, enabled, moveFailed, asked, uid, state, route, busy }) =>
  mode === 'legacy' && !!enabled && !moveFailed && !!uid && asked !== uid && state === 'synced' && route !== 'recs' && !busy;

// Вхід після вікна-пояснення. offer — вікно показували; answer — що відповіли: true —
// «Продовжити з Google», false — «Не зараз», null — закрили (Esc, тло). null у відповідь —
// не входити зовсім; інакше — аргумент для cloud.signIn. Без вікна Диск не просимо явно:
// так і після аварійного повернення вхід не покаже екран дозволу, про який не пояснили.
export const signinWith = (offer, answer) => (!offer ? { drive: false } : answer === null ? null : { drive: answer === true });

// Що робить клавіша в діалозі. focus — що в фокусі: 'ok' / 'cancel' (головна кнопка й
// «Скасувати»), 'button' (інша кнопка), 'field' (поле вводу), 'textarea', 'other' (решта,
// зокрема саме вікно чи сторінка за ним). enterOk — чи Enter поза кнопкою й полем означає
// головну кнопку (так у звичайних діалогах; вікно, головна кнопка якого веде геть зі
// сторінки, його вимикає). Відповідь: 'ok' | 'cancel' | 'dismiss' (Esc) | 'click' |
// '' (нічого не робити, хай клавіша йде своїм шляхом).
export function dialogKey(key, focus, enterOk = true) {
  if (key === 'Escape') return 'dismiss';
  if (key !== 'Enter' || focus === 'textarea') return '';
  if (focus === 'ok' || focus === 'cancel') return focus;
  if (focus === 'button') return 'click';
  if (focus === 'field') return 'ok';
  return enterOk ? 'ok' : '';
}

// Дата вимкнення старого режиму мовою інтерфейсу ('' — дати немає чи вона не
// розбирається). Дата з config.js — день за UTC, тож і показуємо її за UTC.
export function untilDate(until, lang) {
  const ms = until ? Date.parse(until) : NaN;
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleDateString(lang === 'uk' ? 'uk-UA' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

// Чи публікувати список відкритим для оцінок одне одного: лише коли налаштування
// вже приїхали з хмари й перемикач справді ввімкнено.
export const publishOpen = (prefsSynced, socialRec) => !!prefsSynced && socialRec?.open === true;

// ── друзі ─────────────────────────────────────────────────────────
// Запис сховища friends: живий друг (kind 'live', id === uid) або знімок
// чужого списку з посилання (kind 'snap', items — очищений масив). lists —
// назви добірок друга, посилання на які власник відкрив і запам'ятав: лише їх
// (і загальні рекомендації, коли їх запам'ятали — kept) показуємо як «радив».
// kept — власник натиснув «Запам'ятати» на загальному посиланні цієї людини; у
// старих записах поля немає, і тоді запам'ятаним вважаємо того, за ким стежили.
// Мітки видалення ідуть повз очищення (synced.js).
export function cleanFriend(r) {
  // uid Firebase і id знімка вкладаються в цей шаблон; службові слова не
  // ловимо поіменно, а читаємо мапи лише через own-перевірку (own нижче).
  const id = typeof r?.id === 'string' ? r.id : '';
  if (!/^[\w-]{1,128}$/.test(id) || id === '__proto__') return null;
  const snap = r.kind === 'snap';
  const num = v => (Number.isFinite(v) ? v : 0);
  const out = {
    id, uid: snap ? '' : id, name: str(r.name, 80).trim(), kind: snap ? 'snap' : 'live',
    follow: !!r.follow, kept: snap || (typeof r.kept === 'boolean' ? r.kept : !!r.follow), added: num(r.added), updated: num(r.updated),
    lists: [...new Set((Array.isArray(r.lists) ? r.lists : []).map(v => str(v, 40)).filter(Boolean))].slice(0, LISTS_MAX),
  };
  // friend — людину додано в друзі кнопкою. У записах, старших за це поле, другом
  // вважаємо того, в кого щось запам'ятали; хто лише оцінив мій список — не друг.
  out.friend = typeof r.friend === 'boolean' ? r.friend || snap : out.kept || out.lists.length > 0;
  // hide — прибрано з підказок «Тебе додали» й «Оцінили твої списки»
  if (r.hide === true && !out.friend) out.hide = true;
  if (snap) out.items = cleanRecs({ items: r.items }).items;
  return out;
}

// Сховану людину можна повернути, тож на її мітці видалення лишається запам'ятане
// (kept, lists) — очищене тут само, бо мітка йде повз cleanFriend. Знімок не
// повертається, і людині, в якої нічого не запам'ятали, лишати нічого.
export const friendTomb = r => {
  const c = r?.kind === 'snap' ? null : cleanFriend({ id: r?.id, kept: r?.kept === true, lists: r?.lists });
  return c && (c.kept || c.lists.length) ? { kept: c.kept, lists: c.lists } : {};
};
// Чи є що відновлювати в схованої людини (мітка видалення береже kept і lists).
export const hasKept = f => !!f && (!!f.kept || f.lists?.length > 0);
// Чиї публічні списки читаємо: живого друга, доданого кнопкою. Людина, яка лише
// оцінила мій список, другом не стає, і її списків ми не читаємо.
export const wantsRecs = f => !!f && !f.deleted && f.kind === 'live' && !!f.friend;

// Адреса живого списку: загальні рекомендації або добірка. Добірка несе і сталий
// ключ (переживає перейменування), і назву: ключа може не бути в публічному
// документі (його переписав старий клієнт без cols, добірок понад 60) — тоді рятує назва.
export const listHash = (uid, name = '', key = '') =>
  `#u=${uid}${name ? (key ? '&c=' + key : '') + '&l=' + encodeURIComponent(name) : ''}`;
// Живе посилання на автоматичний список «не раджу» (ANTI_KEY у logic.js).
export const antiHash = uid => `#u=${uid}&c=${ANTI_KEY}`;
// Посилання на запам'ятане в друга: ключ — із його публічного документа (cols: ключ → назва).
export const friendLink = (uid, name = '', cols = {}) =>
  listHash(uid, name, Object.keys(cols || {}).find(k => cols[k] === name));
// Живе оновлення відкритого списку повернуло відмову (добірку видалили, автор зняв
// публікацію): 'show' — показати сторінку «не відкрився»; 'wait' — саме набирають
// коментар: лише рядок-повідомлення, сторінку змінимо, коли вийдуть із поля.
// Збій мережі відмовою не вважаємо — список лишається на екрані.
export const goneStep = (fail, typing) => (!fail || !['nolist', 'bad'].includes(fail.kind) ? '' : typing ? 'wait' : 'show');
// Початок коментаря для клітинки таблиці; повний текст — у підказці й по кліку.
export const cutNote = (n, max = 40) => (n.length > max ? n.slice(0, max).trimEnd() + '…' : n);
// Скільки людей і оцінок стане видно, якщо відкрити оцінки друзів усім.
export const replyStats = replies => {
  const rows = Object.keys(replies).map(k => Object.keys(own(replies, k)?.items || {}).length).filter(n => n > 0);
  return { people: rows.length, scores: rows.reduce((a, n) => a + n, 0) };
};

// Стабільний id знімка: FNV-1a від підпису й відсортованих id тайтлів, тож
// той самий список із того самого посилання не дублюється.
export function snapId(name, items) {
  let h = 0x811c9dc5;
  for (const ch of name + '|' + items.map(x => x.id).sort().join(',')) {
    h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  }
  return 's' + h.toString(16).padStart(8, '0');
}

// Живі друзі за порядком додавання; `friends` — raw() сховища, тож мітки
// видалення відсіюємо тут.
// Рівні `added` розв'язує id, щоб зріз до 100 був однаковий на всіх пристроях.
const liveFriends = friends => friends.filter(f => !f.deleted).sort((a, b) => a.added - b.added || a.id.localeCompare(b.id));
// replies і recs — звичайні об'єкти з id друга як ключем: «constructor» чи
// «toString» не повинні читатися з прототипа.
const own = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);

// Таблиця «тайтл × друзі». У клітинці два окремі факти: оцінка мого списку
// (s, n — з відповіді друга) і його власна рекомендація (rec; rs, rn — оцінка й
// коментар автора). У середню йде оцінка мого списку, а коли її немає — оцінка
// з рекомендації. Рекомендації читаємо лише в тих, за ким стежимо (або зі знімка).
// only — рядок існує лише завдяки рекомендаціям і тайтла в мене немає: такі
// йдуть після моїх, окремою групою «Радять друзі».
// «Я» (mine) — оцінка з полиці, а коли її немає — та, що я поставив на списку друга
// (given — мапа з givenScores; тоді row.given, щоб ці два види оцінок розрізнялись).
export function friendTable({ entries, friends, replies, recs, given = {} }) {
  const all = liveFriends(friends), shown = all.slice(0, FRIENDS_MAX);
  const mine = new Map(entries.map(e => [e.id, e]));
  // Стовпці — за іменем (без огляду на регістр), далі за id, без підпису — в кінці:
  // сховану й повернену людину (новий added) не переносить в інше місце.
  const low = c => c.name.toLowerCase();
  const cols = shown.map(f => ({ id: f.id, name: own(replies, f.uid)?.name || f.name }))
    .sort((a, b) => !a.name - !b.name || low(a).localeCompare(low(b)) || a.id.localeCompare(b.id));
  const rows = new Map();
  for (const f of shown) {
    const reply = f.kind === 'live' ? own(replies, f.uid)?.items || {} : {};
    // З публічних списків друга в таблицю йде те, що він радить, і те, що є і в мене;
    // решта (добірка на півтори сотні тайтлів) лежить на його сторінці. «Не раджу» тут немає.
    const pub = f.kind === 'snap' ? f.items || [] : wantsRecs(f) ? own(recs, f.id) || [] : [];
    const rec = new Map(pub.filter(x => x.a !== 1 && (x.p !== 0 || mine.has(x.id))).map(x => [x.id, x]));
    for (const id of new Set([...Object.keys(reply), ...rec.keys()])) {
      const a = reply[id], b = rec.get(id), e = mine.get(id), src = a || b, g = own(given, id) || 0;
      const row = rows.get(id) || { id, t: e?.title || src.t || id, k: e?.kind || src.k, y: e?.year || src.y || '', mine: e?.score || g, given: !e?.score && g > 0, have: !!e, only: !e, cells: new Map(), avg: 0, n: 0 };
      if (a) row.only = false;
      row.cells.set(f.id, { s: a?.s || 0, n: a?.n || '', rec: !!b && b.p !== 0, has: !!b, rs: b?.s || 0, rn: b?.n || '' });
      rows.set(id, row);
    }
  }
  for (const r of rows.values()) {
    const sc = [...r.cells.values()].map(c => c.s || c.rs).filter(s => s > 0);
    r.cells = Object.fromEntries(r.cells);   // для виклику — звичайний об'єкт; ключ «__proto__» відсіяв cleanFriend
    r.n = sc.length;
    r.avg = sc.length ? Math.round(sc.reduce((a, s) => a + s, 0) / sc.length * 10) / 10 : 0;
  }
  return { cols, hidden: all.length - shown.length, rows: [...rows.values()].sort((a, b) => a.only - b.only || b.avg - a.avg || a.t.localeCompare(b.t)) };
}

// ── друзі як люди ─────────────────────────────────────────────────
// Запис «мене додали в друзі» з public/{я}/followers/{хто}: ім'я й час.
export function cleanFollower(r, now = Date.now()) {
  return r && typeof r === 'object' ? { name: str(r.name, 80).trim(), at: stamp(r.at, now) } : null;
}
// Публічні списки людини за її документом: «Радить», «Не радить» і добірки
// (ключ — для посилання; добірка без ключа в cols знаходиться за назвою). Порожніх немає.
export function friendLists(doc) {
  const items = doc?.items || [], cols = doc?.cols || {};
  const keyOf = name => Object.keys(cols).find(k => cols[k] === name) || '';
  const names = [...new Set([...Object.values(cols), ...items.flatMap(x => x.l || [])])];
  return [
    { kind: 'rec', name: '', key: '', n: items.filter(x => x.p !== 0 && x.a !== 1).length },
    { kind: 'anti', name: '', key: ANTI_KEY, n: items.filter(x => x.a === 1).length },
    ...names.map(name => ({ kind: 'col', name, key: keyOf(name), n: items.filter(x => (x.l || []).includes(name)).length })),
  ].filter(l => l.n > 0);
}
// Що людина думає про тайтл за її публічним записом: 'rec' | 'anti' | ''.
export const markOfItem = x => (x?.a === 1 ? 'anti' : x && x.p !== 0 ? 'rec' : '');
// Спільне: тайтли з моєї полиці, які є і в публічних списках друга, з обома оцінками.
export function sharedTitles(entries, items) {
  const pub = new Map((items || []).map(x => [x.id, x]));
  return entries.filter(e => pub.has(e.id)).map(e => {
    const x = pub.get(e.id);
    return { id: e.id, t: e.title, k: e.kind, y: e.year || '', mine: e.score || 0, s: x.s || 0, st: x.st || '', mark: markOfItem(x), n: x.n || '' };
  }).sort((a, b) => b.s - a.s || a.t.localeCompare(b.t));
}
// Екран «Люди»: друзі (додані кнопкою), ті, хто додав мене, і ті, хто оцінив мої
// списки. Сховані й видалені в підказки не потрапляють; хто і додав, і оцінив —
// лише серед тих, хто додав. friends — raw() сховища (з мітками видалення).
export function peopleView({ friends, replies, followers, recs, cols, names, entries, seenAt = 0 }) {
  const known = new Map(friends.map(f => [f.id, f])), byName = (a, b) => !a.name - !b.name || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id);
  const off = id => { const f = known.get(id); return !!f && (f.deleted || f.friend || f.hide); };
  const list = liveFriends(friends).filter(f => f.friend).slice(0, FRIENDS_MAX).map(f => {
    const items = f.kind === 'snap' ? f.items || [] : own(recs, f.id) || [], rep = f.kind === 'live' ? own(replies, f.uid) : null;
    return {
      id: f.id, snap: f.kind === 'snap', name: own(names, f.id) || rep?.name || f.name,
      lists: f.kind === 'snap' ? +(items.length > 0) : friendLists({ items, cols: own(cols, f.id) }).length,
      shared: sharedTitles(entries, items).length, fresh: (rep?.updated || 0) > seenAt,
    };
  }).sort(byName);
  const added = Object.keys(followers).filter(id => !off(id)).map(id => ({ id, name: own(followers, id)?.name || own(replies, id)?.name || '' })).sort(byName);
  const raters = Object.keys(replies).filter(id => !off(id) && !Object.hasOwn(followers, id))
    .map(id => ({ id, name: own(replies, id)?.name || '', n: Object.keys(own(replies, id)?.items || {}).length })).filter(r => r.n > 0).sort(byName);
  const hidden = friends.filter(f => (f.deleted && !/^s[0-9a-f]{8}$/.test(f.id)) || f.hide)
    .map(f => ({ id: f.id, name: own(names, f.id) || own(replies, f.id)?.name || own(followers, f.id)?.name || f.name || '' })).sort(byName);
  return { friends: list, followers: added, raters, hidden };
}

// Що друзі думають про тайтл: із публічного запису друга — його оцінка, статус,
// позначка й коментар (s, st, mark, n); з його відповіді на мій список — rs, rn.
// Лише друзі, додані кнопкою, і лише ті, в кого про цей тайтл щось є; за іменем.
const factsOf = (f, id, replies, recs, names) => {
  const x = (f.kind === 'snap' ? f.items || [] : own(recs, f.id) || []).find(i => i.id === id);
  const rep = f.kind === 'live' ? own(replies, f.uid) : null, a = rep ? own(rep.items || {}, id) : null;
  if (!x && !a) return null;
  return { fid: f.id, name: own(names || {}, f.id) || rep?.name || f.name, s: x?.s || 0, st: x?.st || '', mark: markOfItem(x), n: x?.n || '', rs: a?.s || 0, rn: a?.n || '' };
};
const realFriends = friends => liveFriends(friends).filter(f => f.friend).slice(0, FRIENDS_MAX);
export function friendFacts({ id, friends, replies, recs, names }) {
  return realFriends(friends).map(f => factsOf(f, id, replies, recs, names)).filter(Boolean)
    .sort((a, b) => !a.name - !b.name || a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.fid.localeCompare(b.fid));
}
// Для плиток бібліотеки: тайтл → у скількох друзів про нього щось є.
export function friendCounts({ friends, replies, recs }) {
  const n = new Map();
  for (const f of realFriends(friends)) {
    const rep = f.kind === 'live' ? own(replies, f.uid) : null;
    const ids = new Set([...(f.kind === 'snap' ? f.items || [] : own(recs, f.id) || []).map(x => x.id), ...Object.keys(rep?.items || {})]);
    for (const id of ids) n.set(id, (n.get(id) || 0) + 1);
  }
  return n;
}

// Автори відповідей, яких у сховищі ще не було: мітка видалення теж «є»,
// інакше видалений друг повертався б, щойно відповість знову.
export function newReplyAuthors(friends, replies) {
  const known = new Set(friends.map(f => f.id));
  return Object.keys(replies).filter(uid => !known.has(uid));
}

// Друзі, чиї рекомендації треба дочитати: стежимо, а копії в кеші ще немає
// (друга запам'ятали на іншому пристрої). `friends` — raw() сховища.
export const recsMissing = (friends, recs) => friends.filter(f => wantsRecs(f) && !Object.hasOwn(recs, f.id));

// Скільки видимих друзів відповіли після останнього перегляду таблиці.
export const unseenCount = (table, replies, seenAt) =>
  table.cols.filter(c => (own(replies, c.id)?.updated || 0) > seenAt).length;

// Позначка «бачив»: не раніше за найновішу відповідь видимих друзів, бо годинник
// друга може поспішати, і тоді «нове» не згасло б. Лише власні поля replies.
export const seenStamp = (table, replies, now) =>
  table.cols.reduce((m, c) => Math.max(m, own(replies, c.id)?.updated || 0), now);

// uid потрапляє в шлях Firestore: пропускаємо лише звичайні ідентифікатори.
export const isUid = v => typeof v === 'string' && /^[\w-]{1,128}$/.test(v);

// Що змінилося у відповіді відносно останнього підтвердженого хмарою стану:
// у хмару йдуть лише ці тайтли, тож інша вкладка чи пристрій із тією самою
// відповіддю не втрачає оцінок, поставлених там. Елементи чистяться як у cleanReply.
export function replyPatch(prevItems, nextItems) {
  const a = cleanReply({ items: prevItems }).items, b = cleanReply({ items: nextItems }).items;
  const set = {};
  for (const [id, x] of Object.entries(b)) if (!Object.hasOwn(a, id) || JSON.stringify(a[id]) !== JSON.stringify(x)) set[id] = x;
  return { set, del: Object.keys(a).filter(id => !Object.hasOwn(b, id)) };
}

// Об'єкт для запису з об'єднанням (merge): підпис задає викликач (завжди той, що
// людина вписала сама), а не те, що прийшло у patch; DEL — мітка видалення поля
// (у хмарі це deleteField()), її теж дає викликач, щоб логіка лишалась чистою.
// Порожня різниця → null, писати нічого: порожня мапа items при об'єднанні
// означала б «заміни всі оцінки порожнім» і стерла б відповідь цілком.
export function replyWrite(patch, name, now, DEL) {
  const { items } = cleanReply({ items: patch?.set });
  for (const id of Array.isArray(patch?.del) ? patch.del : []) if (isId(id) && !Object.hasOwn(items, id)) items[id] = DEL;
  if (!Object.keys(items).length) return null;
  return { name: str(name, 80), items, updated: now };
}

// ── вихідні оцінки (скринька на пристрої) ─────────────────────────
// Щоб оцінка не залежала від того, чи встигла мережа до виходу зі сторінки: кожна
// зміна спершу лягає в localStorage, а вже тоді йде в хмару. На автора списку —
// pending: ще не підтверджені зміни (id → { x, at }; x — елемент відповіді або null,
// коли оцінку знято; h — чекає згоди «оцінки бачать усі» й без людини не надсилається)
// і sent — останній підтверджений хмарою стан моєї відповіді (id → елемент).
// Лежить у localStorage, тож чистимо як пам'ять оцінювача: справжні uid та id, не
// більше 50 авторів і 500 тайтлів (найсвіжіші), мапа без прототипа.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const boxItems = (v, now) => cleanReply({ items: v }, now).items;
export const emptyBox = () => ({ pending: {}, sent: {}, at: 0 });
function cleanBox(v, now) {
  const rows = Object.entries(v.pending && typeof v.pending === 'object' ? v.pending : {})
    .filter(([id, p]) => isId(id) && p && typeof p === 'object')
    .map(([id, p]) => [id, { x: p.x === null ? null : boxItems({ [id]: p.x }, now)[id], at: stamp(p.at, now), ...(p.h === true ? { h: true } : {}) }])
    .filter(([, p]) => p.x !== undefined);
  return {
    pending: Object.fromEntries(rows.sort((a, b) => b[1].at - a[1].at).slice(0, 500)),
    sent: boxItems(v.sent, now), at: Number.isFinite(v.at) ? v.at : 0,
  };
}
export function cleanOutbox(raw, now = Date.now()) {
  const rows = Object.entries(raw && typeof raw === 'object' ? raw : {})
    .filter(([k, v]) => isUid(k) && !(k in Object.prototype) && v && typeof v === 'object')
    .map(([k, v]) => [k, cleanBox(v, now)]);
  return Object.assign(Object.create(null), Object.fromEntries(rows.sort((a, b) => b[1].at - a[1].at).slice(0, 50)));
}
// Нова дія людини: x — елемент відповіді або null (оцінку й коментар знято).
export const outboxPut = (box, id, x, at, hold = false) =>
  ({ ...box, pending: { ...box.pending, [id]: { x, at, ...(hold ? { h: true } : {}) } } });
// Людина відмовилась надсилати (не погодилась, що оцінки бачать усі) — з черги геть.
export const outboxDrop = (box, ids) =>
  ({ ...box, pending: Object.fromEntries(Object.entries(box.pending).filter(([id]) => !ids.includes(id))) });
// Згоду дано: ці зміни більше не чекають людини.
export const outboxRelease = (box, ids) =>
  ({ ...box, pending: Object.fromEntries(Object.entries(box.pending).map(([id, p]) => [id, ids.includes(id) ? { x: p.x, at: p.at } : p])) });
// Моя відповідь на екрані: завантажене з хмари, а поверх — ще не підтверджене. Черга
// перемагає завжди, навіть коли в хмарі новіше значення з іншого пристрою: вона —
// остання дія людини саме тут, і мовчки підмінити її чужим значенням було б гірше.
export function outboxMerge(loaded, pending) {
  const out = { ...loaded };
  for (const [id, p] of Object.entries(pending)) if (p.x) out[id] = p.x; else delete out[id];
  return out;
}
// Що надсилати з черги без відкритої сторінки списку (після запуску застосунку).
export function outboxPatch(pending) {
  const rows = Object.entries(pending).filter(([, p]) => !p.h);
  return { set: Object.fromEntries(rows.filter(([, p]) => p.x).map(([id, p]) => [id, p.x])), del: rows.filter(([, p]) => !p.x).map(([id]) => id) };
}
// Хмара підтвердила запис patch: він стає підтвердженим станом, а з черги зникає
// лише те, що за цей час не змінилось знову.
export function outboxDone(box, patch) {
  const pending = { ...box.pending }, sent = { ...box.sent };
  for (const [id, x] of Object.entries(patch.set)) { sent[id] = x; if (Object.hasOwn(pending, id) && same(pending[id].x, x)) delete pending[id]; }
  for (const id of patch.del) { delete sent[id]; if (Object.hasOwn(pending, id) && !pending[id].x) delete pending[id]; }
  return { ...box, pending, sent };
}
// Власну відповідь завантажено: це і є підтверджений стан. З черги знімаємо те, що
// вже збігається з хмарою (запис дійшов, а підтвердження сторінка не дочекалась).
export function outboxSettle(box, loaded) {
  const hit = ([id, p]) => (p.x ? Object.hasOwn(loaded, id) && same(loaded[id], p.x) : !Object.hasOwn(loaded, id));
  return { ...box, pending: Object.fromEntries(Object.entries(box.pending).filter(r => !hit(r))), sent: { ...loaded } };
}

// Мої оцінки, поставлені на списках друзів (скриньки всіх авторів): ще не
// підтверджене поверх підтвердженого; коли тайтл оцінено в кількох — найсвіжіша.
export function givenScores(boxes) {
  const best = new Map();
  for (const box of Object.values(boxes)) {
    for (const [id, x] of Object.entries(outboxMerge(box.sent, box.pending))) if (x.s > 0 && !(best.get(id)?.at >= x.at)) best.set(id, x);
  }
  return Object.fromEntries([...best].map(([id, x]) => [id, x.s]));
}
