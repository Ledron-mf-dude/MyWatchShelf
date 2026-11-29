# Друзі як люди, особисті списки, обов'язкове ім'я — план реалізації

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ім'я в кожного, хто ввійшов; списки публічні або особисті; «Друзі» — список людей зі сторінкою друга; оцінки друзів видно у власних тайтлах.

**Architecture:** Чиста логіка — нові функції в `js/social.js` і `js/logic.js` з тестами; сховища `prefs`, `listdefs`, `friends` отримують нові поля через наявні функції очищення; екрани — у `js/friends.js`, `js/panel.js`, `js/views.js`. Нова гілка хмари `public/{uid}/followers/{followerUid}` з правилами.

**Tech Stack:** статичний сайт, ES-модулі, Firebase Auth + Firestore, тести `node --test` (`npm test`).

**Spec:** `docs/superpowers/specs/2026-11-30-friends-as-people-design.md`

## Global Constraints

- Без збирання й залежностей npm.
- Кожен новий текст — у `js/i18n.js` парою `[англійською, українською]`.
- Після зміни файлів сайта підняти `CACHE` у `sw.js` (раз на етап).
- Коментарі в коді й повідомлення комітів — українською.
- Усе з хмари, посилань і `localStorage` проходить функцію очищення; у розмітку — лише через `esc`.
- Особистий список не потрапляє в публічний документ ні тайтлами, ні назвою, ні ключем.
- Поки `prefs` і `listdefs` не синхронізовані з хмарою, публічний документ не оновлюється.
- Розширення публічних даних супроводжується оновленням `share.privacy`, `README.md`, `CLAUDE.md`.

## Review Focus

1. Пристрій зі старим `listdefs` (особистий список там ще публічний) входить в акаунт → до першого знімка з хмари нічого не публікується (тест `publishReady`, задача 3).
2. Пошта без локальної частини або з пробілами (`@x.com`, ` a b@x`) → ім'я не порожнє й без пробілів по краях (тест `defaultName`, задача 1).
3. Тайтл одночасно в особистій і публічній добірці → публікується, але в `l` лише публічна назва (тест `pubItem`, задача 3).
4. Старий запис друга без поля `friend` → друг, якщо щось запам'ятано; автододаний — ні (тест `cleanFriend`, задача 5).
5. id друга, що збігається зі службовим словом (`constructor`) → мапи читаються лише через own-перевірку (тести `friendFacts`, `peopleView`, задачі 5 і 8).

---

## Етап 1. Ім'я

### Task 1: Чиста логіка імені

**Files:** Modify `js/social.js`; Test `tests/social.test.mjs`

**Interfaces — Produces:**
- `defaultName(email: string): string` — частина до «@», обрізана, до 80 символів; коли порожня — `''`.
- `cleanPrefs` приймає запис `{ id: 'profile', name }` → `{ id: 'profile', name: string(≤80, trim), updated }`.
- `nameStep({ signedIn, prefsSynced, profileName, localName, email, fresh }): { do: 'none'|'adopt'|'push'|'fill'|'ask', name: string }`
  - без входу або `!prefsSynced` → `none`;
  - є `profileName`: відрізняється від `localName` → `adopt` (name = profileName), інакше `none`;
  - немає `profileName`, є `localName` → `push` (name = localName);
  - немає обох: `fresh` (щойно ввійшов) → `ask`, інакше `fill`; name = `defaultName(email)` або `'user'`, якщо й вона порожня.

- [ ] Тести: `defaultName('kostia.k@gmail.com') === 'kostia.k'`; `defaultName(' a b@x') === 'a b'`; `defaultName('@x.com') === ''`; `defaultName('') === ''`; `cleanPrefs({ id: 'profile', name: '  Костя  ', updated: 5 })` → `{ id: 'profile', name: 'Костя', updated: 5 }`; шість гілок `nameStep` (по одній на рядок вище, плюс `fill` з порожньою поштою дає `'user'`).
- [ ] `npm test` — нові тести падають.
- [ ] Реалізувати.
- [ ] `npm test` — усе зелене.

### Task 2: Ім'я під час входу й у меню

**Files:** Modify `js/app.js` (дія `name`, підписка на `cloud.onChange`), `js/cloud.js` (коментар у `recsPayload`), `js/friends.js` (`sign`), `js/panel.js` (копіювання посилання без входу), `js/i18n.js`, `README.md`, `CLAUDE.md`, `sw.js`

**Interfaces — Consumes:** `nameStep`, `defaultName`, `prefs.get('profile')`, `prefs.save('profile', { name })`, `cloud.synced('prefs')`, `cloud.justSignedIn`.

- [ ] `app.js`: функція `syncName()` на `cloud.onChange` і `prefs.onChange`: виконує `nameStep`; `adopt` → `store.setSetting('name', name)`; `push`/`fill` → `prefs.save('profile', { name })` + `setSetting` + `cloud.publishNow()`; `fill` ще показує повідомлення `name.filled` з кнопкою «Змінити» (дія `name`); `ask` → `promptBox` із `value: name`, порожнє чи закрите вікно = `name`. Вікно `ask` — не більше одного разу за вхід.
- [ ] Дія `name`: з входом порожнє значення не приймається (лишається попереднє, повідомлення `name.required`); збереження пише і `settings.name`, і `prefs.profile` (коли `canWrite`).
- [ ] `friends.js` `sign()`: поле вже заповнене `defaultName(cloud.user.email)`.
- [ ] `panel.js`: без входу перед копіюванням посилання-знімка без імені — `promptBox` (обов'язкове); відмова скасовує копіювання.
- [ ] Тексти: `name.ask.title` «Як тебе звати?», `name.ask.text`, `name.filled`, `name.required`; оновити `name.text` і `share.privacy` (ім'я типово — частина пошти до «@»); те саме речення в `README.md` і `CLAUDE.md`.
- [ ] Підняти `CACHE` у `sw.js`.
- [ ] Перевірка в браузері (`watchshelf-emu`): новий акаунт `?emu=dana` → вікно з `dana`; акаунт з іменем на пристрої → ім'я в `prefs`; акаунт без імені, не свіжий вхід → повідомлення `name.filled`.
- [ ] Коміт «Ім'я обов'язкове: вказується під час входу, типово з пошти, зберігається в акаунті».

## Етап 2. Публічні й особисті списки

### Task 3: Чиста логіка публікації

**Files:** Modify `js/logic.js`, `js/social.js`; Test `tests/logic.test.mjs`, `tests/social.test.mjs`

**Interfaces — Produces:**
- `cleanListDef` зберігає `priv: true` (лише коли істинне).
- `cleanPrefs` приймає `{ id: 'lists', recPriv, antiPriv }` → булеві поля.
- `listVis(listdefs, listsPref): { recPriv: boolean, antiPriv: boolean, priv: Set<string> }` — `priv` — назви особистих добірок.
- `pubItem(entry, vis): object | null` — як `recItem`, але: `rec` рахується лише при `!vis.recPriv`, `anti` — при `!vis.antiPriv`, `l` — без назв із `vis.priv`; нічого публічного → `null`.
- `colsOf(defs, names)` пропускає добірки з `priv`.
- `publishReady(signedIn, prefsSynced, listdefsSynced): boolean`.

- [ ] Тести `pubItem`: лише `rec` + `recPriv` → `null`; `rec` + публічна добірка «A» при `recPriv` → `{ p: 0, l: ['A'] }`; добірки «A» (особиста) і «B» → `l: ['B']`; лише особиста добірка → `null`; `anti` при `antiPriv` у публічній добірці → без `a`. `colsOf` без особистих ключів. `publishReady(true, true, false) === false`, `publishReady(false, false, false) === true`.
- [ ] Падають → реалізувати → зелене.

### Task 4: Публікація й перемикач

**Files:** Modify `js/cloud.js` (`recsPayload`, `publishNow`), `js/panel.js` (діалог «Поділитися», редагування добірки, дія `list-vis`), `js/views.js` (випадайка «Списки»), `js/i18n.js`, `styles.css`, `sw.js`, `README.md`, `CLAUDE.md`

- [ ] `recsPayload` будує `items` через `pubItem(e, listVis(...))`; `publishNow` нічого не пише, коли `!publishReady(...)`. Зміна `listdefs`/`prefs` викликає `schedulePublish`.
- [ ] Дія `list-vis` (`data-v` — назва добірки, `rec` або `anti` через `data-kind`): перемикає поле, перемальовує, повідомлення `list.now.private` / `list.now.public` з «Повернути». З входом до синхронізації сховища — `toast.syncing`, без запису.
- [ ] Значок замка/глобуса (`icon('lock')`, `icon('globe')`; замка в `tools/icons.mjs` може не бути — додати) біля кожного списку в «Поділитися» і у випадайці «Списки»; галочка «Особиста» в діалозі добірки. В особистого списку кнопка посилання вимкнена з підказкою `list.private.hint`.
- [ ] Тексти обома мовами; `share.privacy` згадує особисті списки.
- [ ] Перевірка в браузері: Аліса робить «Раджу» особистим → `#u=<uid>` у Богдана порожній; добірка особиста → сторінка «списку немає»; повернула → знову видно.
- [ ] Коміт «Списки публічні й особисті: перемикач одним кліком, особисте не публікується».

## Етап 3. Друзі як люди

### Task 5: Чиста логіка друзів

**Files:** Modify `js/social.js`, `js/synced.js` (секція `pub` у `socialCache`); Test `tests/social.test.mjs`

**Interfaces — Produces:**
- `cleanFriend` додає `friend: boolean`; коли поля немає: `snap || kept || lists.length > 0`. Додає `hide: boolean` (сховано з «Тебе додали» / «Оцінили»).
- `socialCache.get()` повертає ще `pub: { [friendId]: { name, items, cols } }` (через `cleanRecs`), `followers: { [uid]: { name, at } }`.
- `cleanFollower(r): { name: string(≤80), at: number } | null`.
- `friendLists(doc): Array<{ kind: 'rec'|'anti'|'col', name: string, key: string, n: number }>` — «rec» = `p !== 0 && a !== 1`, «anti» = `a === 1`, добірки — за `cols` і `l`; порожні пропускаються.
- `sharedTitles(entries, items): Array<{ id, t, mine: number, s: number, st: string, mark: 'rec'|'anti'|'' }>` — за спаданням `s`.
- `peopleView({ friends, replies, followers, pub, entries, seenAt }): { friends: Array<{ id, name, lists: number, shared: number, fresh: boolean, snap: boolean }>, followers: Array<{ id, name }>, raters: Array<{ id, name, n: number }> }` — `friends` за іменем; `followers` — ті, хто не друг і не `hide`; `raters` — автори відповідей, що не друзі й не `hide`.
- `wantsRecs(f)` = живий, не видалений, `f.friend`.
- `friendTable`: рекомендації друга — з `pub[f.id].items` (усі публічні, крім `a === 1`), для знімка — `f.items`.

- [ ] Тести: перехід `cleanFriend` (чотири старі форми запису); `friendLists` на документі з «раджу», «не раджу» і двома добірками; `sharedTitles`; `peopleView` з другом, підписником і оцінювачем, з id `constructor`; `friendTable` з `pub`.
- [ ] Падають → реалізувати → зелене. Старі тести `recsFor`/`needsKeep`/`addList`, що описують прибрану поведінку, видалити разом із функціями, які більше ніхто не кличе.

### Task 6: Хмара — «Тебе додали»

**Files:** Modify `js/cloud.js`, `firestore.rules`, `js/friends.js` (додавання й прибирання друга)

**Interfaces — Produces:** `cloud.follow(uid): Promise<void>` (пише `public/{uid}/followers/{me}` = `{ name, at }`), `cloud.unfollow(uid): Promise<void>`, `cloud.watchFollowers(cb: (map) => void): () => void`.

- [ ] Правила:
```
match /public/{owner}/followers/{follower} {
  allow read: if request.auth != null && (request.auth.uid == owner || request.auth.uid == follower);
  allow create, update: if request.auth != null && request.auth.uid == follower && follower != owner
    && request.resource.data.name is string && request.resource.data.name.size() <= 80
    && request.resource.data.at is number;
  allow delete: if request.auth != null && (request.auth.uid == owner || request.auth.uid == follower);
}
```
- [ ] `friend-add` (замість `friend-keep`): `friends.save(id, { friend: true, hide: false, … })`, кеш `pub`, `cloud.follow(uid)` (помилка лише в консоль). Прибрати з друзів → `cloud.unfollow(uid)`.
- [ ] Перевірка в емуляторі: Богдан додає Алісу → в Аліси в `socialCache.followers` є Богдан; чужий запис записати не можна.

### Task 7: Екран «Люди» і сторінка друга

**Files:** Modify `js/friends.js`, `js/app.js` (маршрут `#/friends/<id>`, заголовок), `js/views.js` (кнопка повернення на сторінці списку), `js/i18n.js`, `styles.css`, `sw.js`

- [ ] `renderFriends`: вкладки `fr-tab` «Люди» (типова) / «Усі оцінки» (наявна таблиця без змін); «Люди» — нумерований список з `peopleView`, групи «Тебе додали» (`Додати`, `Сховати`) і «Оцінили твої списки» (`Додати`). Порожній стан — наявні кроки.
- [ ] `renderFriend(id)` за `#/friends/<id>`: ім'я, підсумок, `friendLists` (посилання `friendLink` / `antiHash`), `sharedTitles` (рядок відкриває мою картку), меню: «Прибрати з друзів», «Видалити її оцінки моїх списків». Невідомий id → назад на `#/friends`.
- [ ] Оверлей «Керувати друзями» і дії `fr-manage`, `fr-follow`, `fr-forget`, `fr-drop-recs` прибрати; `fr-del` / `fr-restore` переїжджають на сторінку друга й у групу прихованих під списком.
- [ ] Кнопка на сторінці списку: «Додати в друзі» / «У друзях» (посилання на сторінку друга).
- [ ] Перевірка в браузері: додати Алісу → рядок у «Люди» → сторінка → список → назад; спільні тайтли збігаються з полицями з `seed.js`.
- [ ] Коміт «Друзі як люди: список друзів, сторінка друга з усіма публічними списками, „Тебе додали“».

## Етап 4. Оцінки друзів у тайтлах

### Task 8: Чиста логіка

**Files:** Modify `js/social.js`; Test `tests/social.test.mjs`

**Interfaces — Produces:**
- `friendFacts({ id, friends, replies, pub }): Array<{ fid, name, s, st, mark: 'rec'|'anti'|'', n, rs, rn }>` — `s`/`st`/`mark`/`n` з публічного запису друга, `rs`/`rn` — його оцінка мого списку; лише друзі (`friend`), у кого є хоч щось; за іменем.
- `friendCounts({ friends, replies, pub }): Map<string, number>` — тайтл → скільки друзів мають факти.

- [ ] Тести: друг з публічним записом; друг лише з відповіддю; «не радить»; не-друг з відповіддю не рахується; id `constructor`.
- [ ] Падають → реалізувати → зелене.

### Task 9: Плитка й картка

**Files:** Modify `js/friends.js` (`friendsBlock`), `js/panel.js` (місце блоку — одразу під «Моя оцінка»), `js/views.js` (`entryCard`), `js/i18n.js`, `styles.css`, `sw.js`

- [ ] `entryCard`: значок `icon('user')` + число з `friendCounts` (обчислюється раз на малювання списку), `title`/`aria-label` — `fr.tile` («Є у друзів: {n}»).
- [ ] Картка: рядок `Друзі (N)  Ім'я 9 · Ім'я 6 · Ім'я —` — кнопка `fr-open` з `aria-expanded`; розгорнуто — рядки з оцінкою, статусом (`dot st-*`), позначкою (`badge rec` / `badge anti`), коментарем, окремо «оцінив твій список: N», коли `rs` відрізняється від `s`. Ім'я — посилання на `#/friends/<id>`. Старий блок унизу прибрати. Той самий блок у перегляді тайтла не з полиці.
- [ ] Перевірка в браузері: у Богдана на плитці Breaking Bad значок «1», у картці — «Аліса 10 · Переглянуто · Радить · „Еталон“».
- [ ] Коміт «Оцінки друзів у тайтлах: значок на плитці, рядок під своєю оцінкою в картці».
