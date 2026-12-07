# Особисті дані на Диску людини (гібрид) — план реалізації

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Особисте (`entries`, `friends`, `listdefs`, `prefs`) синхронізується через приховану теку застосунку на Диску самої людини; Firestore лишається для публічного й для перехідного режиму.

**Architecture:** Сховища пристрою не міняються: вони, як і сьогодні, кличуть `onLocal` і приймають `applyRemote`. Новий модуль `js/drive.js` стає другим джерелом/приймачем поруч із Firestore; `js/cloud.js` вибирає один із трьох режимів (`legacy` / `drive` / `local`) і веде перенесення. Уся логіка рішень — у чистому `js/drivesync.js` під тестами.

**Tech Stack:** Статичний сайт, ES-модулі без збирання й без npm-залежностей; Firebase 10.14.1 з gstatic; Google OAuth (перехід сторінки, `response_type=id_token token`); Drive API v3 через `fetch`; тести `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-07-drive-hybrid-design.md` (результати проби — `docs/superpowers/specs/2026-12-05-drive-probe.md`). Виконавець читає обидва.

## Global Constraints

- Коміт, пуш і деплой — лише після прямого «так» власника. Кожен крок «Коміт» у плані означає: підготувати й спитати. Субагенти не комітять і не пушать.
- Правила Firestore, налаштування Firebase і Google Cloud виконавець не змінює — каже власнику, що змінити.
- Повідомлення комітів, коментарі в коді, тексти для людей — українською. Кожен новий текст інтерфейсу — парою `[англійською, українською]` у `js/i18n.js`.
- Жодних npm-залежностей і збирання. CSP у `index.html` не послаблювати; скрипт Google не підключати.
- Після зміни файлів сайта — підняти версію кешу в `sw.js` (зараз `mws-shell-v41`) і додати нові модулі в `SHELL`.
- Жодних даних справжніх користувачів у тестах, прикладах і перевірках. Перевірка хмарних сценаріїв — лише на конфігурації `watchshelf-emu` (порт 8769).
- Публічні дані (`public/{uid}`) не розширюються: туди йде рівно те, що сьогодні.
- Особисте у Firestore з режиму `drive` не пишеться ніколи, крім позначки `users/{uid}/prefs/storage`.
- Дані у Firestore план не змінює й не видаляє.
- Перед показом UI — проклікати самому в браузері на ширині телефона й компʼютера, перевірити консоль. Перед звітом — `npm test`.
- Область Google: `https://www.googleapis.com/auth/drive.appdata`. Файли: `entries.json`, `friends.json`, `listdefs.json`, `prefs.json`; вміст `{ "v": 1, "recs": [...] }`.
- Числа з дизайну: запас токена 10 хв; звірка через 3 с після зміни; опитування версій щохвилини; автоматичний тихий перехід — не більше одного на запуск і не частіше ніж раз на 5 хв; перевірка перенесення — до 3 спроб; поріг розміру `entries.json` — 500 КБ.

## Review Focus

1. **Зіпсований або новіший файл на Диску** (не JSON, `v` > 1): пристрій не перезаписує його й не чистить сховище; стан — помилка синхронізації. Тест — завдання 2 (`parseFile`) і 4.
2. **Новий пристрій із порожнім сховищем**: перша звірка нічого не затирає на Диску й не пише порожній файл поверх наявного. Тест — завдання 2 (`needsUpload` з порожнім місцевим).
3. **Галочку Диска не поставили**: `access_token` приходить, але без області — токен не зберігається, режим не `drive`. Тест — завдання 2 (`hasDriveScope`), перевірка в браузері — завдання 5.
4. **Тихий перехід не вдається щоразу** (вихід із Google, iPhone): жодної петлі переходів; одна спроба, далі стан «потрібен вхід». Тест — завдання 2 (`maySilent`), перевірка — завдання 7.
5. **Токен іншого акаунта Google** (у браузері кілька акаунтів): токен відкидається, чужа тека не читається й не пишеться. Тест — завдання 2 (`sameAccount`), перевірка — завдання 7.

---

## Карта файлів

| Файл | Відповідальність |
|---|---|
| `js/config.js` (зміна) | перемикачі `PERSONAL` |
| `js/drivesync.js` (новий) | чиста логіка: режим, розбір повернення, токен, план звірки, дублікати, перевірка |
| `js/drive.js` (новий) | мережа: запити до Диска, цикл і розклад звірки, стан |
| `js/cloud.js` (зміна) | вхід із двома відповідями, режими, перенесення, хвіст, тихе оновлення |
| `js/ui.js`, `js/app.js`, `styles.css`, `js/i18n.js` (зміна) | вікно-пояснення, рядки й стани в меню, тексти |
| `tools/dev-server.mjs` (зміна) | підробний Диск у памʼяті для `?emu=` |
| `tests/drivesync.test.mjs` (новий) | тести чистої логіки |
| `sw.js`, `README.md`, `CLAUDE.md` (зміна) | кеш, документи |

Сховища `js/store.js`, `js/synced.js` і екрани списку не змінюються.

---

### Task 1: Замір і перемикачі

**Files:**
- Modify: `js/config.js`

**Interfaces:**
- Produces: `export const PERSONAL = { driveFor: [], legacyUntil: '', tail: true, rollback: false }`.
  - `driveFor`: масив uid, кому ввімкнено нову схему, або рядок `'all'`. Порожній масив — нова схема вимкнена всім (сайт поводиться як сьогодні).
  - `legacyUntil`: дата ISO (`'2027-03-01'`) або `''` — дати ще немає, `legacy` працює.
  - `tail`: читати старі колекції Firestore під час запуску в режимі `drive`.
  - `rollback`: `true` — усі в `legacy`, позначка ігнорується.

- [ ] **Step 1: Замір.** Попросити власника відкрити сайт під своїм акаунтом і виконати в консолі `new Blob([localStorage['mws.entries.v1']]).size` та `Object.keys(JSON.parse(localStorage['mws.entries.v1'])).length`. Записати обидва числа в кінець цього файла, у розділ «Журнал». Якщо розмір > 500 000 — виконується й завдання 4б; інакше воно пропускається.
- [ ] **Step 2:** Додати `PERSONAL` у `js/config.js` зі значеннями вище й коментарем українською, що означає кожне поле і на якому етапі викочування його міняють.
- [ ] **Step 3:** `npm test` — 139 проходять (поведінка не змінилась).
- [ ] **Step 4: Коміт** (після «так»): `Особисте на Диску: перемикачі режимів у конфігу`.

---

### Task 2: Чиста логіка `js/drivesync.js`

**Files:**
- Create: `js/drivesync.js`
- Test: `tests/drivesync.test.mjs`

**Interfaces:**
- Produces (усі — іменовані експорти, без DOM, мережі й `localStorage`):
  - `SCOPE = 'https://www.googleapis.com/auth/drive.appdata'`
  - `FILES = { entries: 'entries.json', friends: 'friends.json', listdefs: 'listdefs.json', prefs: 'prefs.json' }`
  - `enabledFor(personal, uid) → boolean` — `driveFor === 'all'` або містить `uid`.
  - `legacyOpen(personal, now) → boolean` — `legacyUntil` порожня або `now < Date.parse(legacyUntil)`.
  - `pickMode({ rollback, enabled, legacyOpen, stored, hasToken, firestoreHasData, marker }) → 'legacy' | 'drive' | 'migrate' | 'local'`, правила по порядку:
    1. `rollback || !enabled` → `'legacy'`
    2. `stored === 'drive'` → `'drive'` (навіть без токена — це пауза, а не інший режим)
    3. `hasToken` → `'migrate'`
    4. `legacyOpen && firestoreHasData && !marker` → `'legacy'`
    5. інакше → `'local'`
  - `parseReturn(hash) → null | { state, idToken, accessToken, expiresIn, scopes, error }` — `null`, якщо в хвості немає `state` разом із `id_token`, `access_token` чи `error`; `scopes` — масив із `scope`, розбитого пробілами; `expiresIn` — число секунд або 0.
  - `hasDriveScope(scopes) → boolean`
  - `jwtSub(idToken) → string` — `sub` із середньої частини токена; `''`, якщо не розбирається.
  - `sameAccount(expectedSub, idToken) → boolean` — `false`, коли `expectedSub` порожній або не збігається.
  - `tokenFresh(tok, now, marginMs = 600000) → boolean` — `tok` = `{ token, exp }`, `exp` у мс.
  - `maySilent({ signedIn, online, mode, tok, now, lastTry, triedThisLaunch, busy }) → boolean` — `true` лише коли: `signedIn`, `online`, `mode === 'drive'`, токен не свіжий, `!triedThisLaunch`, `now - lastTry >= 300000`, `!busy` (`busy` — відкрите вікно, панель чи поле вводу).
  - `parseFile(text) → { ok: true, recs } | { ok: false, reason: 'json' | 'version' }` — `recs` має бути масивом; `v > 1` → `'version'`.
  - `fileBody(recs) → string` — `JSON.stringify({ v: 1, recs })`.
  - `needsUpload(localRecs, remoteRecs) → boolean` — `true`, коли на пристрої є запис, якого немає на Диску, або з більшим `updated`, або з більшим `metaAt`. Порожній `localRecs` → завжди `false`.
  - `covered(localRecs, remoteRecs) → boolean` — кожен місцевий запис є на Диску з `updated` і `metaAt` не меншими (перевірка перенесення).
  - `pickDuplicates(files) → { keep, drop }` — `files` = `[{ id, name, createdTime }]` з однією назвою; `keep` — із найранішим `createdTime` (за рівних — менший `id`), `drop` — решта.
  - `byName(files) → { [name]: file[] }` — групування списку теки за назвою, лише назви з `FILES`.

- [ ] **Step 1: Написати тести, що падають.** У `tests/drivesync.test.mjs` (стиль — як `tests/social.test.mjs`: `node:test`, `node:assert/strict`, назви українською):

```js
test('pickMode: порядок правил', () => {
  const base = { rollback: false, enabled: true, legacyOpen: true, stored: '', hasToken: false, firestoreHasData: true, marker: false };
  assert.equal(pickMode({ ...base, rollback: true, stored: 'drive' }), 'legacy');
  assert.equal(pickMode({ ...base, enabled: false, hasToken: true }), 'legacy');
  assert.equal(pickMode({ ...base, stored: 'drive' }), 'drive');            // без токена — пауза, не інший режим
  assert.equal(pickMode({ ...base, hasToken: true }), 'migrate');
  assert.equal(pickMode(base), 'legacy');
  assert.equal(pickMode({ ...base, marker: true }), 'local');               // перейшли на іншому пристрої
  assert.equal(pickMode({ ...base, firestoreHasData: false }), 'local');    // нова людина без дозволу
  assert.equal(pickMode({ ...base, legacyOpen: false }), 'local');          // дата вимкнення минула
});

test('parseReturn: обидва токени, лише токен, відмова, чужий хвіст', () => {
  const r = parseReturn('state=ab&id_token=I&access_token=A&expires_in=3599&scope=openid%20email%20https://www.googleapis.com/auth/drive.appdata');
  assert.deepEqual([r.state, r.idToken, r.accessToken, r.expiresIn], ['ab', 'I', 'A', 3599]);
  assert.equal(hasDriveScope(r.scopes), true);
  assert.equal(hasDriveScope(parseReturn('state=ab&id_token=I&access_token=A&scope=openid%20email').scopes), false);   // галочку не поставили
  assert.equal(parseReturn('state=ab&error=interaction_required').error, 'interaction_required');
  assert.equal(parseReturn('u=abc&c=k'), null);
  assert.equal(parseReturn('id_token=I'), null);                            // без state не наше
});

test('токен: свіжість із запасом 10 хв', () => {
  const now = 1_000_000_000;
  assert.equal(tokenFresh({ token: 't', exp: now + 600001 }, now), true);
  assert.equal(tokenFresh({ token: 't', exp: now + 599999 }, now), false);
  assert.equal(tokenFresh(null, now), false);
});

test('maySilent: одна спроба на запуск, не частіше ніж раз на 5 хв, не поверх відкритого', () => {
  const now = 1_000_000_000, ok = { signedIn: true, online: true, mode: 'drive', tok: null, now, lastTry: 0, triedThisLaunch: false, busy: false };
  assert.equal(maySilent(ok), true);
  for (const patch of [{ signedIn: false }, { online: false }, { mode: 'local' }, { mode: 'legacy' }, { triedThisLaunch: true },
    { lastTry: now - 299999 }, { busy: true }, { tok: { token: 't', exp: now + 3_000_000 } }]) assert.equal(maySilent({ ...ok, ...patch }), false);
});

test('sameAccount: чужий або невідомий акаунт не проходить', () => {
  const jwt = sub => 'h.' + Buffer.from(JSON.stringify({ sub })).toString('base64url') + '.s';
  assert.equal(jwtSub(jwt('111')), '111');
  assert.equal(jwtSub('сміття'), '');
  assert.equal(sameAccount('111', jwt('111')), true);
  assert.equal(sameAccount('111', jwt('222')), false);
  assert.equal(sameAccount('', jwt('111')), false);
});

test('файл: розбір, зіпсований і новіший за відомий', () => {
  assert.deepEqual(parseFile(fileBody([{ id: 'a', updated: 1 }])), { ok: true, recs: [{ id: 'a', updated: 1 }] });
  assert.deepEqual(parseFile('{не json'), { ok: false, reason: 'json' });
  assert.deepEqual(parseFile('{"v":1,"recs":{}}'), { ok: false, reason: 'json' });
  assert.deepEqual(parseFile('{"v":2,"recs":[]}'), { ok: false, reason: 'version' });
});

test('needsUpload і covered', () => {
  const R = [{ id: 'a', updated: 5, metaAt: 2 }, { id: 'b', updated: 5 }];
  assert.equal(needsUpload([], R), false);                                   // новий порожній пристрій нічого не пише
  assert.equal(needsUpload([{ id: 'a', updated: 5, metaAt: 2 }], R), false);
  assert.equal(needsUpload([{ id: 'a', updated: 6 }], R), true);
  assert.equal(needsUpload([{ id: 'a', updated: 5, metaAt: 3 }], R), true);
  assert.equal(needsUpload([{ id: 'c', updated: 1 }], R), true);
  assert.equal(needsUpload([{ id: 'b', deleted: true, updated: 9 }], R), true);   // мітка видалення теж їде
  assert.equal(covered([{ id: 'a', updated: 5, metaAt: 2 }], R), true);
  assert.equal(covered([{ id: 'a', updated: 6 }], R), false);
  assert.equal(covered([{ id: 'z', updated: 1 }], R), false);
});

test('дублікати: лишається найстаріший', () => {
  const f = [{ id: 'x2', name: 'prefs.json', createdTime: '2026-12-07T10:00:00Z' }, { id: 'x1', name: 'prefs.json', createdTime: '2026-12-07T09:00:00Z' }];
  assert.deepEqual(pickDuplicates(f), { keep: f[1], drop: [f[0]] });
  assert.deepEqual(Object.keys(byName([...f, { id: 'q', name: 'ovion-probe.json', createdTime: '' }])), ['prefs.json']);
});

test('enabledFor і legacyOpen', () => {
  assert.equal(enabledFor({ driveFor: [] }, 'u1'), false);
  assert.equal(enabledFor({ driveFor: ['u1'] }, 'u1'), true);
  assert.equal(enabledFor({ driveFor: 'all' }, 'u9'), true);
  assert.equal(legacyOpen({ legacyUntil: '' }, Date.parse('2030-01-01')), true);
  assert.equal(legacyOpen({ legacyUntil: '2027-03-01' }, Date.parse('2027-02-28')), true);
  assert.equal(legacyOpen({ legacyUntil: '2027-03-01' }, Date.parse('2027-03-02')), false);
});
```

- [ ] **Step 2:** `npm test` — нові тести падають («Cannot find module … drivesync.js»).
- [ ] **Step 3:** Реалізувати експорти з блоку «Interfaces» у `js/drivesync.js`. `jwtSub` розбирає base64url через `atob` (є і в браузері, і в Node 20). Шапка файла — коментар українською, що тут лише рішення без мережі.
- [ ] **Step 4:** `npm test` — усі проходять (139 старих + нові).
- [ ] **Step 5: Коміт** (після «так»): `Особисте на Диску: чиста логіка режимів, токена й звірки з тестами`.

---

### Task 3: Підробний Диск у `tools/dev-server.mjs`

Потрібен, щоб проклікати два «пристрої», перенесення й паузу без Google. Справжнього Диска в локальних перевірках не чіпаємо.

**Files:**
- Modify: `tools/dev-server.mjs`

**Interfaces:**
- Produces: під префіксом `/__drive` сервер відповідає як Drive v3, лише в памʼяті процесу:
  - Авторизація: заголовок `Authorization: Bearer emu-<імʼя>`; тека — окрема на кожне `<імʼя>`. Без заголовка, з іншим виглядом токена або коли для імені ввімкнено `expired` — `401` з тілом `{"error":{"code":401,"errors":[{"reason":"authError"}]}}`.
  - `GET /__drive/drive/v3/files?spaces=appDataFolder` → `{ files: [{ id, name, version, createdTime }] }` (`version` — рядок-число, зростає з кожним записом файла).
  - `POST /__drive/drive/v3/files` з JSON `{ name, parents: ['appDataFolder'] }` → `{ id, name, version, createdTime }` (порожній файл).
  - `PATCH /__drive/upload/drive/v3/files/{id}?uploadType=media` — тіло стає вмістом → `{ id, version }`.
  - `GET /__drive/drive/v3/files/{id}?alt=media` → вміст; невідомий `id` → `404`.
  - `DELETE /__drive/drive/v3/files/{id}` → `204`.
  - Керування для перевірок: `POST /__drive/_control` з JSON `{ user, action }`, `action` ∈ `'expire'` (далі 401), `'revive'`, `'wipe'` (стерти теку), `'corrupt:<назва файла>'` (вміст стає `{не json`), `'dup:<назва файла>'` (створити другий файл із тією ж назвою й порожнім `recs`).
  - Відповіді з `Cache-Control: no-store`; той самий origin, тож CORS не потрібен.

- [ ] **Step 1:** Реалізувати маршрути вище перед роздачею статики. Нинішня роздача файлів і підстановка CSP для емулятора Firebase лишаються як є.
- [ ] **Step 2: Перевірка.** Запустити `watchshelf-emu` (preview_start), у консолі сторінки виконати: створити файл, записати, прочитати, отримати список — `version` зростає; після `_control expire` список дає 401; після `wipe` — порожньо.
- [ ] **Step 3:** `npm test` — проходять.
- [ ] **Step 4: Коміт** (після «так»): `Локальний сервер: підробний Диск для перевірки синхронізації`.

---

### Task 4: Мережа й цикл звірки `js/drive.js`

**Files:**
- Create: `js/drive.js`
- Test: `tests/drivesync.test.mjs` (доповнення)

**Interfaces:**
- Consumes: з `js/drivesync.js` — `FILES`, `byName`, `pickDuplicates`, `parseFile`, `fileBody`, `needsUpload`, `covered`, `tokenFresh`. Сховища мають методи `raw()`, `applyRemote(list)`, `onLocal(fn)` (`store` з `js/store.js`; `friends`, `listdefs`, `prefs` з `js/synced.js`).
- Produces: `export const drive`:
  - `state`: `'off' | 'syncing' | 'ok' | 'paused' | 'signin' | 'offline' | 'error'`. `'paused'` — токен помер, тихе оновлення ще можливе; `'signin'` — тихе не вдалось, потрібна участь людини (ставить `cloud.js`).
  - `onState(fn)`; `synced(name) → boolean` — у цьому сеансі сховище вже отримало стан із Диска.
  - `configure({ base, stores })` — `base` типово `'https://www.googleapis.com'`; `stores` = `{ entries, friends, listdefs, prefs }`.
  - `setToken(tok | null)` — `tok` = `{ token, exp, sub }`; зберігає в `localStorage['mws.drive.token']`; `null` стирає. `token()` повертає збережений.
  - `start(uid)` — підписується на `onLocal` сховищ, запускає першу звірку й розклад; `stop()` — знімає розклад і підписки; `forget()` — `stop()` плюс стерти токен і `localStorage['mws.drive.state']` (вихід, зміна власника).
  - `syncNow() → Promise<boolean>` — повний цикл по всіх сховищах; `true`, якщо обійшлось без помилки.
  - `verify() → Promise<boolean>` — перечитати всі чотири файли й перевірити `covered(raw(), recs)` для кожного сховища.
  - `setSignin()` — перевести в `'signin'` (кличе `cloud.js` після невдалого тихого переходу).
- Стан звірки: `localStorage['mws.drive.state']` = `{ uid, files: { [name]: { id, version, dirty } } }`. Інший `uid` — стан відкидається.

**Рішення, які не видно з підпису:**
- Створення файла — двома запитами (метадані JSON, потім `PATCH …?uploadType=media`), без multipart: так само працює підробний Диск.
- Цикл одного сховища — рівно чотири кроки з дизайну (розділ «Звірка з Диском»). Завантажуємо, лише коли `version` зі списку відрізняється від баченої або бачена порожня.
- Після `applyRemote` запис потрібен, коли `dirty` або `needsUpload(raw(), recs)`. Після успішного запису — запамʼятати `version` з відповіді, зняти `dirty`.
- `onLocal` лише ставить `dirty` і заводить таймер 3000 мс до `syncNow()`; кілька змін за цей час — один запис.
- Розклад: одразу в `start`; щохвилини, поки `!document.hidden && navigator.onLine` (один запит списку; далі — тільки сховища зі зміненою версією чи `dirty`); на `visibilitychange` (вкладка на екрані) і на `online`.
- Кілька файлів з однією назвою: завантажити й злити всі, далі працювати з `pickDuplicates(...).keep`, решту видалити.
- `parseFile` дав `ok: false` → файл не перезаписувати, сховище не чіпати, `state = 'error'`, решту сховищ звіряти далі.
- `404` на читанні чи записі за відомим `id` → забути `id`, створити файл наново з `raw()`.
- `401` → `state = 'paused'`, цикл зупинити до нового `setToken`. Мережева помилка чи `5xx`/`403`/`429` → `state = 'offline'` (без мережі) або `'error'`, повтор із затримкою 5 с, 15 с, 60 с, далі щохвилини.
- Токен не свіжий за `tokenFresh(tok, now, 0)` → не йти в мережу, `state = 'paused'`.
- Цикли не накладаються: поки один іде, наступний виклик `syncNow()` чекає його й запускає ще один, лише якщо за цей час зʼявився `dirty`.
- `synced(name)` стає `true` після першого успішного кроку 1–2 для цього сховища в цьому сеансі (навіть якщо файла ще не було).

- [ ] **Step 1: Тести, що падають.** Додати в `tests/drivesync.test.mjs` тест, який перевіряє цикл на підробці `fetch` у памʼяті (у тесті — маленька функція-Диск із тими ж маршрутами, що в завданні 3, передана через `globalThis.fetch`; `localStorage`, `document`, `navigator` — мінімальні заглушки в `globalThis`):

```js
test('drive: два пристрої сходяться, порожній не затирає, зіпсований файл не перезаписується', async () => {
  // A записує a1 → на Диску entries.json з a1
  // B (порожній) звіряється → отримує a1, нічого не пише (лічильник PATCH не зріс)
  // A і B змінюють різні записи й пишуть «одночасно» (B пише поверх A) → після ще однієї звірки A і ще однієї B
  //   в обох і на Диску — обидва записи з правильними updated
  // файл зіпсовано → syncNow() повертає false, drive.state === 'error', на Диску лишився той самий зіпсований вміст,
  //   у сховищі пристрою записи на місці
  // 401 → drive.state === 'paused'; після setToken із живим токеном syncNow() → true
});
```

Твердження — саме ті, що в коментарях: вміст сховищ через `raw()`, кількість записів-запитів, `drive.state`, вміст файла на підробному Диску. Два «пристрої» — два окремі набори сховищ (`makeSynced` з різними іменами) і два імпорти модуля через `import('../js/drive.js?a')` / `?b`, кожен зі своїм `localStorage`-заглушкою, яку тест підміняє перед викликом.

- [ ] **Step 2:** `npm test` — новий тест падає.
- [ ] **Step 3:** Реалізувати `js/drive.js` за блоком «Interfaces» і рішеннями вище.
- [ ] **Step 4:** `npm test` — усе проходить.
- [ ] **Step 5: Коміт** (після «так»): `Особисте на Диску: запити до Диска й цикл звірки`.

---

### Task 4б (умовне): довідкові дані в окремому файлі

Виконується лише якщо замір у завданні 1 дав понад 500 000 байт.

**Files:**
- Modify: `js/drivesync.js`, `js/drive.js`, `tests/drivesync.test.mjs`

**Interfaces:**
- Produces: `splitMeta(recs) → { recs, meta }` — із записів знято `meta` й `metaAt`, а `meta` = `[{ id, meta, metaAt }]` лише для записів, де вони є; `joinMeta(recs, meta) → recs` — зворотне, запис без пари лишається без `meta`. `FILES.meta = 'meta.json'`.

- [ ] **Step 1:** Тест: `joinMeta(...Object.values(splitMeta(R)))` дорівнює `R` для записів із `meta`, без `meta` і з міткою видалення; зміна лише `updated` не змінює `meta`-частину.
- [ ] **Step 2:** `npm test` — падає.
- [ ] **Step 3:** Реалізувати; у `drive.js` сховище `entries` читається й пишеться двома файлами, а `dirty` ведеться окремо для частини з `updated` і частини з `metaAt`.
- [ ] **Step 4:** `npm test` — проходить; тест із завдання 4 лишається зеленим.
- [ ] **Step 5: Коміт** (після «так»): `Особисте на Диску: довідкові дані тайтлів окремим файлом`.

---

### Task 5: Вхід із двома відповідями

**Files:**
- Modify: `js/cloud.js` (`takeReturn`, `init`, `signIn`, `signOut`, блок `EMU`)

**Interfaces:**
- Consumes: `parseReturn`, `hasDriveScope`, `jwtSub`, `sameAccount`, `SCOPE` з `js/drivesync.js`; `drive.setToken`, `drive.forget`, `drive.configure` з `js/drive.js`; `PERSONAL` з `js/config.js`.
- Produces:
  - `cloud.signIn({ drive = false, silent = false } = {})`. `drive: true` — просити й Диск; `silent: true` — `prompt=none` з `login_hint` = збережений `sub`.
  - Запит до Google при `drive: true`: `response_type: 'id_token token'`, `scope: 'openid email profile ' + SCOPE`, `include_granted_scopes: 'true'`; решта параметрів — як сьогодні. Без `drive` запит не змінюється взагалі.
  - Перед переходом — запис `localStorage['mws.oauthPending']` = `{ kind: 'login' | 'silent', nonce }` поруч із нинішнім `state`.
  - `localStorage['mws.google.sub']` — `sub` останнього входу (для `login_hint` і `sameAccount`).
  - `cloud.driveGranted` — `true` в сеансі, де щойно повернулися з токеном Диска.

**Рішення:**
- Після повернення: `state` перевіряється як сьогодні; `nonce` з `id_token` звіряється із записаним у `mws.oauthPending` (сьогодні не звіряється — додати).
- `kind: 'login'`: `id_token` → Firebase, як сьогодні; `sub` зберегти. Якщо є `accessToken` і `hasDriveScope(scopes)` → `drive.setToken({ token, exp: Date.now() + expiresIn * 1000, sub })`. Без області токен не зберігається.
- `kind: 'silent'`: `id_token` у Firebase **не** віддається, `cloud.justSignedIn` не ставиться. Токен береться, лише якщо `sameAccount(збережений sub, idToken)` і є область. Помилка Google (`interaction_required`, `login_required`, `consent_required`) → `drive.setSignin()`; у `cloud.lastError` не потрапляє.
- `signOut()`: додатково `drive.forget()`, стерти `mws.google.sub` і `mws.oauthPending`. `mws.personal` не стирається (режим — властивість людини на пристрої), але без мітки входу нічого не запускається.
- Доки `!enabledFor(PERSONAL, uid)` для поточної людини, кнопка «Увійти» кличе `signIn()` без `drive` — сайт поводиться як сьогодні. До входу uid невідомий, тож на етапі 0 власник просить Диск посиланням `?drive=1` (ставить `sessionStorage['mws.askDrive']`, і наступний `signIn` іде з `drive: true`).
- `EMU`: `drive.configure({ base: location.origin + '/__drive', … })`; вхід вигаданою людиною одразу ставить `drive.setToken({ token: 'emu-' + EMU, exp: Date.now() + 3600000, sub: 'emu-' + EMU })`, якщо `drive: true`. Адреса `?emu=<імʼя>&nodrive=1` запамʼятовує «галочку не поставили» — тоді токен не видається. Тихий перехід в `EMU` — це перезавантаження сторінки з новим токеном на годину; адреса `?emu=<імʼя>&silentfail=1` запамʼятовує «Google вимагає участі людини» — тоді замість токена `drive.setSignin()`. Обидві позначки знімаються адресою з `=0`.

- [ ] **Step 1:** Внести зміни. Нинішній `takeReturn` переписати на `parseReturn`, не міняючи відновлення адреси списку й очищення cookie.
- [ ] **Step 2:** `npm test` — проходить.
- [ ] **Step 3: Перевірка в браузері** (`watchshelf-emu`, `PERSONAL.driveFor` тимчасово `'all'` — не комітити): вхід `?emu=alice` → у `localStorage` є `mws.drive.token`; вхід `?emu=bob&nodrive=1` → токена немає, вхід є; «Вийти» → токена й `mws.google.sub` немає. Консоль без помилок.
- [ ] **Step 4:** Повернути `driveFor: []`. `npm test`.
- [ ] **Step 5: Коміт** (після «так»): `Вхід: один перехід по вхід і дозвіл на теку Диска`.

---

### Task 6: Режими, перенесення, хвіст

**Files:**
- Modify: `js/cloud.js` (`onUser`, `cloud.synced`, `recsPayload` не чіпати)

**Interfaces:**
- Consumes: `pickMode`, `enabledFor`, `legacyOpen` з `js/drivesync.js`; `drive.start`, `drive.stop`, `drive.syncNow`, `drive.verify`, `drive.synced`, `drive.onState`, `drive.token` з `js/drive.js`.
- Produces:
  - `cloud.mode`: `'' | 'legacy' | 'drive' | 'local'` (після входу; `'migrate'` назовні не видно — це перехід).
  - `cloud.drive`: стан із `drive.state` (для меню).
  - `cloud.moved`: `true`, коли пристрій побачив позначку переходу з іншого пристрою й чекає на дозвіл (для тексту в меню).
  - `cloud.synced(name)`: `legacy` — як сьогодні; `drive` — `drive.synced(name)`; `local` — `true`.
  - `cloud.connectDrive()` — для кнопок «Перенести на мій Диск» / «Дозволити» / «Підключити Диск»: `signIn({ drive: true })`.
  - `localStorage['mws.personal']` = `{ uid, mode }`; інший `uid` — запис відкидається.

**Рішення:**
- Нинішнє тіло `onUser` після перевірки власника пристрою виноситься без змін поведінки у `startLegacy(c, u)`; воно й далі обслуговує `legacy`.
- Вибір режиму після входу: якщо `PERSONAL.rollback` або `!enabledFor(...)` → одразу `startLegacy` (нуль нових запитів — як сьогодні). Інакше, коли збереженого режиму `drive` немає, один раз прочитати з сервера `users/{uid}/prefs` і першу сторінку `users/{uid}/entries` (`limit(1)`): `marker` — є документ `storage` з `mode === 'drive'`; `firestoreHasData` — хоч один документ у будь-якій із двох. Без мережі це читання не вдається → режим не змінюється (лишається збережений або `legacy`), спроба повторюється на `online`.
- `'migrate'` — чотири кроки з дизайну (розділ «Перенесення нинішнього користувача»): `getDocs` усіх чотирьох колекцій → `applyRemote`; `drive.start(uid)` і `await drive.syncNow()`; `await drive.verify()` (до 3 спроб із повторним `syncNow`); записати позначку (`setDoc(users/{uid}/prefs/storage, { id: 'storage', mode: 'drive', updated: Date.now() })`, помилка — лише в журнал, і лише коли `legacyOpen`); `mws.personal` → `drive`. Будь-яка невдача до кроку 4 → `drive.stop()`, режим лишається попереднім, `cloud.lastError` не ставиться, у меню — рядок із кнопкою повторити.
- Режим `drive`: підписок Firestore на особисте немає. Якщо `PERSONAL.tail` — під час кожного запуску один `getDocs` чотирьох колекцій і `applyRemote` (усе свіжіше поїде на Диск звичайним циклом). `store.onLocal` і `SYNCED.onLocal` у Firestore не пишуть.
- Режим `local`: ні підписок, ні записів особистого; `schedulePublish` працює.
- У `legacy` при живій підписці на `prefs`: зʼявився документ `storage` з `mode === 'drive'` і `!PERSONAL.rollback` → зняти підписки на особисте, `mws.personal` → `local`, `cloud.moved = true`.
- `store.onLocal` / `SYNCED.onLocal` у `init` пишуть у Firestore лише коли `cloud.mode === 'legacy'`. `schedulePublish` — у всіх режимах.
- `set('synced' | 'offline' | 'error')` для шапки: у `drive` відображає `drive.state` (`ok`/`syncing` → `synced`; `paused`/`signin` → новий стан `'paused'`; `offline`; `error`); у `local` — новий стан `'local'` (текст «лише цей пристрій» уже є: `state.local`).
- Зміна власника пристрою (нинішня гілка `owner !== u.uid`): додатково `drive.forget()` і стерти `mws.personal`.

- [ ] **Step 1:** Винести `startLegacy` без зміни поведінки. `npm test`; на `watchshelf-emu` з `driveFor: []` проклікати нинішній сценарій (вхід alice, додати тайтл, друга вкладка `alice.localhost:8769` бачить його) — усе як до змін.
- [ ] **Step 2:** Додати вибір режиму, `migrate`, `drive`, `local`, хвіст, позначку.
- [ ] **Step 3: Перевірка в браузері** (`driveFor: 'all'` тимчасово; два «пристрої» — `http://localhost:8769/?emu=alice` і `http://alice.localhost:8769/?emu=alice`, у них різні сховища):
  1. З `driveFor: []` увійти alice, додати 3 тайтли й добірку (дані в емуляторі Firestore).
  2. Увімкнути `'all'`, перезавантажити перший пристрій, натиснути перенесення → на підробному Диску 4 файли, у Firestore зʼявився `prefs/storage`, решта документів Firestore не змінилась, `mws.personal.mode === 'drive'`.
  3. Другий пристрій (ще `legacy`) після перезавантаження бачить позначку → режим `local`, у меню — «Підключити Диск»; після підключення — ті самі 3 тайтли й добірка.
  4. Змінити оцінку на першому → не довше ніж за хвилину вона на другому.
  5. `_control wipe` для alice → після звірки файли створено наново, дані на місці.
  6. `PERSONAL.rollback: true` → обидва пристрої в `legacy`; зміна, зроблена в режимі `drive`, зʼявилась у Firestore.
  7. Консоль без помилок на всіх кроках.
- [ ] **Step 4:** Повернути `driveFor: []`, `rollback: false`. `npm test`.
- [ ] **Step 5: Коміт** (після «так»): `Особисте на Диску: три режими, перенесення з Firestore і шлях назад`.

---

### Task 7: Життя токена

**Files:**
- Modify: `js/cloud.js`, `js/app.js`

**Interfaces:**
- Consumes: `maySilent`, `tokenFresh` з `js/drivesync.js`; `cloud.signIn({ drive: true, silent: true })` із завдання 5; `ui.overlay` з `js/app.js`.
- Produces: `cloud.refreshDrive({ auto = false } = {})` — тихий перехід; з `auto: true` лише коли `maySilent(...)` дозволяє. `localStorage['mws.drive.lastTry']` — час останньої автоматичної спроби; `sessionStorage['mws.drive.tried']` — позначка «у цьому запуску вже пробували».

**Рішення:**
- `init()`: якщо є мітка входу, збережений режим `drive` і `maySilent` каже «так» — перейти ще до завантаження SDK Firebase (сторінка однаково перезавантажиться). `busy` у цей момент `false`.
- `visibilitychange` (вкладка на екрані): та сама перевірка; `busy` = є `ui.overlay`, відкрите меню або `document.activeElement` — `input`/`textarea`. `cloud.js` про `ui` не знає: `app.js` передає функцію через `cloud.busy = () => …`.
- Після тихого повернення з токеном — `drive.setToken` і звірка; адреса списку відновлюється нинішнім механізмом `mws.returnTo`.
- Помилка тихого повернення → `drive.setSignin()`; автоматично більше не пробувати до наступного запуску.
- Кнопка в меню: стан `paused` → `refreshDrive()` (тихо, за дотиком — без обмеження 5 хв); стан `signin` → `signIn({ drive: true })` (звичайний перехід із вибором акаунта).

- [ ] **Step 1:** Реалізувати.
- [ ] **Step 2:** `npm test`.
- [ ] **Step 3: Перевірка в браузері** (`driveFor: 'all'` тимчасово): у режимі `drive` стерти `mws.drive.token` і перезавантажити → один тихий перехід, токен знову є, список на місці, адреса та сама. `_control expire` під час роботи → стан «Диск: пауза», зміни лишаються на пристрої; `revive` + «Оновити» → зміни на Диску. Змусити тихий перехід падати (в EMU адреса `?emu=alice&silentfail=1`) → рівно одна спроба, стан «потрібен вхід», перезавантаження протягом 5 хв нової спроби не робить. Відкрита картка тайтла + повернення на вкладку з мертвим токеном → переходу немає.
- [ ] **Step 4:** Повернути `driveFor: []`. `npm test`.
- [ ] **Step 5: Коміт** (після «так»): `Особисте на Диску: тихе оновлення токена й пауза`.

---

### Task 8: Вікно-пояснення, меню, тексти

**Files:**
- Modify: `js/ui.js` (нове вікно), `js/app.js` (меню, дії), `js/i18n.js`, `styles.css`, `js/panel.js` (текст про приватність на екрані «Поділитися»)

**Interfaces:**
- Consumes: `cloud.mode`, `cloud.drive`, `cloud.moved`, `cloud.connectDrive()`, `cloud.refreshDrive()`, `cloud.signIn()`.
- Produces: `noticeBox({ kind }) → Promise<boolean>` у `js/ui.js`, `kind` ∈ `'signin' | 'move' | 'connect'`; `true` — натиснули головну кнопку. Побудоване на нинішньому `modal(...)`.

**Тексти (українською — дослівно з дизайну, розділ «Вікно-пояснення»; англійською — відповідник):**

| Ключ | Українською |
|---|---|
| `drive.notice.title` | Твої дані — на твоєму Диску |
| `drive.notice.lead` | Щоб список був на всіх твоїх пристроях, Ovion зберігає його копію у твоєму Google Диску, а не на нашому сервері. Зараз Google спитає на це дозвіл. |
| `drive.notice.lead.move` | Досі копія лежала на сервері Ovion. Тепер вона переїде на твій Диск; на сервері Ovion лишиться тільки те, що ти сам робиш публічним. |
| `drive.notice.sees` | Ovion бачить лише власну приховану теку — у ній тільки твої списки, оцінки й нотатки. |
| `drive.notice.files` | Твої файли, фото й документи на Диску Ovion не бачить і не може відкрити. |
| `drive.notice.author` | Автор Ovion до цієї теки доступу не має. |
| `drive.notice.google` | На екрані Google це зветься «{name}». Постав там галочку. |
| `drive.notice.without` | Без дозволу Ovion теж працює, але список лишиться тільки на цьому пристрої. |
| `drive.notice.until` | Якщо не перенести до {date}, синхронізація між пристроями зупиниться; дані на цьому пристрої лишаться. |
| `drive.notice.later` | Не зараз |
| `drive.notice.go` | Продовжити з Google |
| `drive.notice.move` | Перенести на мій Диск |
| `drive.row.move` | Перенеси дані на свій Диск |
| `drive.row.moved` | Дані вже на твоєму Диску — підключи його й тут |
| `drive.row.none` | Копії на Диску немає |
| `drive.row.allow` | Дозволити |
| `drive.row.connect` | Підключити Диск |
| `drive.row.refresh` | Оновити |
| `drive.row.signin` | Увійти ще раз |
| `state.drive` | синхронізовано з Диском |
| `state.paused` | Диск: пауза |
| `state.signin` | Диск: потрібен вхід |
| `drive.locked` | Диск ще не віддав дані — онови, щоб змінювати це |
| `privacy.where` | Твій список, нотатки й налаштування лежать на цьому пристрої та в прихованій теці Ovion на твоєму Google Диску. Автор Ovion доступу до неї не має. Стерти копію можна в налаштуваннях Диска: «Керувати додатками» → Ovion → «Видалити приховані дані додатка». |

`{name}` у `drive.notice.google` — назва дозволу так, як її показує Google мовою інтерфейсу: виконавець звіряє обидві мови на справжньому екрані згоди (власник надсилає скріни) і вписує дослівно в `drive.notice.google.name` як пару. `drive.notice.until` показується лише коли `PERSONAL.legacyUntil` не порожня.

**Рішення:**
- Дія `signin` у `js/app.js`: якщо нова схема може стосуватися людини (`PERSONAL.driveFor === 'all'` або стоїть `mws.askDrive`) → `noticeBox({ kind: 'signin' })`; «Продовжити» → `cloud.signIn({ drive: true })`, «Не зараз» → `cloud.signIn()`. Інакше — як сьогодні, без вікна.
- Нинішній користувач у `legacy` з увімкненою схемою: `noticeBox({ kind: 'move' })` один раз (позначка `localStorage['mws.drive.asked']` = uid), не поверх іншого вікна й не на сторінці чужого списку; далі — рядок `drive.row.move` у меню під блоком акаунта з кнопкою `drive.notice.move`.
- Режим `local`: рядок `drive.row.none` (або `drive.row.moved`, коли `cloud.moved`) з кнопкою `drive.row.allow` / `drive.row.connect`; кнопка відкриває `noticeBox({ kind: 'connect' })`.
- Стани `paused` / `signin`: рядок стану в блоці акаунта плюс кнопка `drive.row.refresh` / `drive.row.signin`.
- Там, де сьогодні показується `toast.syncing` через `canWrite(...) === false`, у режимі `drive` зі станом `paused`/`signin` показується `drive.locked` з дією «Оновити».
- `privacy.where` — другим абзацом під `share.privacy` на екрані «Поділитися» і в `README.md`.
- Вікно — на нинішніх класах `.modal`; три пункти — список із піктограмами «так»/«ні» з наявного набору `icon(...)`; на ширині 360 px кнопки переносяться в стовпчик.

- [ ] **Step 1:** Додати ключі в `js/i18n.js` обома мовами; `noticeBox` у `js/ui.js`; стилі.
- [ ] **Step 2:** Меню й дії в `js/app.js`; заміна повідомлення в `js/panel.js` і `js/friends.js` там, де викликається `canWrite`.
- [ ] **Step 3:** `npm test`.
- [ ] **Step 4: Перевірка в браузері** (`driveFor: 'all'` тимчасово) на ширині 375 і на повній, обома мовами, у світлій і темній темі: три варіанти вікна; рядки меню в `legacy`, `local`, `drive` + `paused`, `drive` + `signin`; «Не зараз» не показує вікно вдруге; консоль чиста. Зробити скріни вікна й меню на обох ширинах і показати власнику.
- [ ] **Step 5:** Повернути `driveFor: []`. `npm test`.
- [ ] **Step 6: Коміт** (після «так» і схвалення вигляду): `Особисте на Диску: пояснення дозволу, стани в меню, текст про приватність`.

---

### Task 9: Кеш, документи, етап 0

**Files:**
- Modify: `sw.js`, `README.md`, `CLAUDE.md`, `js/config.js`

- [ ] **Step 1:** `sw.js`: `CACHE = 'mws-shell-v42'`; у `SHELL` додати `'js/drive.js'`, `'js/drivesync.js'`.
- [ ] **Step 2:** `README.md` і `CLAUDE.md` (розділ «Як влаштовано»): де лежить особисте, три режими, перемикачі `PERSONAL`, підробний Диск у `tools/dev-server.mjs`. У `CLAUDE.md` рядок про дані замінити на: «Дані — локально в браузері; особисте синхронізується через приховану теку застосунку на Google Диску людини (`js/drive.js`), публічні списки, відповіді й підписники — Firebase/Firestore, правила в `firestore.rules`».
- [ ] **Step 3:** Спитати у власника його повний uid (у меню сайта його немає — власник бере з консолі Firebase → Authentication) і вписати в `PERSONAL.driveFor`. Це етап 0: нова схема лише для автора.
- [ ] **Step 4:** `npm test`. Повний прохід сценаріїв завдань 6–8 на `watchshelf-emu` з `driveFor`, де тимчасово стоїть uid alice з емулятора (видно в консолі сторінки як `cloud.user.uid`; перед комітом прибрати): alice — у новій схемі, bob — як сьогодні (жодних нових запитів, жодного вікна).
- [ ] **Step 5: Коміт і викладення** (кожне — після окремого «так»): `Особисте на Диску: етап 0 — лише для автора`.
- [ ] **Step 6: Перевірка на живому сайті власником** (його акаунт, його дані): перенесення, другий пристрій, година роботи з оновленням токена, «Вийти» й вхід знову. Результат — у «Журнал» нижче. Якщо зʼявився iPhone — те саме на ньому в Safari і з початкового екрана.

---

### Task 10: Прибрати пробу

Після рішення щодо iPhone (або коли власник скаже, що проба більше не потрібна).

**Files:**
- Delete: `probe/` (три файли)

- [ ] **Step 1:** Нагадати власнику: на сторінці проби натиснути «Видалити тестовий файл» і «Стерти все» на кожному пристрої й у кожному місці (браузер, застосунок з головного екрана).
- [ ] **Step 2:** Видалити теку `probe/` з репозиторію (після «так»).
- [ ] **Step 3:** Сказати власнику, що прибрати в Google Cloud → Google Auth Platform → Clients: в основному клієнті — адреси повернення `https://ledron-mf-dude.github.io/MyWatchShelf/probe/` і `http://localhost:8765/probe/`; клієнт «Ovion probe 2» — видалити цілком. Виконавець сам там нічого не змінює.
- [ ] **Step 4: Коміт** (після «так»): `Прибрано тестову сторінку проби`.

---

## Після коду: етапи викочування

Не завдання для виконавця, а рішення власника; кожне — окрема маленька зміна з `npm test`, підняттям `sw.js` і «так» на викладення.

| Етап | Що змінюється | Хто |
|---|---|---|
| 1. Усім | `PERSONAL.driveFor = 'all'` | виконавець, після «так» |
| 2. Дата вимкнення | `PERSONAL.legacyUntil = '<дата>'`; після неї `legacy` стає `local` | власник називає дату |
| 3. Закрити запис | у `firestore.rules` заборонити `create, update, delete` для `users/{uid}/entries` і `users/{uid}/{friends,listdefs,prefs}`, читання власником лишити; `PERSONAL.tail = false` | правила — власник |
| 4. Видалити старе | видалення особистих колекцій у Firestore | власник, коли сам скаже |
| 5. Прибрати старий код | `startLegacy`, позначка, хвіст, `rollback` | виконавець, після «так» |

Шлях назад (до етапу 3): `PERSONAL.rollback = true` і викладення.

## Журнал

- Розмір `mws.entries.v1` у власника: _ байт, _ записів (завдання 1).
- Перевірка етапу 0 на живому сайті: _
