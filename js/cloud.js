// Хмара: вхід через Google і синхронізація у Firestore. Свого сервера
// немає — сторінка говорить із Firebase напряму, а хто що може читати й
// писати, вирішують правила (firestore.rules): кожен — лише своє.
//
//   users/{uid}/entries/{imdbId}  — приватний список людини
//   public/{uid}                  — її рекомендації, читати може будь-хто
import { FIREBASE, GOOGLE_CLIENT_ID, SITE_URL, PERSONAL } from './config.js';
import { store } from './store.js';
import { friends, listdefs, prefs, socialCache, replyMem, outbox } from './synced.js';
import { cleanRecs, listNames } from './logic.js';
import { cleanFollower, cleanReply, returnHash, isUid, replyWrite, publishOpen, colsOf, listVis, pubItem, publishReady, sourceSynced, staleDevice } from './social.js';
import { parseReturn, hasDriveScope, jwtSub, jwtClaim, sameAccount, enabledFor, SCOPE,
  pickMode, legacyOpen, tokenFresh, storedMode, withoutMarker, hasMarker, headerState, MARKER,
  fallbackMode, againPlan, storedMoved, canSaveMode, maySilent, silentMode, signinAfterTry } from './drivesync.js';
import { drive } from './drive.js';
import { t, getLang } from './i18n.js';

const V = '10.14.1', CDN = `https://www.gstatic.com/firebasejs/${V}/`;
const RETURN = 'mws.returnTo', FLAG = 'mws.signedIn', OWNER = 'mws.owner', PUBLISHED = 'mws.published', STATE = 'mws.oauthState';
// Що саме просили в Google (вхід чи тихе поновлення токена Диска) і з яким nonce;
// sub — акаунт Google останнього входу; ASK — «наступний вхід просить і Диск» (?drive=1).
const PENDING = 'mws.oauthPending', GSUB = 'mws.google.sub', ASK = 'mws.askDrive';
// Де живе особисте цієї людини на цьому пристрої: { uid, mode }.
const MODE = 'mws.personal';
// Тихе поновлення токена Диска: час останньої спроби (на пристрої, щоб перезавантаження
// не пробувало знову раніше ніж за 5 хв) і позначка «у цьому запуску вже пробували».
const LAST_TRY = 'mws.drive.lastTry', TRIED = 'mws.drive.tried';

// Тестовий режим: лише на localhost і лише коли його ввімкнули адресою ?emu=<імʼя>.
// Тоді вхід і база — локальний емулятор Firebase (firebase.json у корені), а «Увійти» входить
// вигаданою людиною без Google. На справжньому сайті EMU завжди порожній.
const EMU = (() => {
  const h = location.hostname;
  if (h !== 'localhost' && h !== '127.0.0.1' && !h.endsWith('.localhost')) return '';
  try {
    const q = new URLSearchParams(location.search).get('emu');
    if (q !== null) { if (/^\w{1,20}$/.test(q)) localStorage.setItem('mws.emu', q); else localStorage.removeItem('mws.emu'); }
    return localStorage.getItem('mws.emu') || '';
  } catch { return ''; }
})();

// Перемикачі нової схеми. У тестовому режимі їх можна підмінити без правки
// config.js: localStorage['mws.emu.personal'] = '{"driveFor":"all"}'. Поза EMU не читається.
function personal() {
  if (!EMU) return PERSONAL;
  try {
    const o = JSON.parse(localStorage.getItem('mws.emu.personal'));
    return o && typeof o === 'object' && !Array.isArray(o) ? { ...PERSONAL, ...o } : PERSONAL;
  } catch { return PERSONAL; }
}

// leaving — сторінка вже йде до Google по новий токен: SDK Firebase не вантажимо.
let leaving = false;
let signingIn = false, sdkPromise = null, unsub = null, unsubs = [], pubTimer = null, lastPub = '';
// Які з додаткових сховищ уже отримали перший знімок із сервера (для поточної людини).
let syncedNow = new Set();
const subs = new Set();

export const cloud = {
  available: !!FIREBASE,
  user: null,          // { uid, name, email }
  state: 'off',        // off | connecting | synced | offline | error | paused (Диск чекає токена) | local (лише цей пристрій)
  driveGranted: false, // у цьому сеансі щойно повернулися від Google з токеном Диска
  mode: '',            // '' | legacy (Firestore) | drive (Диск) | local (лише пристрій) — де живе особисте
  drive: drive.state,  // стан звірки з Диском (для меню)
  moved: false,        // інший пристрій переніс особисте на Диск, а цей чекає на дозвіл
  moveFailed: false,   // перенесення не вдалось — у меню кнопка повторити
  onChange(fn) { subs.add(fn); },
  // Чи джерело особистого вже віддало свій стан сховища ('friends' | 'listdefs' | 'prefs');
  // без входу — false; у legacy — перший знімок Firestore, у drive — Диска, у local — одразу так.
  // У local із moved (дані вже на Диску, а тут дозволу ще немає) — false: джерело — Диск.
  synced: name => sourceSynced({ signedIn: !!cloud.user, mode: cloud.mode, moved: cloud.moved,
    driveHas: drive.synced(name), legacyHas: syncedNow.has(name) }),
  // Застарілий пристрій (local, а дані вже на Диску) або, кому ввімкнено нову схему, режим
  // ще не вибрано: записи в друзів і добірки заборонені.
  stale: () => {
    const P = personal(), uid = cloud.user?.uid;
    return staleDevice({ signedIn: !!uid, mode: cloud.mode, moved: cloud.moved, enabled: !!uid && !P.rollback && enabledFor(P, uid) });
  },
  connectDrive: () => signIn({ drive: true }),
  // Чи людина зараз чимось зайнята (відкрите вікно, меню, поле вводу) — тоді
  // автоматичний тихий перехід не йде. Функцію дає app.js: про інтерфейс cloud.js не знає.
  busy: () => false,
  // Перемикачі нової схеми для меню й вікна-пояснення (лише читання). offer — схема може
  // стосуватись і того, хто ще не ввійшов ('all' або ?drive=1), і не повернута назад;
  // enabled — увімкнена тому, хто ввійшов, і не повернута назад; until — дата вимкнення
  // старого режиму ('' — немає).
  scheme() {
    const P = personal();
    let ask = false;
    try { ask = sessionStorage.getItem(ASK) === '1'; } catch { /* нічого */ }
    return { offer: !P.rollback && (P.driveFor === 'all' || ask), enabled: !!cloud.user && !P.rollback && enabledFor(P, cloud.user.uid), until: String(P.legacyUntil || '') };
  },
  init, signIn, refreshDrive, signOut, loadPublic, publishNow, setName,
  sendReply, loadReply, loadReplies, watchReplies, deleteReply,
  follow, unfollow, watchFollowers,
};

function set(state) { cloud.state = state; subs.forEach(fn => fn()); }

// SDK важить чимало, тож вантажимо його лише тим, кому він потрібен:
// хто входив раніше, хто тисне «Увійти», хто відкрив чужі рекомендації.
function sdk() {
  if (!FIREBASE) return Promise.reject(new Error(t('err.nocloud')));
  sdkPromise ??= Promise.all([
    import(CDN + 'firebase-app.js'),
    import(CDN + 'firebase-auth.js'),
    import(CDN + 'firebase-firestore.js'),
  ]).then(([a, au, fs]) => {
    const app = a.initializeApp(FIREBASE);
    const ctx = { au, fs, auth: au.getAuth(app), db: fs.getFirestore(app) };
    if (EMU) {
      au.connectAuthEmulator(ctx.auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      fs.connectFirestoreEmulator(ctx.db, '127.0.0.1', 8080);
    }
    au.onAuthStateChanged(ctx.auth, u => onUser(ctx, u));
    return ctx;
  });
  sdkPromise.catch(() => { sdkPromise = null; });
  return sdkPromise;
}

// Вхід — звичайним переходом сторінки до Google і назад, без спливних
// вікон: їх блокують телефони й застосунки з головного екрана, а
// вбудований у Firebase «redirect» не працює, коли сайт і вікно входу
// живуть на різних доменах. Google повертає підписаний id_token у хвості
// адреси; його й віддаємо Firebase. Якщо просили й Диск — там же токен Диска.
function takeReturn() {
  const r = parseReturn(location.hash);
  if (!r) return null;
  // Токену в адресі не місце; натомість повертаємо адресу списку, з якого
  // людина натиснула «Увійти» (вона лежала у сховищі, тож перевіряємо ще раз).
  let back = '';
  try { back = returnHash(localStorage.getItem(RETURN)); localStorage.removeItem(RETURN); } catch { /* нічого */ }
  history.replaceState(null, '', location.pathname + location.search + back);
  // state — наш одноразовий квиток: чужий токен, підсунутий посиланням, не пройде.
  // Лежить і в сховищі, і в cookie: встановлений на телефон застосунок
  // відкриває вхід в окремій вкладці, і одне з двох може туди не доїхати.
  const expected = new Set();
  try { expected.add(localStorage.getItem(STATE)); localStorage.removeItem(STATE); } catch { /* нічого */ }
  expected.add(document.cookie.match(/(?:^|; )mws_state=([0-9a-f]{32})/)?.[1]);
  document.cookie = 'mws_state=; Max-Age=0; Path=/; Secure; SameSite=Lax';
  expected.delete(null); expected.delete(undefined); expected.delete('');
  // Запис про те, що просили. Його може не бути (вхід почала стара версія сайта
  // або вкладка без нашого сховища) — тоді це звичайний вхід, а токен Диска не беремо.
  let pending = null;
  try { pending = JSON.parse(localStorage.getItem(PENDING)); localStorage.removeItem(PENDING); } catch { /* нічого */ }
  if (!pending || (pending.kind !== 'login' && pending.kind !== 'silent') || typeof pending.nonce !== 'string') pending = null;
  // Чужий state чи nonce: для входу — помилка, як і раніше; тихе повернення
  // лишається тихим (людина нічого не робила) і закінчиться «потрібен вхід».
  const bad = pending?.kind === 'silent' ? { kind: 'silent', error: 'state' } : { error: 'state' };
  if (!expected.has(r.state)) return bad;
  // nonce усередині підписаного id_token має бути тим, що ми самі послали.
  if (pending && r.idToken && jwtClaim(r.idToken, 'nonce') !== pending.nonce) return bad;
  const kind = pending?.kind || 'login';
  if (!r.idToken) return { kind, error: r.error || 'unknown' };
  // Токен Диска — лише коли людина справді дала доступ до теки (галочку могли зняти),
  // а з тихого повернення — лише для того самого акаунта Google, що ввійшов.
  const sub = jwtSub(r.idToken);
  let access = null;
  if (pending && r.accessToken && hasDriveScope(r.scopes) && (kind === 'login' || sameAccount(savedSub(), r.idToken)))
    access = { token: r.accessToken, exp: Date.now() + r.expiresIn * 1000, sub };
  return kind === 'silent' ? { kind, access } : { kind, token: r.idToken, sub, access };
}

const savedSub = () => { try { return localStorage.getItem(GSUB) || ''; } catch { return ''; } };
// Вхід удався: запамʼятати акаунт Google і, якщо дали, токен Диска.
function keepGoogle(sub, access) {
  try { if (sub) localStorage.setItem(GSUB, sub); } catch { /* нічого */ }
  if (access) { drive.setToken(access); cloud.driveGranted = true; }
}
// Позначки тестового режиму: ?nodrive=1 — галочку Диска не поставили, ?silentfail=1 —
// Google вимагає участі людини в тихому переході; =0 знімає.
const emuFlag = name => { try { return localStorage.getItem('mws.emu.' + name) === '1'; } catch { return false; } };

function init() {
  // Звірка з Диском працює з тими самими сховищами, що й синхронізація з Firestore.
  const stores = { entries: store, friends, listdefs, prefs };
  drive.configure(EMU ? { base: location.origin + '/__drive', stores } : { stores });
  // Страховка в самих сховищах друзів і добірок: на застарілому пристрої (cloud.stale())
  // місцевий запис не проходить (дії людини перевіряють це й самі, з поясненням).
  for (const s of [friends, listdefs]) s.setGuard(() => !cloud.stale());
  if (!FIREBASE) return;
  try {
    const q = new URLSearchParams(location.search);
    // Етап 0: до входу uid невідомий, тож власник просить Диск посиланням ?drive=1.
    if (q.get('drive') === '1') sessionStorage.setItem(ASK, '1');
    else if (q.get('drive') === '0') sessionStorage.removeItem(ASK);
    if (EMU) for (const f of ['nodrive', 'silentfail']) {
      if (q.get(f) === '1') localStorage.setItem('mws.emu.' + f, '1');
      else if (q.get(f) === '0') localStorage.removeItem('mws.emu.' + f);
    }
  } catch { /* нічого */ }
  const back = takeReturn();
  let was = false;
  try { was = !!localStorage.getItem(FLAG); } catch { /* нічого */ }
  guest = !was;
  if (back?.token) {
    cloud.justSignedIn = true;
    set('connecting');
    signingIn = true;
    // Акаунт і токен Диска — ще до входу у Firebase: onUser може спрацювати
    // раніше за продовження цього ланцюжка, а йому вже треба бачити токен.
    keepGoogle(back.sub, back.access);
    sdk().then(c => c.au.signInWithCredential(c.auth, c.au.GoogleAuthProvider.credential(back.token)))
      .catch(e => {
        console.warn('вхід', e); cloud.lastError = e?.code || 'sign-in'; signingIn = false;
        // без входу токен Диска марний
        if (back.access) { drive.setToken(null); cloud.driveGranted = false; }
        set('error');
      });
  } else if (back?.kind === 'silent') {
    // Тихе поновлення: у Firebase нічого не віддаємо й «увійшли» не вітаємо;
    // відмова Google, чужий акаунт чи знята галочка — це «Диск: потрібен вхід»,
    // а не помилка входу.
    // Вдалось — позначку спроби знімаємо, щоб за годину можна було поновити знову;
    // ні — лишаємо (і ставимо, якщо її не було): до кінця запуску сам більше не пробує.
    if (back.access) { drive.setToken(back.access); cloud.driveGranted = true; sessionDel(TRIED); }
    else { drive.setSignin(); sessionSet(TRIED); }
  } else if (back?.error && back.error !== 'access_denied') {
    cloud.lastError = back.error;
  }
  // Запуск із мертвим токеном у режимі drive: тихий перехід ще до SDK Firebase —
  // сторінка однаково перезавантажиться. Сторінка, що сама є поверненням від Google, не йде
  // нікуди: так не буде петлі переходів.
  if (!back) refreshDrive({ auto: true });
  if (was && !back?.token) { set('connecting'); if (!leaving) sdk().catch(() => set('offline')); }
  // Особисте пише у Firestore лише legacy; на Диск його несе drive.js. Публікація — у всіх режимах.
  store.onLocal((entry, what) => {
    if (!cloud.user) return;
    if (cloud.mode === 'legacy') { if (what === 'meta') pushMeta(entry); else push(entry); }
    schedulePublish();
  });
  for (const [name, s] of SYNCED) s.onLocal(rec => { if (cloud.user && cloud.mode === 'legacy') pushRec(name, rec); });
  // Шапка в режимі drive показує стан Диска; перший успішний обхід — як перший
  // серверний знімок у legacy: тепер відомо, що особисте, тож можна публікувати.
  drive.onState(s => {
    cloud.drive = s;
    // Диск відповів — токен живий: позначка «вже пробували» не має завадити наступному поновленню.
    if (s === 'ok') sessionDel(TRIED);
    if (cloud.mode !== 'drive') return subs.forEach(fn => fn());
    if (s === 'ok') schedulePublish();
    set(headerState(s));
  });
  // «open» живе в публічному документі: перевидаємо і коли перемикач приїхав з
  // іншого пристрою (однаковий вміст schedulePublish удруге не пише).
  prefs.onChange(() => { if (cloud.user) schedulePublish(); });
  // Ключі добірок теж у публічному документі: новий ключ чи нова назва мають туди доїхати.
  listdefs.onChange(() => { if (cloud.user) schedulePublish(); });
  // Увійти могли в іншій вкладці (так буває в застосунку з головного
  // екрана): повернувшись сюди, підхоплюємо вже наявний вхід.
  const wake = () => {
    let was2 = false;
    try { was2 = !!localStorage.getItem(FLAG); } catch { /* нічого */ }
    if (was2 && !cloud.user && !sdkPromise && !leaving) { set('connecting'); sdk().catch(() => set('offline')); }
  };
  wakeFn = wake;
  addEventListener('storage', e => { if (e.key === FLAG) wake(); });
  // Вкладка знову на екрані. Перехід почали, а сторінка тут — вона лишилась (stayed).
  // Інакше: токен, який тим часом привезла інша вкладка, — звірці; якщо ж токен мертвий
  // і людина нічим не зайнята — тихий перехід (тут лише мертвий: запас 0, не 10 хв).
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (leaving) return stayed();
    pickToken();
    refreshDrive({ auto: true, margin: 0 });
    wake();
  });
  // Сторінку повернули з кешу «назад» (людина не дочекалась Google) — вона знову жива.
  addEventListener('pageshow', e => { if (e.persisted) stayed(); wake(); });
  // У drive стан веде Диск, у local він незмінний.
  const own = () => cloud.user && cloud.mode !== 'drive' && cloud.mode !== 'local';
  addEventListener('online', () => own() && set('synced'));
  addEventListener('offline', () => own() && set('offline'));
}

const ref = (c, id) => c.fs.doc(c.db, 'users', cloud.user.uid, 'entries', id);
const plain = x => JSON.parse(JSON.stringify(x));

async function push(entry) {
  const my = userGen;
  try { const c = await sdk(); await c.fs.setDoc(ref(c, entry.id), plain(entry)); }
  catch (e) {
    console.warn('не записалось у хмару', e);
    // Шапку чіпаємо, лише поки той самий вхід і досі legacy: інакше стан веде Диск чи local.
    if (my === userGen && cloud.mode === 'legacy') set('error');
  }
}
// друзі, фільтри добірок і налаштування — колекції поруч з entries
const SYNCED = [['friends', friends], ['listdefs', listdefs], ['prefs', prefs]];
// Невдалий запис лише в журнал, як і помилка читання цих сховищ: код може
// з'явитися раніше за нові правила Firestore, і це не привід гасити всю хмару.
async function pushRec(name, rec) {
  try { const c = await sdk(); await c.fs.setDoc(c.fs.doc(c.db, 'users', cloud.user.uid, name, rec.id), plain(rec)); }
  catch (e) { console.warn('не записалось у хмару', name, e); }
}
async function pushMeta(entry) {
  try {
    const c = await sdk();
    await c.fs.updateDoc(ref(c, entry.id), plain({ meta: entry.meta, metaAt: entry.metaAt }));
  } catch { /* запису в хмарі ще немає — приїде повним записом */ }
}

function onUser(c, u) {
  const my = ++userGen;
  cloud.mode = ''; cloud.moved = false; cloud.moveFailed = false;
  stopPersonal();
  syncedNow = new Set();   // нова людина — чекаємо її перших знімків наново
  if (!u) {
    // Поки токен від Google ще обмінюється на вхід, Firebase встигає
    // сказати «нікого немає» — це не привід показувати «Увійти».
    if (signingIn) return;
    cloud.user = null; guest = true;
    try { localStorage.removeItem(FLAG); } catch { /* нічого */ }
    return set('off');
  }
  signingIn = false;
  // Вхід із гостя: неторканий приклад («Показати на прикладі») в акаунт не несемо.
  // Приклад, доданий уже з входом, лишається: у наступних запусках guest — false.
  if (guest) { guest = false; cloud.demoSkipped = store.dropDemo(); }
  cloud.user = { uid: u.uid, name: u.displayName || '', email: u.email || '' };
  // Чий список лежить на пристрої. Накопичене без входу віддаємо першому,
  // хто ввійде; а от список іншого акаунта чужому не дістається — його
  // прибираємо (він і так цілий у хмарі власника).
  let owner = '';
  try { owner = localStorage.getItem(OWNER) || ''; } catch { /* нічого */ }
  if (owner && owner !== u.uid) {
    store.clear();
    store.setSetting('name', '');   // підпис рекомендацій теж був чужий
    SYNCED.forEach(([, s]) => s.clear());
    socialCache.clear();   // відповіді й рекомендації друзів теж чужі
    replyMem.clear();
    outbox.clear();        // і ще не надіслані оцінки попередньої людини
    try { localStorage.removeItem(PUBLISHED); localStorage.removeItem(MODE); } catch { /* нічого */ }
    // Стан звірки з Диском теж чужий. Токен лишаємо, лише якщо його щойно видали
    // саме цьому акаунту Google (вхід із дозволом на пристрої, де раніше був інший).
    const tok = drive.token();
    drive.forget();
    if (tok?.sub && tok.sub === googleSub(u)) drive.setToken(tok);
  }
  lastPub = '';
  try { localStorage.setItem(OWNER, u.uid); localStorage.setItem(FLAG, '1'); } catch { /* нічого */ }
  set('connecting');
  choose(c, u, my);
}

// ── режими особистого ──────────────────────────────────────────────
let guest = true;   // ця вкладка ще не бачила входу: на початку — за позначкою FLAG, далі — після виходу
let userGen = 0;   // росте на кожен onUser: продовження старого виклику вже нічого не чіпає
// sub акаунта Google, яким увійшли у Firebase (для перевірки, чий токен Диска).
const googleSub = u => u?.providerData?.find(p => p?.providerId === 'google.com')?.uid || '';
const readRec = () => { try { return JSON.parse(localStorage.getItem(MODE)); } catch { return null; } };
const readMode = uid => storedMode(readRec(), uid);
const readMoved = uid => storedMoved(readRec(), uid);
// localStorage спільний для вкладок: local поверх уже збереженого drive не пишемо.
// moved зберігається разом із local: інакше запуск без мережі забув би, що дані вже на Диску.
const saveMode = (uid, mode, moved = false) => {
  if (!canSaveMode(readMode(uid), mode)) return;
  try { localStorage.setItem(MODE, JSON.stringify({ uid, mode, moved: mode === 'local' && !!moved })); } catch { /* нічого */ }
};
const PERSONAL_COLS = ['entries', ...SYNCED.map(([n]) => n)];
const storeOf = name => (name === 'entries' ? store : SYNCED.find(([n]) => n === name)[1]);
// Знімок колекції → записи; із prefs позначку переходу відкидаємо.
const recsOf = (name, snap) => {
  const recs = snap.docs.map(d => d.data());
  return name === 'prefs' ? withoutMarker(recs) : recs;
};

// Зняти все, що синхронізує особисте: підписки Firestore і звірку з Диском.
function stopPersonal() {
  unsub?.(); unsub = null;
  unsubs.forEach(f => f()); unsubs = [];
  drive.stop();
}

// Вибір режиму після входу. Для того, кому нову схему не ввімкнено (і при
// аварійному поверненні), — одразу нинішній код без жодного нового запиту.
async function choose(c, u, my, again = false) {
  const live = () => my === userGen && cloud.user?.uid === u.uid;
  const P = personal(), now = Date.now();
  const enabled = enabledFor(P, u.uid);
  if (P.rollback || !enabled) return startLegacy(c, u, false);
  const stored = readMode(u.uid);
  const hasToken = tokenFresh(drive.token(), now, 0);
  let marker = false, firestoreHasData = false;
  if (stored !== 'drive' && !hasToken) {
    // Лише з сервера: кеш Firestore не доводить ні позначки, ні її відсутності.
    try {
      const [pr, en] = await Promise.all([
        c.fs.getDocsFromServer(c.fs.collection(c.db, 'users', u.uid, 'prefs')),
        c.fs.getDocsFromServer(c.fs.query(c.fs.collection(c.db, 'users', u.uid, 'entries'), c.fs.limit(1))),
      ]);
      if (!live()) return;
      marker = hasMarker(pr.docs.map(d => d.data()));
      firestoreHasData = !pr.empty || !en.empty;
    } catch (e) {
      if (!live()) return;
      console.warn('режим', e);
      // Без мережі режим не міняємо: збережений або legacy (після дати вимкнення — local,
      // не записуючи); ще раз — коли мережа зʼявиться.
      if (!again) addEventListener('online', () => { if (live()) choose(c, u, my, true); }, { once: true });
      if (again) return;
      const fb = fallbackMode({ stored, moved: readMoved(u.uid), known: null, legacyOpen: legacyOpen(P, now) });
      return fb.mode === 'local' ? startLocal(u, fb.moved, fb.save) : startLegacy(c, u, true);
    }
  }
  const mode = pickMode({ rollback: false, enabled, legacyOpen: legacyOpen(P, now), stored, hasToken, firestoreHasData, marker });
  if (again) {
    // Повтор після мережі: режим той самий — нічого не перезапускаємо; лише в local
    // moved стає таким, як щойно сказав сервер (startLocal зберігає його й сповіщає).
    const plan = againPlan({ mode, current: cloud.mode, moved: cloud.moved, marker });
    if (plan === 'keep') return;
    if (plan === 'mark') return startLocal(u, marker);
    cloud.mode = ''; stopPersonal(); syncedNow = new Set();
  }
  if (mode === 'drive') return startDrive(c, u, my);
  if (mode === 'migrate') return migrate(c, u, my, { legacyOpen: legacyOpen(P, now), stored, moved: readMoved(u.uid) });
  if (mode === 'local') return startLocal(u, marker);
  saveMode(u.uid, 'legacy');
  startLegacy(c, u, true);
}

function startLocal(u, moved, save = true) {
  cloud.mode = 'local'; cloud.moved = !!moved;
  if (save) saveMode(u.uid, 'local', moved);
  set('local');
  // Стан особистого відомий одразу — він увесь на пристрої. Крім moved: тоді джерело —
  // Диск, cloud.synced(...) — false, і publishNow сам відмовиться (publishReady); так само
  // відмовиться й таймер, узведений ще в legacy, якщо він спрацює вже після переходу сюди.
  schedulePublish();
}

function startDrive(c, u, my) {
  cloud.mode = 'drive';
  saveMode(u.uid, 'drive');
  // Без живого токена drive сам стане на паузу; cloud.synced чекатиме Диска. Якщо ж
  // тиха спроба цього запуску вже не вдалась — не пауза, а «потрібен вхід» (stopPersonal
  // в onUser скинув стан звірки, тож ставимо його знову; цикл drive його збереже).
  if (signinAfterTry(sessionGet(TRIED), drive.token(), Date.now())) drive.setSignin();
  set(headerState(drive.state));
  drive.start(u.uid).catch(e => console.warn('диск', e));
  if (personal().tail) tail(c, u, my);
}

// Хвіст перехідного періоду: раз на запуск дочитати з Firestore, що могла
// записати туди стара версія сайта на іншому пристрої. Звірку не затримує.
async function tail(c, u, my) {
  for (const name of PERSONAL_COLS) {
    try {
      const snap = await c.fs.getDocsFromServer(c.fs.collection(c.db, 'users', u.uid, name));
      if (my !== userGen || cloud.user?.uid !== u.uid) return;
      // Свіжіше з Firestore має доїхати й на Диск, навіть якщо перший обхід уже минув.
      if (storeOf(name).applyRemote(recsOf(name, snap))) drive.touch(name);
    } catch (e) { console.warn('хвіст', name, e); }
  }
}

// Перенесення з Firestore на Диск. Дані у Firestore не змінюються (крім позначки),
// сховища пристрою не очищаються: applyRemote лишає свіжіший бік.
async function migrate(c, u, my, ctx) {
  const live = () => my === userGen && cloud.user?.uid === u.uid;
  cloud.moveFailed = false;
  let known = null;   // що є у Firestore — відомо лише після кроку 1
  try {
    // 1. Усе особисте з Firestore — у сховища пристрою.
    const snaps = await Promise.all(PERSONAL_COLS.map(name => c.fs.getDocsFromServer(c.fs.collection(c.db, 'users', u.uid, name))));
    if (!live()) return;
    const recs = PERSONAL_COLS.map((name, i) => recsOf(name, snaps[i]));
    known = {
      firestoreHasData: recs.some(r => r.length > 0),   // позначка даними не рахується
      marker: hasMarker(snaps[PERSONAL_COLS.indexOf('prefs')].docs.map(d => d.data())),
    };
    PERSONAL_COLS.forEach((name, i) => storeOf(name).applyRemote(recs[i]));
    // 2. Звірка з Диском: файли могли вже створити з іншого пристрою. Перший обхід
    // сеансу завантажує кожен файл, зливає й пише все, чого на Диску бракує, — окремий
    // syncNow тут не потрібен; добирає залишки повтор у кроці 3.
    const first = await drive.start(u.uid);
    if (!live()) return;
    if (!first) throw new Error('звірка');
    // 3. Перевірка: кожен запис пристрою вже на Диску; до трьох спроб.
    let ok = false;
    for (let i = 0; i < 3 && !ok; i++) {
      ok = await drive.verify();
      if (!live()) return;
      if (!ok && i < 2) { await drive.syncNow(); if (!live()) return; }
    }
    if (!ok) throw new Error('перевірка');
  } catch (e) {
    if (!live()) return;
    // Лишаємось там, де були; помилкою входу це не є.
    console.warn('перенесення', e);
    drive.stop();
    cloud.moveFailed = true;
    // Збережений режим не міняємо; без нього — що скаже pickMode за справжнім станом
    // Firestore, а коли й він невідомий (крок 1 не вдався) — legacy (або local після
    // дати вимкнення), не записуючи.
    // Позначка переходу вже відома (дані перенесено з іншого пристрою) — не в legacy:
    // його перший знімок віддав би у Firestore свіжіше з пристрою, зокрема щойно злите з Диска.
    if (known?.marker) return startLocal(u, true);
    const fb = fallbackMode({ stored: ctx.stored, moved: ctx.moved, known, legacyOpen: ctx.legacyOpen });
    if (fb.mode === 'local') return startLocal(u, fb.moved, fb.save);
    if (fb.mode === 'drive') return startDrive(c, u, my);   // сюди не доходить: migrate лише без збереженого drive
    if (fb.save) saveMode(u.uid, 'legacy');
    return startLegacy(c, u, true);
  }
  // Режим — раніше за позначку: сусідня вкладка, що побачить позначку, має застати drive.
  cloud.mode = 'drive'; cloud.moved = false;
  saveMode(u.uid, 'drive');
  // 4. Позначка для інших пристроїв — «як вийде», і лише доки legacy ще живий.
  if (ctx.legacyOpen) {
    c.fs.setDoc(c.fs.doc(c.db, 'users', u.uid, 'prefs', MARKER), { id: MARKER, mode: 'drive', updated: Date.now() })
      .catch(e => console.warn('позначка', e));
  }
  set(headerState(drive.state));
  schedulePublish();
}

// legacy — нинішня синхронізація особистого з Firestore. watch — стежити за
// позначкою переходу (лише коли нову схему людині ввімкнено).
function startLegacy(c, u, watch) {
  cloud.mode = 'legacy';
  const done = syncedNow = new Set();
  let first = true;
  unsub = c.fs.onSnapshot(c.fs.collection(c.db, 'users', u.uid, 'entries'), snap => {
    const incoming = [];
    snap.docChanges().forEach(ch => { if (ch.type !== 'removed') incoming.push(ch.doc.data()); });
    // зміна приїхала з іншого пристрою — рекомендації могли змінитись теж
    if (store.applyRemote(incoming) && !first) schedulePublish();
    if (first) {
      // Перша зустріч: усе, що на пристрої свіжіше або чого в хмарі
      // немає (накопичене без входу чи без мережі), віддаємо нагору.
      first = false;
      const remote = new Map(snap.docs.map(d => [d.id, d.data()]));
      for (const e of store.raw()) {
        const r = remote.get(e.id);
        if (!r || (e.updated || 0) > (r.updated || 0)) push(e);
        else if (!e.deleted && (e.metaAt || 0) > (r.metaAt || 0)) pushMeta(e);
      }
      schedulePublish();
    }
    set(navigator.onLine === false ? 'offline' : 'synced');
  }, err => { console.warn('синхронізація', err); set('error'); });
  // ті самі правила для друзів, фільтрів добірок і налаштувань
  // Зміни метаданих слухаємо, щоб побачити перехід «з кешу → із сервера», навіть
  // коли самі документи не змінились (docChanges() таких змін не віддає).
  for (const [name, s] of SYNCED) {
    unsubs.push(c.fs.onSnapshot(c.fs.collection(c.db, 'users', u.uid, name), { includeMetadataChanges: true }, snap => {
      const incoming = [];
      snap.docChanges().forEach(ch => { if (ch.type !== 'removed') incoming.push(ch.doc.data()); });
      s.applyRemote(name === 'prefs' ? withoutMarker(incoming) : incoming);
      // Інший пристрій переніс особисте на Диск: сюди більше не пишемо, чекаємо дозволу.
      if (watch && name === 'prefs' && !personal().rollback && hasMarker(snap.docs.map(d => d.data()))) {
        stopPersonal();
        // Перенесла сусідня вкладка цього ж пристрою (режим і токен у спільному
        // localStorage) — ця теж іде на Диск; інакше чекаємо дозволу тут.
        if (readMode(u.uid) === 'drive') return startDrive(c, u, userGen);
        return startLocal(u, true);
      }
      // Знімок із кешу (без мережі він порожній) станом хмари не вважаємо: і
      // віддавати своє нагору, і дозволяти записи можна лише після серверного.
      if (snap.metadata.fromCache || done.has(name)) return;
      const remote = new Map(snap.docs.map(d => [d.id, d.data()]));
      for (const e of s.raw()) {
        const r = remote.get(e.id);
        if (!r || (e.updated || 0) > (r.updated || 0)) pushRec(name, e);
      }
      done.add(name);
      // Локальне могло збігтися з хмарою (onChange мовчить) — а доти список ішов закритим.
      if (name === 'prefs' || name === 'listdefs') schedulePublish();
      subs.forEach(fn => fn());   // стан той самий, але cloud.synced(name) тепер true
    }, err => console.warn('синхронізація', name, err)));
  }
}

// drive: true — разом із входом просити доступ до теки застосунку на Диску;
// silent: true — тихо (без екрана Google) поновити токен Диска тому, хто ввійшов.
// Без явного drive Диск просимо лише тим, кому його ввімкнено, або за ?drive=1.
// Для тихого: true — сторінка вже йде геть (до Google або перезавантаження в EMU).
function signIn({ drive: wantDrive, silent = false } = {}) {
  let ask = false;
  try { ask = sessionStorage.getItem(ASK) === '1'; } catch { /* нічого */ }
  const withDrive = silent || (wantDrive ?? (ask || enabledFor(personal(), cloud.user?.uid)));
  const hint = savedSub();
  // Тихо можна лише за відомим акаунтом: після «Вийти» підказки немає, і до Google не йдемо.
  if (silent && !hint) { drive.setSignin(); return false; }
  if (withDrive && !silent) { try { sessionStorage.removeItem(ASK); } catch { /* нічого */ } }
  if (EMU) {
    const sub = 'emu-' + EMU, emuToken = () => ({ token: 'emu-' + EMU, exp: Date.now() + 3600000, sub });
    if (silent) {
      // Тихий перехід тут — перезавантаження сторінки з новим токеном на годину.
      if (emuFlag('silentfail') || hint !== sub) { drive.setSignin(); return false; }
      if (!emuFlag('nodrive')) drive.setToken(emuToken());
      location.reload();
      return true;
    }
    // емулятор приймає непідписаний «токен Google» — звичайний JSON з ідентифікатором
    const token = JSON.stringify({ sub, email: EMU + '@example.test', email_verified: true, name: EMU });
    const access = withDrive && !emuFlag('nodrive') ? emuToken() : null;
    // Уже ввійшли (кнопка «Підключити Диск»): справжній сайт іде до Google й назад,
    // тобто сторінка завантажується наново й режим вибирається знову — тут так само.
    if (cloud.user) { keepGoogle(sub, access); location.reload(); return; }
    cloud.justSignedIn = true; signingIn = true; set('connecting');
    keepGoogle(sub, access);
    sdk().then(c => c.au.signInWithCredential(c.auth, c.au.GoogleAuthProvider.credential(token)))
      .catch(e => {
        console.warn('вхід', e); cloud.lastError = e?.code || 'sign-in'; signingIn = false;
        if (access) { drive.setToken(null); cloud.driveGranted = false; }
        set('error');
      });
    return;
  }
  const rnd = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  const state = rnd(), nonce = rnd();
  try {
    localStorage.setItem(STATE, state);
    localStorage.setItem(PENDING, JSON.stringify({ kind: silent ? 'silent' : 'login', nonce }));
  } catch { throw new Error(t('err.private')); }
  try { localStorage.setItem(RETURN, returnHash(location.hash)); } catch { /* нічого */ }
  document.cookie = `mws_state=${state}; Max-Age=900; Path=/; Secure; SameSite=Lax`;
  const q = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: location.origin === new URL(SITE_URL).origin ? SITE_URL : location.origin + location.pathname,
    response_type: withDrive ? 'id_token token' : 'id_token',
    scope: withDrive ? 'openid email profile ' + SCOPE : 'openid email profile',
    nonce,
    state,
    prompt: silent ? 'none' : 'select_account',
  });
  if (withDrive) q.set('include_granted_scopes', 'true');
  if (silent) q.set('login_hint', hint);
  location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + q);
  return true;
}

const sessionGet = key => { try { return !!sessionStorage.getItem(key); } catch { return false; } };
const sessionSet = key => { try { sessionStorage.setItem(key, '1'); } catch { /* нічого */ } };
const sessionDel = key => { try { sessionStorage.removeItem(key); } catch { /* нічого */ } };

// Усе, що потрібно maySilent, зі сховищ і стану сеансу. До SDK Firebase людини ще
// немає: тоді вхід — за міткою входу, uid — власник пристрою, режим — збережений.
function silentCtx(now) {
  const P = personal();
  let flag = false, owner = '', lastTry = 0;
  try {
    flag = !!localStorage.getItem(FLAG);
    owner = localStorage.getItem(OWNER) || '';
    lastTry = Number(localStorage.getItem(LAST_TRY)) || 0;
  } catch { /* нічого */ }
  const uid = cloud.user?.uid || owner;
  const mode = silentMode({ mode: cloud.mode, rollback: !!P.rollback, enabled: !!uid && enabledFor(P, uid), stored: uid ? readMode(uid) : '' });
  let busy = false;
  try { busy = !!cloud.busy(); } catch { /* нічого */ }
  return { signedIn: !!cloud.user || flag, online: navigator.onLine !== false, mode, tok: drive.token(), now,
    lastTry, triedThisLaunch: sessionGet(TRIED), busy };
}

// Токен Диска, який поклала в спільне сховище інша вкладка (застосунок із головного
// екрана відкриває Google окремою вкладкою), — віддати звірці, якщо вона стоїть без нього.
function pickToken() {
  if (cloud.mode !== 'drive' || (drive.state !== 'paused' && drive.state !== 'signin')) return;
  const tok = drive.token();
  if (tokenFresh(tok, Date.now(), 0)) drive.setToken(tok);
}

// Перехід почали, а сторінка так і не пішла (Google відкрився в іншій вкладці, перехід
// скасували): сторінка знову жива. Повторної спроби не буде — позначки вже стоять.
// Новий токен з іншої вкладки підхоплюємо; без нього — «потрібен вхід», а не тиха пауза.
let leaveTimer = null, wakeFn = null;
const LEAVE_WAIT = 15000;
function stayed() {
  if (!leaving) return;
  leaving = false;
  clearTimeout(leaveTimer); leaveTimer = null;
  if (cloud.mode === 'drive') {
    pickToken();
    if (signinAfterTry(sessionGet(TRIED), drive.token(), Date.now())) drive.setSignin();
  }
  // Ще не ввійшли у Firebase (перехід був на старті) — вантажимо SDK; режим drive
  // тоді вибере startDrive, і він так само поставить «потрібен вхід», якщо токена немає.
  wakeFn?.();
}

// Тихо (без екрана Google, prompt=none) поновити токен Диска. За дотиком («Оновити»
// у меню) — одразу, без обмеження 5 хв і позначки запуску; auto — лише коли дозволяє
// maySilent. margin — запас до кінця дії токена для auto: типово 10 хв (запуск), 0 —
// повернення вкладки (лише мертвий токен). Без мережі — ніколи. true — сторінка вже йде геть.
function refreshDrive({ auto = false, margin = 600000 } = {}) {
  if (leaving) return true;
  if (navigator.onLine === false) return false;
  const now = Date.now();
  if (auto && !maySilent({ ...silentCtx(now), margin })) return false;
  // Позначки — до переходу: невдале повернення лишить «потрібен вхід» і не пробуватиме
  // знову в цьому запуску, а перезавантаження — раніше ніж за 5 хв. Не вдалось їх
  // записати — автоматично не йдемо зовсім: інакше кожен запуск ішов би по колу.
  try {
    localStorage.setItem(LAST_TRY, String(now));
    sessionStorage.setItem(TRIED, '1');
  } catch {
    if (auto) return false;
  }
  try {
    leaving = signIn({ drive: true, silent: true }) === true;
  } catch (e) {
    // Тут signIn падає лише тоді, коли сховище недоступне; за дотиком скажемо про це.
    if (!auto) throw e;
    console.warn('тихий вхід', e);
  }
  // Якщо сторінка за цей час не пішла — вона лишилась (див. stayed).
  if (leaving) { clearTimeout(leaveTimer); leaveTimer = setTimeout(stayed, LEAVE_WAIT); }
  return leaving;
}
async function signOut() {
  try {
    const c = await sdk();
    await c.au.signOut(c.auth);
  } finally {
    // Токен Диска, стан звірки й підказка акаунта йдуть разом із входом — навіть
    // якщо Firebase не вийшов. Квиток state теж: тихий перехід, що зараз летить в
    // іншій вкладці, не має повернутися повним входом. Режим (mws.personal)
    // лишається: без мітки входу все одно нічого не запуститься.
    drive.forget();
    try { localStorage.removeItem(GSUB); localStorage.removeItem(PENDING); localStorage.removeItem(STATE); } catch { /* нічого */ }
    // І позначки тихих спроб: після виходу вони нічого не значать.
    try { localStorage.removeItem(LAST_TRY); } catch { /* нічого */ }
    sessionDel(TRIED);
    document.cookie = 'mws_state=; Max-Age=0; Path=/; Secure; SameSite=Lax';
  }
}

// Ім'я людини: на пристрої (працює й без мережі) і в акаунті (prefs.profile), щойно
// налаштування приїхали з хмари; доти його донесе nameStep ('push') після синхронізації.
function setName(name) {
  const v = String(name || '').trim().slice(0, 80);
  store.setSetting('name', v);
  if (cloud.synced('prefs') && (prefs.get('profile')?.name || '') !== v) prefs.save('profile', { name: v });
  publishNow().catch(() => {});
}

function recsPayload() {
  // у публічний документ ідуть рекомендації, «не раджу» й усе, що в добірках
  // Особисті списки (listVis) назовні не йдуть: ні тайтлами, ні назвами, ні позначками.
  const vis = listVis(listdefs.list(), prefs.get('lists'));
  const items = store.list().filter(e => e.rec || e.anti || e.lists?.length)
    .sort((a, b) => (b.score || 0) - (a.score || 0) || a.title.localeCompare(b.title, getLang()))
    .map(e => pubItem(e, vis)).filter(Boolean);
  // Ім'я людина вказує під час входу (типово — частина пошти до «@») і може змінити
  // в меню; повне ім'я з Google-акаунта в публічний документ не потрапляє.
  const payload = { name: store.settings.name || '', items };
  // Оцінки друзям відкриті лише за згодою власника (prefs.social.open).
  // До першого знімка налаштувань із хмари публікуємо закритим: локальний перемикач
  // може бути застарілим, а помилитись краще в бік приватності.
  if (publishOpen(cloud.synced('prefs'), prefs.get('social'))) payload.open = true;
  // Ключ добірки → її назва: посилання #u=…&c=<ключ> переживає перейменування.
  const cols = colsOf(listdefs.list(), listNames(store.list()));
  if (Object.keys(cols).length) payload.cols = cols;
  return payload;
}
const wasPublished = () => { try { return localStorage.getItem(PUBLISHED) === cloud.user?.uid; } catch { return false; } };
function schedulePublish() {
  clearTimeout(pubTimer);
  pubTimer = setTimeout(() => publishNow().catch(() => {}), 1500);
}
// Рекомендації лежать окремим публічним документом: щоб показати їх
// гостю, не треба відкривати йому весь список.
async function publishNow() {
  if (!cloud.user) return false;
  clearTimeout(pubTimer);
  // Доки добірки й налаштування не приїхали з хмари, не знаємо, що тут особисте.
  if (!publishReady(true, cloud.synced('prefs'), cloud.synced('listdefs'))) return false;
  const payload = recsPayload(), sig = JSON.stringify(payload);
  if (sig === lastPub) return true;
  // Публічний документ з'являється лише тоді, коли людина сама щось
  // порадила; далі оновлюємо його, щоб прибране зникало й у гостей.
  if (!payload.items.length && !wasPublished()) return false;
  const c = await sdk();
  await c.fs.setDoc(c.fs.doc(c.db, 'public', cloud.user.uid), { ...payload, updated: Date.now() });
  lastPub = sig;
  try { localStorage.setItem(PUBLISHED, cloud.user.uid); } catch { /* нічого */ }
  return true;
}
async function loadPublic(uid) {
  const c = await sdk();
  const snap = await c.fs.getDoc(c.fs.doc(c.db, 'public', uid));
  return snap.exists() ? cleanRecs(snap.data()) : null;
}

// ── відповіді друзів: public/{власник}/replies/{друг} ──────────────
// uid потрапляє в шлях Firestore: пропускаємо лише звичайні ідентифікатори.
const needUid = (...u) => { if (!u.every(isUid)) throw new Error('uid'); };
const replyRef = (c, owner, friend) => c.fs.doc(c.db, 'public', owner, 'replies', friend);
// patch — { set: { ttID: елемент }, del: [ttID] }: пишемо з об'єднанням лише
// змінені тайтли, тож друга вкладка чи пристрій з тією самою відповіддю не
// затирає оцінок, поставлених тут. Правила перевіряють уже об'єднаний документ.
async function sendReply(ownerUid, patch) {
  if (!cloud.user) throw new Error(t('err.nocloud'));
  needUid(ownerUid, cloud.user.uid);
  // Підпис — завжди той, що людина вписала сама (як у рекомендаціях): ні ім'я
  // з Google-акаунта, ні надіслане викликачем у відповідь не потрапляє.
  // Без plain(): воно стерло б мітку видалення; елементи вже очищені до простих значень.
  const c = await sdk(), doc = replyWrite(patch, store.settings.name, Date.now(), c.fs.deleteField());
  if (doc) await c.fs.setDoc(replyRef(c, ownerUid, cloud.user.uid), doc, { merge: true });
}
async function loadReply(ownerUid, friendUid) {
  needUid(ownerUid, friendUid);
  const c = await sdk(), snap = await c.fs.getDoc(replyRef(c, ownerUid, friendUid));
  return snap.exists() ? cleanReply(snap.data()) : null;
}
async function loadReplies(ownerUid) {
  needUid(ownerUid);
  const c = await sdk(), snap = await c.fs.getDocs(c.fs.collection(c.db, 'public', ownerUid, 'replies'));
  return Object.fromEntries(snap.docs.map(d => [d.id, cleanReply(d.data())]));
}
// Стежить за відповідями на список поточного користувача; повертає відписку.
function watchReplies(cb) {
  let off = null, stopped = false;
  sdk().then(c => {
    if (stopped || !cloud.user) return;
    // Знімок із кешу пропускаємо: без мережі Firestore віддає порожній, і він
    // стер би вже отримані відповіді. Зміни метаданих слухаємо, щоб після
    // повернення мережі прийшов серверний знімок, навіть коли документи ті самі.
    off = c.fs.onSnapshot(c.fs.collection(c.db, 'public', cloud.user.uid, 'replies'), { includeMetadataChanges: true },
      snap => { if (!snap.metadata.fromCache) cb(Object.fromEntries(snap.docs.map(d => [d.id, cleanReply(d.data())]))); },
      err => console.warn('відповіді', err));
  }).catch(() => {});
  return () => { stopped = true; off?.(); };
}
async function deleteReply(ownerUid, friendUid) {
  needUid(ownerUid, friendUid);
  const c = await sdk();
  await c.fs.deleteDoc(replyRef(c, ownerUid, friendUid));
}

// ── «мене додали в друзі»: public/{кого}/followers/{хто} ───────────
// Запис пише той, хто додав; читає він і той, кого додали. Так людина бачить, хто
// додав її в друзі, і може додати у відповідь. Підтвердження не потрібне.
const followerRef = (c, owner, who) => c.fs.doc(c.db, 'public', owner, 'followers', who);
async function follow(ownerUid) {
  if (!cloud.user || ownerUid === cloud.user.uid) return;
  needUid(ownerUid, cloud.user.uid);
  const c = await sdk();
  await c.fs.setDoc(followerRef(c, ownerUid, cloud.user.uid), { name: (store.settings.name || '').slice(0, 80), at: Date.now() });
}
async function unfollow(ownerUid) {
  if (!cloud.user || ownerUid === cloud.user.uid) return;
  needUid(ownerUid, cloud.user.uid);
  const c = await sdk();
  await c.fs.deleteDoc(followerRef(c, ownerUid, cloud.user.uid));
}
// Стежить за тими, хто додав поточного користувача; повертає відписку. Знімок із
// кешу пропускаємо з тієї ж причини, що й у відповідях.
function watchFollowers(cb) {
  let off = null, stopped = false;
  sdk().then(c => {
    if (stopped || !cloud.user) return;
    off = c.fs.onSnapshot(c.fs.collection(c.db, 'public', cloud.user.uid, 'followers'), { includeMetadataChanges: true },
      snap => { if (!snap.metadata.fromCache) cb(Object.fromEntries(snap.docs.filter(d => isUid(d.id)).map(d => [d.id, cleanFollower(d.data())]).filter(([, v]) => v))); },
      err => console.warn('хто додав', err));
  }).catch(() => {});
  return () => { stopped = true; off?.(); };
}
