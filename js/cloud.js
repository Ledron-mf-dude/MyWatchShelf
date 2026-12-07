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
import { cleanFollower, cleanReply, returnHash, isUid, replyWrite, publishOpen, colsOf, listVis, pubItem, publishReady } from './social.js';
import { parseReturn, hasDriveScope, jwtSub, jwtClaim, sameAccount, enabledFor, SCOPE } from './drivesync.js';
import { drive } from './drive.js';
import { t, getLang } from './i18n.js';

const V = '10.14.1', CDN = `https://www.gstatic.com/firebasejs/${V}/`;
const RETURN = 'mws.returnTo', FLAG = 'mws.signedIn', OWNER = 'mws.owner', PUBLISHED = 'mws.published', STATE = 'mws.oauthState';
// Що саме просили в Google (вхід чи тихе поновлення токена Диска) і з яким nonce;
// sub — акаунт Google останнього входу; ASK — «наступний вхід просить і Диск» (?drive=1).
const PENDING = 'mws.oauthPending', GSUB = 'mws.google.sub', ASK = 'mws.askDrive';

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

let signingIn = false, sdkPromise = null, unsub = null, unsubs = [], pubTimer = null, lastPub = '';
// Які з додаткових сховищ уже отримали перший знімок із сервера (для поточної людини).
let syncedNow = new Set();
const subs = new Set();

export const cloud = {
  available: !!FIREBASE,
  user: null,          // { uid, name, email }
  state: 'off',        // off | connecting | synced | offline | error
  driveGranted: false, // у цьому сеансі щойно повернулися від Google з токеном Диска
  onChange(fn) { subs.add(fn); },
  // Чи хмара вже віддала свій стан сховища ('friends' | 'listdefs' | 'prefs'); без входу — false.
  synced: name => !!cloud.user && syncedNow.has(name),
  init, signIn, signOut, loadPublic, publishNow, setName,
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
    if (back.access) { drive.setToken(back.access); cloud.driveGranted = true; }
    else drive.setSignin();
  } else if (back?.error && back.error !== 'access_denied') {
    cloud.lastError = back.error;
  }
  if (was && !back?.token) { set('connecting'); sdk().catch(() => set('offline')); }
  store.onLocal((entry, what) => {
    if (!cloud.user) return;
    if (what === 'meta') pushMeta(entry); else push(entry);
    schedulePublish();
  });
  for (const [name, s] of SYNCED) s.onLocal(rec => { if (cloud.user) pushRec(name, rec); });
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
    if (was2 && !cloud.user && !sdkPromise) { set('connecting'); sdk().catch(() => set('offline')); }
  };
  addEventListener('storage', e => { if (e.key === FLAG) wake(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  addEventListener('pageshow', wake);
  addEventListener('online', () => cloud.user && set('synced'));
  addEventListener('offline', () => cloud.user && set('offline'));
}

const ref = (c, id) => c.fs.doc(c.db, 'users', cloud.user.uid, 'entries', id);
const plain = x => JSON.parse(JSON.stringify(x));

async function push(entry) {
  try { const c = await sdk(); await c.fs.setDoc(ref(c, entry.id), plain(entry)); }
  catch (e) { console.warn('не записалось у хмару', e); set('error'); }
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
  unsub?.(); unsub = null;
  unsubs.forEach(f => f()); unsubs = [];
  const done = syncedNow = new Set();   // нова людина — чекаємо її перших знімків наново
  if (!u) {
    // Поки токен від Google ще обмінюється на вхід, Firebase встигає
    // сказати «нікого немає» — це не привід показувати «Увійти».
    if (signingIn) return;
    cloud.user = null;
    try { localStorage.removeItem(FLAG); } catch { /* нічого */ }
    return set('off');
  }
  signingIn = false;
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
    try { localStorage.removeItem(PUBLISHED); } catch { /* нічого */ }
  }
  lastPub = '';
  try { localStorage.setItem(OWNER, u.uid); localStorage.setItem(FLAG, '1'); } catch { /* нічого */ }
  set('connecting');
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
      s.applyRemote(incoming);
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
function signIn({ drive: wantDrive, silent = false } = {}) {
  let ask = false;
  try { ask = sessionStorage.getItem(ASK) === '1'; } catch { /* нічого */ }
  const withDrive = silent || (wantDrive ?? (ask || enabledFor(PERSONAL, cloud.user?.uid)));
  const hint = savedSub();
  // Тихо можна лише за відомим акаунтом: після «Вийти» підказки немає, і до Google не йдемо.
  if (silent && !hint) { drive.setSignin(); return; }
  if (withDrive && !silent) { try { sessionStorage.removeItem(ASK); } catch { /* нічого */ } }
  if (EMU) {
    const sub = 'emu-' + EMU, emuToken = () => ({ token: 'emu-' + EMU, exp: Date.now() + 3600000, sub });
    if (silent) {
      // Тихий перехід тут — перезавантаження сторінки з новим токеном на годину.
      if (emuFlag('silentfail') || hint !== sub) { drive.setSignin(); return; }
      if (!emuFlag('nodrive')) drive.setToken(emuToken());
      location.reload();
      return;
    }
    // емулятор приймає непідписаний «токен Google» — звичайний JSON з ідентифікатором
    const token = JSON.stringify({ sub, email: EMU + '@example.test', email_verified: true, name: EMU });
    cloud.justSignedIn = true; signingIn = true; set('connecting');
    const access = withDrive && !emuFlag('nodrive') ? emuToken() : null;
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
