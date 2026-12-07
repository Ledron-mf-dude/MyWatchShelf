// Оцінки друга на сторінці чужого списку (#u=…): ряд балів і коментар на
// кожній картці, «Надіслати мої оцінки» і оцінки інших. Сторінка передає сюди
// свій стан аргументами (recs): views.js і app.js імпортують цей модуль, тож
// він не може імпортувати їх у відповідь (цикл). Розмітку віддаємо шматками
// (replyParts), а views.js міняє на сторінці лише ті шматки, що змінились.
import { esc, fmtScore, kindLabel, statusLabel, KIND_IDS } from './logic.js';
import { outboxPut, outboxDrop, outboxRelease, outboxMerge, outboxPatch, outboxDone, outboxSettle, givenScores, replyItem, replyMode, replyPatch, sendList, scoreLines, openNotice, ownView, snapId, friendTable, newReplyAuthors, unseenCount, seenStamp, seenAtOf, canWrite, recsMissing, hasKept, wantsRecs, cutNote, peopleView, friendLists, sharedTitles, friendFacts, friendCounts, listHash, antiHash, replyStats, defaultName, FRIENDS_MAX } from './social.js';
import { t, tn } from './i18n.js';
import { store } from './store.js';
import { friends, listdefs, prefs, socialCache, replyMem, outbox } from './synced.js';
import { cloud } from './cloud.js';
import { setCardExtra, syncingToast, staleStop } from './panel.js';
import { app, icon, ph, remember, closeOverlay, toast, promptBox, confirmBox } from './ui.js';

const blank = () => ({ name: '', items: {} });
// Стан — окремий об'єкт на пару «чий список | хто оцінює»: коли пара змінюється
// (інший список, вхід, вихід), створюємо новий, а записи, що вже стоять у черзі,
// доходять зі своїм старим. ready — власну відповідь завантажено; поки ні,
// оцінювати не можна: не знаємо, що вже стоїть. saved — останній підтверджений
// хмарою стан: у хмару йде лише різниця з ним. state — що зараз з оцінкою
// тайтла: 'sending' | 'resending' (досилається з черги після повернення) | 'saved' |
// 'failed' | 'unsigned' (чекає підпису); shelf — оцінку поставлено й на власній
// полиці; busy — запис у хмару, що саме триває (один на стан).
const fresh = (key = '', owner = '', me = '') => ({
  key, owner, me, ready: false, loading: false, failed: false, tries: 0,
  mine: blank(), saved: {}, others: {}, confirmed: false, state: new Map(), shelf: new Set(), busy: null,
});
let rs = fresh(), cur = null, redraw = () => {}, chain = Promise.resolve(), pending = 0;

const meUid = () => cloud.user?.uid || '';
const modeOf = recs => replyMode({ ownerUid: recs?.uid || '', meUid: meUid(), signedIn: !!cloud.user });
const xOf = id => cur?.items.find(x => x.id === id);
const idOf = el => el.closest('[data-id]')?.dataset.id;
const ownSigned = recs => !!recs?.uid && recs.uid === meUid();
// Власник на власному посиланні: з входом — за uid, інакше за позначкою «Як бачить гість».
const isOwn = recs => (recs.uid && meUid() ? recs.uid === meUid()
  : !!recs.me && ownView({ uid: recs.uid, meUid: meUid(), me: true, items: recs.items, shelfIds: store.list().map(e => e.id) }));
// Ім'я автора в реченні стоїть підметом, тож відмінювати його не треба.
const ownerName = recs => recs?.name || t('reply.author');
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const toSend = recs => sendList(store.list(), recs.items, rs.mine.items, replyMem.get(rs.owner).skip);
const stuck = st => [...st.state].filter(([, v]) => v === 'failed' || v === 'unsigned').map(([id]) => id);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const flying = v => v === 'sending' || v === 'resending';
// Перша відповідь на відкритому списку: спершу людина має погодитись, що оцінки бачать усі.
const needConsent = st => !!cur?.open && !st.confirmed && !Object.keys(st.saved).length;

// ── розмітка ──────────────────────────────────────────────────────
function scoreHtml(x) {
  const s = rs.mine.items[x.id]?.s || 0, dis = rs.ready ? '' : 'disabled';
  return `<h4>${t('reply.label')} <small>${s ? fmtScore(s) : ''}</small>${s ? `<button class="rb" data-act="rate-clear" aria-label="${t('reply.clear')}" title="${t('reply.clear')}" ${dis}>${icon('close')}</button>` : ''}</h4>
    <div class="scores">${Array.from({ length: 10 }, (_, i) =>
      `<button data-act="rate" data-v="${i + 1}" class="${s >= i + 1 ? 'fill' : ''} ${Math.floor(s) === i + 1 ? 'on' : ''}" aria-pressed="${Math.floor(s) === i + 1}" ${dis}>${i + 1}</button>`).join('')}
      <button data-act="rate-half" class="half ${s % 1 ? 'on' : ''}" aria-pressed="${!!(s % 1)}" aria-label="${t('score.half')}" title="${t('score.half')}" ${rs.ready && s >= 1 && s < 10 ? '' : 'disabled'}>+½</button></div>`;
}
// Поле коментаря росте разом із текстом; лічильник з'являється ближче до межі.
function noteHtml(x) {
  const dis = rs.ready ? '' : 'disabled';
  return `<textarea class="inp" rows="2" data-reply-note maxlength="500" placeholder="${t('reply.note.ph')}" aria-label="${t('reply.note.ph')}" ${dis}>${esc(rs.mine.items[x.id]?.n || '')}</textarea>
    <div class="reply-f"><small class="muted" data-reply-count hidden></small><button class="btn sm" data-act="note-save" ${dis}>${t('save')}</button></div>`;
}
// Що з моєю оцінкою цього тайтла: надсилається, збережена чи ще не в хмарі.
function stateHtml(id) {
  const st = rs.state.get(id);
  if (flying(st)) return `<span class="rst">${t(st === 'sending' ? 'reply.st.sending' : 'reply.st.resending')}</span>`;
  if (st === 'saved') return `<span class="rst ok">${t('reply.st.saved')}${rs.shelf.has(id) ? ` · ${t('reply.st.shelf')}` : ''}</span>`;
  if (st === 'failed') return `<span class="rst bad">${t('reply.st.failed')}</span><button class="btn sm" data-act="reply-retry">${t('reply.retry')}</button>`;
  return '';
}
// Оцінки інших — лише коли автор відкрив список. Це не обов'язково мої друзі.
// cap — підпис під заголовком: власникові на закритому списку кажемо, що це бачить лише він.
function othersHtml(id, cap = '') {
  const rows = Object.entries(rs.others).filter(([uid, r]) => uid !== meUid() && r.items[id]).slice(0, 10);
  if (!rows.length) return '';
  return `<div class="others"><h4>${t('reply.others')}</h4>${cap ? `<small class="muted">${cap}</small>` : ''}${rows.map(([, r]) => {
    const it = r.items[id];
    return `<p><b>${esc(r.name || t('fr.unsigned'))}</b>${it.s ? ` · <span class="sc">${fmtScore(it.s)}</span>` : ''}${it.n ? ` — <span class="muted">${t('quote', { x: esc(it.n) })}</span>` : ''}</p>`;
  }).join('')}</div>`;
}
// Рядок під шапкою живого списку: хто бачить мої оцінки. Коли автор відкрив список
// уже після моїх оцінок — помітне повідомлення, яке треба закрити самому.
function whoHtml(recs, mode) {
  const owner = esc(ownerName(recs));
  if (mode === 'signin') return `<p class="who-line">${t(recs.open ? 'who.signin.open' : 'who.signin.closed', { owner })}</p>`;
  if (recs.open && rs.ready && openNotice(true, Object.keys(rs.mine.items).length, replyMem.get(rs.owner).open)) {
    return `<div class="who-box" role="status"><div><b>${t('who.changed')}</b><p>${cap(t('who.open', { owner }))}</p></div>
      <button class="btn" data-act="who-ok">${t('who.ok')}</button></div>`;
  }
  return `<p class="who-line">${cap(t(recs.open ? 'who.open' : 'who.closed', { owner }))}</p>`;
}
// Ім'я просимо один раз для всього списку, а не під кожним тайтлом.
const nameBox = () => ([...rs.state.values()].includes('unsigned')
  ? `<div class="who-box" role="status"><div><b>${t('reply.st.unsigned')}</b></div><button class="btn" data-act="reply-retry">${t('reply.sign')}</button></div>` : '');
const barHtml = recs => nameBox() + sendBar(recs);
function sendBar(recs) {
  if (rs.failed) return `<p class="who-line bad">${t('reply.load.fail')} <button class="btn sm" data-act="reply-reload">${t('retry')}</button></p>`;
  if (!rs.ready) return `<p class="who-line">${t('reply.loading')}</p>`;
  const n = toSend(recs).length;
  return n ? `<button class="btn primary" data-act="rate-all">${icon('upload')}${t('reply.all')}<small>${n}</small></button>` : '';
}

// Усе, що на сторінці списку залежить від оцінювання, — шматками за ключем:
// 'banner', 'who', 'keep', 'bar' і на кожен тайтл 'o:' (оцінки інших), 'r:' (моя
// оцінка), 'n:' (коментар), 't:' (стан збереження). my(id) — моя оцінка тут.
export function replyParts(recs) {
  const mode = modeOf(recs), own = isOwn(recs), rate = mode === 'rate' && !own;
  // Власник бачить оцінки всіх друзів завжди (читати відповіді він може й так) — тим
  // самим блоком, що й друг, якому їх відкрито; на закритому списку — з підписом.
  const mineList = ownSigned(recs), others = rs.ready && (mineList || (!!recs.open && rate));
  const cap = mineList && !recs.open ? t('reply.others.own') : '';
  const signin = mode === 'signin' && !own ? `<button class="btn" data-act="rate-signin">${icon('user')}${t('reply.signin')}</button>` : '';
  const zones = new Map([
    ['banner', own ? `<div class="own-banner">${icon('user')}<span>${t('recs.own')}</span></div>` : ''],
    ['who', recs.uid && !own ? whoHtml(recs, mode) : ''],
    ['keep', own ? '' : keepButton(recs)],
    ['bar', rate ? barHtml(recs) : ''],
  ]);
  // що дає вхід — одним рядком біля першої кнопки «Увійти, щоб оцінити»
  const why = signin ? `${signin}<small class="muted signin-why">${t('reply.signin.why', { owner: esc(ownerName(recs)) })}</small>` : '';
  for (const [i, x] of recs.items.entries()) {
    zones.set('o:' + x.id, others ? othersHtml(x.id, cap) : '');
    zones.set('r:' + x.id, rate ? scoreHtml(x) : i ? signin : why);
    zones.set('n:' + x.id, rate ? noteHtml(x) : '');
    zones.set('t:' + x.id, rate ? stateHtml(x.id) : '');
  }
  // rate — оцінювати можна й власну відповідь уже завантажено (доти не знаємо, що надіслано)
  return { own, zones, rate: rate && rs.ready, my: id => (rate && rs.ready ? rs.mine.items[id]?.s || 0 : 0) };
}
// Моя оцінка тайтла на відкритому зараз списку (0 — немає): з нею тайтл іде на полицю.
// Чи відкрита зараз сторінка — власний список очима гостя: рядки там лише для перегляду.
export const ownPreview = () => !!cur && isOwn(cur);
export const takeScore = id => (cur && rs.ready && modeOf(cur) === 'rate' && !isOwn(cur) ? rs.mine.items[id]?.s || 0 : 0);

// ── стан ──────────────────────────────────────────────────────────
// Повертає true, коли стан почато наново (інший список чи інша людина): сторінку
// тоді малює викликач.
export function loadReplyState(recs, redrawFn) {
  cur = recs; redraw = redrawFn;
  const key = `${recs?.uid || ''}|${meUid()}`;
  if (key === rs.key) { trackOpen(); return false; }
  rs = fresh(key, recs?.uid || '', meUid());
  fetchReply();
  return true;
}
// Пішли зі сторінки списку — стан оцінювання забуваємо: інакше підпис чи повторне
// надсилання (повернулась мережа) вискочили б поверх бібліотеки. Записи, що вже
// в черзі, доходять зі своїм старим станом.
export function leaveReplies() { cur = null; redraw = () => {}; rs = fresh(); }
// Запам'ятовуємо, яким оцінювач бачив перемикач автора: закритим чи відкритим.
// Поки висить повідомлення «список відкрили», відкритим його не вважаємо.
function trackOpen() {
  if (!cur || !rs.ready || !rs.owner || modeOf(cur) !== 'rate') return;
  const seen = replyMem.get(rs.owner).open;
  if (!cur.open) { if (seen !== false) replyMem.set(rs.owner, { open: false }); }
  else if (seen !== true && !openNotice(true, Object.keys(rs.mine.items).length, seen)) replyMem.set(rs.owner, { open: true });
}
// Власна відповідь (а на відкритому списку й чужі). Одразу після входу запит
// може не пройти, тож двічі повторюємо самі; далі — кнопка «спробувати ще» і
// повернення мережі. Поки не завантажилось, шкала видна, але вимкнена.
function fetchReply() {
  const st = rs, recs = cur, own = ownSigned(recs);
  if (!recs || st.ready || st.loading || (modeOf(recs) !== 'rate' && !own)) return;
  st.loading = true;
  Promise.all([
    own ? null : cloud.loadReply(st.owner, st.me),
    // чужі оцінки — додаток: їхня відсутність не заважає оцінювати
    recs.open || own ? cloud.loadReplies(st.owner).catch(e => { console.warn('оцінки інших', e); return {}; }) : {},
  ]).then(([mine, others]) => {
    const loaded = mine || blank();
    // Завантажене — підтверджений стан; поверх нього те, що з цього пристрою ще не
    // дійшло (оцінку поставили й одразу пішли зі сторінки, не було мережі чи підпису).
    const box = own ? null : outbox.get(st.owner);
    const left = box && (Object.keys(box.pending).length || Object.keys(box.sent).length || Object.keys(loaded.items).length)
      ? outbox.change(st.owner, b => outboxSettle(b, loaded.items)).pending : {};
    Object.assign(st, { loading: false, ready: true, failed: false, mine: { ...loaded, items: outboxMerge(loaded.items, left) }, saved: structuredClone(loaded.items), others });
    if (st === rs) { trackOpen(); replay(st, Object.keys(left)); redraw(); }
  }).catch(e => {
    console.warn('мої оцінки', e);
    st.loading = false;
    if (st !== rs) return;
    if (++st.tries < 3) return void setTimeout(() => { if (st === rs) fetchReply(); }, 1200 * st.tries);
    st.failed = true;
    redraw();
  });
}
// Те, що лишилось у черзі з минулого разу, досилаємо самі; коли спершу потрібна
// людина (підпис, згода на відкритому списку) чи мережа — лишаємо на картці з кнопкою.
function replay(st, ids) {
  if (!ids.length) return;
  if (!store.settings.name) return void ids.forEach(id => st.state.set(id, 'unsigned'));
  if (needConsent(st) || navigator.onLine === false) return void ids.forEach(id => st.state.set(id, 'failed'));
  send(st, ids, 'resending');
}
// Після запуску, входу, повернення мережі чи появи підпису: черги авторів, чий
// список зараз не відкрито (відкритий досилає сам, щойно завантажить відповідь).
const replaying = new Set();
export function replayOutbox() {
  const me = meUid();
  if (!me || navigator.onLine === false || !store.settings.name) return;
  for (const [owner, box] of Object.entries(outbox.all())) {
    const patch = outboxPatch(box.pending);
    if (owner === rs.owner || owner === me || replaying.has(owner) || !(Object.keys(patch.set).length || patch.del.length)) continue;
    replaying.add(owner);
    // Людина за цей час могла змінитись: тоді скриньку вже стерто, і писати в неї нічого.
    cloud.sendReply(owner, patch).then(() => { if (meUid() === me) outbox.change(owner, b => outboxDone(b, patch)); })
      .catch(e => console.warn('досилання оцінок', e)).finally(() => replaying.delete(owner));
  }
}
const reload = () => { if (rs.ready) return; rs.tries = 0; rs.failed = false; redraw(); fetchReply(); };
// Сторінка знову на видноті або минула хвилина: чи не з'явилось нових оцінок інших.
export function refreshReplies() {
  const st = rs, recs = cur;
  if (!recs || !st.ready || !(modeOf(recs) === 'rate' || ownSigned(recs))) return;
  if (!recs.open && !ownSigned(recs)) { if (Object.keys(st.others).length) { st.others = {}; redraw(); } return; }
  cloud.loadReplies(st.owner).then(others => { if (st === rs && !same(others, st.others)) { st.others = others; redraw(); } })
    .catch(e => console.warn('оцінки інших', e));
}

// Підпис: без нього оцінку не надсилаємо, але й не викидаємо — вона лишається на
// картці як «не надіслано», з кнопкою вказати підпис.
async function sign(st, ids) {
  ids.forEach(id => st.state.set(id, 'unsigned'));
  redraw();
  const v = await promptBox({ title: t('reply.name.title'), text: t('reply.name.text', { owner: cap(ownerName(cur)) }), value: defaultName(cloud.user?.email), placeholder: t('name.ph') });
  if (!v) return false;
  cloud.setName(v);
  return true;
}
// Надсилання вже внесених у st.mine змін: спершу підпис, на відкритому списку —
// згода, що оцінки бачать усі (відмова повертає як було), далі — у чергу.
// Коли питати нічого, до черги доходимо без жодного await: запис, початий перед
// самим виходом зі сторінки, уже порахований у pending.
async function commit(ids) {
  const st = rs;
  if (!store.settings.name && (!await sign(st, ids) || st !== rs)) return false;
  ids = [...new Set([...ids, ...stuck(st)])];   // разом із тим, що чекало підпису чи мережі
  if (needConsent(st)) {
    if (!await confirmBox({ title: t('reply.open.title'), text: t('reply.open.text'), ok: t('reply.open.ok') })) {
      for (const id of ids) {
        if (Object.hasOwn(st.saved, id)) st.mine.items[id] = structuredClone(st.saved[id]); else delete st.mine.items[id];
        st.state.delete(id);
      }
      outbox.change(st.owner, b => outboxDrop(b, ids));   // відмова: у черзі цього теж не лишаємо
      if (st === rs) redraw();
      return false;
    }
    outbox.change(st.owner, b => outboxRelease(b, Object.keys(b.pending)));
  }
  if (st !== rs) return false;   // поки висів діалог, людина могла піти зі сторінки
  st.confirmed = true;
  // Без мережі запис завис би в черзі: кажемо чесно, що оцінка ще не в хмарі.
  if (navigator.onLine === false) {
    ids.forEach(id => st.state.set(id, 'failed'));
    redraw();
    toast(t('toast.reply.offline'), { ms: 5000 });
    return false;
  }
  return send(st, ids);
}

// Елемент без оцінки й коментаря у відповіді не тримаємо. Зміна одразу, синхронно,
// лягає у скриньку на пристрої й лише тоді йде в хмару: вихід зі сторінки, поки
// мережа не відповіла чи немає підпису, її вже не губить.
function apply(st, id, s, n) {
  const now = Date.now(), x = s || n ? replyItem(xOf(id), s, n, now) : null;
  if (x) st.mine.items[id] = x; else delete st.mine.items[id];
  outbox.change(st.owner, b => outboxPut(b, id, x, now, needConsent(st)));
}
// Запис іде одразу, без затримки. Одночасно в дорозі лише один запис на стан: поки
// хмара його підтверджує, нові кліки нічого не чекають у черзі — щойно підтвердження
// прийшло, усе змінене за цей час іде одним наступним записом (раніше кожен клік
// чекав підтвердження всіх попередніх, і «надсилається…» висіло секундами).
// Тримаємось свого st: за цей час список чи акаунт могли змінитись, а оцінка має
// дійти туди, де її поставили. Не вдалося — оцінка лишається на картці з позначкою
// «не збережено» і в скриньці на пристрої.
const settle = (st, bad) => {
  for (const [id, v] of st.state) if (flying(v)) { if (same(st.mine.items[id], st.saved[id])) st.state.set(id, 'saved'); else if (bad) st.state.set(id, 'failed'); }
};
async function pump(st) {
  try {
    for (;;) {
      if (meUid() !== st.me) throw new Error(t('err.nocloud'));   // вийшли з акаунта — писати нікому
      // Різницю рахуємо з останнім підтвердженим станом саме перед записом.
      const sent = structuredClone(st.mine.items), patch = replyPatch(st.saved, sent);
      if (!Object.keys(patch.set).length && !patch.del.length) break;
      await cloud.sendReply(st.owner, patch);
      st.saved = sent;
      outbox.change(st.owner, b => outboxDone(b, patch));
      settle(st, false);
      if (st === rs) redraw();
    }
    settle(st, false);
    return true;
  } catch (e) {
    console.warn('оцінка не збереглась', e);
    settle(st, true);
    if (st === rs) toast(t('toast.reply.fail', { e: e?.message || '' }), { ms: 5000 });
    return false;
  }
}
function send(st, ids, mark = 'sending') {
  ids.forEach(id => st.state.set(id, mark));
  redraw();
  if (!st.busy) {
    pending++;
    st.busy = chain = pump(st).then(ok => { st.busy = null; pending--; if (st === rs) redraw(); return ok; });
  }
  return st.busy;
}
const resend = () => { const ids = stuck(rs); if (cur && rs.ready && ids.length) commit(ids); };
export { resend as resendReplies };

function setScore(el, pick) {
  const id = idOf(el), st = rs;
  if (!cur || !xOf(id) || !st.ready) return;
  const was = st.mine.items[id], s = pick(was?.s || 0), box = el.closest('.reply')?.querySelector('[data-reply-note]');
  const n = box ? box.value.trim().slice(0, 500) : was?.n || '';
  if (s === (was?.s || 0) && n === (was?.n || '')) return;
  apply(st, id, s, n);
  // Зняв оцінку сам — «Надіслати мої оцінки» її більше не пропонує, доки не оціню тут знову.
  const skip = replyMem.get(st.owner).skip, had = skip.includes(id);
  if (!s && was?.s && !had) replyMem.set(st.owner, { skip: [...skip, id].slice(-500) });
  else if (s && had) replyMem.set(st.owner, { skip: skip.filter(v => v !== id) });
  redraw();
  commit([id]).then(ok => {
    // На полиці оцінку міняємо лише там, де тайтл уже є, і лише ставимо: знята
    // тут оцінка не стирає власну оцінку з полиці. Нових записів не створюємо.
    if (ok && s > 0 && store.get(id) && st.mine.items[id]?.s === s) { st.shelf.add(id); store.save(id, { score: s }); }
  });
}
function saveNote(id, text) {
  const st = rs;
  if (!cur || !xOf(id) || !st.ready) return;
  const was = st.mine.items[id], n = text.trim().slice(0, 500);
  if ((was?.n || '') === n) return;
  apply(st, id, was?.s || 0, n);
  redraw();
  commit([id]);
}
// Недописане в полях коментарів — у чергу (перед виходом зі сторінки чи переходом).
// Діалогів тут не показуємо: коли потрібен підпис чи згода, чекаємо кнопки «Зберегти».
export function flushReplies() {
  if (!cur || !rs.ready || !store.settings.name || (cur.open && !rs.confirmed && !Object.keys(rs.saved).length)) return;
  document.querySelectorAll('.rcard [data-reply-note]').forEach(el => saveNote(idOf(el), el.value));
}

// Коментар зберігається кнопкою «Зберегти», клавішею Enter (Shift+Enter — новий
// рядок) і при виході з поля — одразу, без відкладання.
const noteEl = ev => (ev.target.matches?.('[data-reply-note]') ? ev.target : null);
document.addEventListener('input', ev => {
  const el = noteEl(ev);
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight + 2, 220) + 'px';
  const c = el.closest('.reply')?.querySelector('[data-reply-count]');
  if (c) { c.hidden = el.value.length < 400; c.textContent = `${el.value.length}/500`; }
});
document.addEventListener('change', ev => { const el = noteEl(ev); if (el) saveNote(idOf(el), el.value); });
document.addEventListener('keydown', ev => {
  const el = noteEl(ev);
  if (el && ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); saveNote(idOf(el), el.value); }
});

// Поки записи в дорозі, сторінку не можна губити: браузер перепитає перед
// закриттям, а власне посилання, що перезавантажує сторінку («Мій список»),
// спершу дає черзі дописати. Згортання вкладки запис не скасовує.
addEventListener('beforeunload', ev => {
  flushReplies();
  if (pending > 0) { ev.preventDefault(); ev.returnValue = ''; }
});
addEventListener('pagehide', flushReplies);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushReplies(); });
document.addEventListener('click', ev => {
  const a = ev.target.closest?.('a[href]');
  if (!a || a.target === '_blank' || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || url.hash) return;   // зміна лише хеша сторінку не вивантажує
  flushReplies();
  if (!pending) return;
  ev.preventDefault();
  toast(t('reply.st.sending'));
  Promise.race([chain, new Promise(done => setTimeout(done, 4000))]).then(() => location.assign(url.href));
}, true);
// Мережа повернулась: дозавантажуємо й досилаємо лише на відкритій сторінці живого списку.
addEventListener('online', () => { if (cur && location.hash.startsWith('#u=')) { reload(); resend(); } });

// ── додати в друзі ────────────────────────────────────────────────
// Живе посилання — за uid, знімок — за відбитком підпису й тайтлів. Друг — це
// людина цілком: додавши її з будь-якого списку, бачимо всі її публічні списки.
// Схована людина (мітка видалення) для get() не існує, тож кнопка повертається.
const nameOf = recs => (recs.name || '').slice(0, 80);
const friendId = recs => (recs.uid || snapId(nameOf(recs), recs.items));
// Знімок списку «не раджу» другом не робимо: з нього нічого показати.
const mayKeep = recs => !!recs && !(recs.anti && !recs.uid) && !isOwn(recs) && !friends.get(friendId(recs))?.friend;
// Під кнопкою — що вона дає; без входу ще й що друг лишиться лише на цьому пристрої.
export function keepButton(recs) {
  if (!recs || (recs.anti && !recs.uid) || isOwn(recs)) return '';
  const local = cloud.available && !cloud.user;
  if (!mayKeep(recs)) return `<a class="btn lg" href="#/friends/${esc(friendId(recs))}">${icon('check')}${t('fr.kept.done')}</a>
    <p class="keep-note">${t('fr.keep.done.hint')}${local ? ` ${t('fr.kept.local')}` : ''}</p>`;
  return `<button class="btn lg" data-act="friend-keep">${icon('user')}${t('fr.keep')}</button>
    <p class="keep-note">${t('fr.keep.hint')}${local ? ` ${t('fr.keep.local')}` : ''}</p>`;
}
// Після «Собі у список»: раз за відкриття списку пропонуємо додати автора в друзі
// (null — нічого пропонувати: уже в друзях, власний чи «не раджу» список, або вже пропонували).
let offered = null;
export function keepOffer() {
  if (!mayKeep(cur) || offered === rs) return null;
  offered = rs;
  return { text: t('fr.keep.offer'), label: t('fr.keep'), action: () => friendActions['friend-keep']() };
}

// У кеші лежать публічні списки друзів (тайтли, ключі добірок, ім'я): видалений чи
// не доданий у друзі кеш не засмічує.
const followed = id => wantsRecs(friends.get(id));
const prunedCache = () => {
  const c = socialCache.get(), keep = part => Object.fromEntries(Object.entries(part).filter(([k]) => followed(k)));
  return { recs: keep(c.recs), cols: keep(c.cols), names: keep(c.names) };
};
const cacheRecs = (id, doc) => {
  const c = prunedCache();
  if (followed(id)) { c.recs[id] = doc.items; c.cols[id] = doc.cols || {}; if (doc.name) c.names[id] = doc.name; else delete c.names[id]; }
  socialCache.set(c);
};
// Помилка не зупиняє решту; null (публічного документа немає) кеш не стирає.
// Пізня відповідь не пишеться, якщо за цей час змінилась людина чи друга вже нема.
// Той самий запит двічі не шлемо; ключ — разом з людиною, бо запит, початий до
// входу, буде відкинуто, і після входу потрібен новий.
const pulling = new Set();
const pullRecs = f => {
  const me = meUid(), k = `${me}|${f.id}`;
  if (pulling.has(k)) return Promise.resolve();
  pulling.add(k);
  return cloud.loadPublic(f.uid).then(r => {
    if (meUid() !== me || !followed(f.id)) return;
    // Людина ще нічого не публікувала: щоб її сторінка не «завантажувалась» вічно, кладемо
    // порожній список — але лише коли копії ще немає.
    if (!r && Object.hasOwn(socialCache.get().recs, f.id)) return;
    cacheRecs(f.id, r || { items: [], cols: {} });
    socialRedraw();
  })
    .catch(e => console.warn('списки друга', e))
    .finally(() => pulling.delete(k));
};
const ownOf = (o, k) => (Object.hasOwn(o, k) ? o[k] : undefined);
// Живий друг: запис, його публічні списки й позначка «мене додали» в нього.
function addLive(id, name) {
  const was = friends.get(id);
  friends.save(id, { uid: id, name: was?.name || name, kind: 'live', follow: true, kept: true, friend: true, hide: false, added: was?.added || Date.now(), lists: was?.lists || [] });
  pullRecs({ id, uid: id });
  cloud.follow(id).catch(e => console.warn('додати в друзі', e));
}
const addedToast = (id, name) => {
  // Без входу друг лежить лише тут: кажемо про це одразу.
  const where = cloud.user ? '' : ` ${t(cloud.available ? 'fr.kept.local' : 'fr.kept.device')}`;
  toast(t('fr.kept', { name: name || t('fr.unsigned') }) + where, { label: t('fr.kept.go'), action: () => { location.hash = '#/friends/' + id; } });
};

export const friendActions = {
  // З екрана «Люди» (v — uid того, хто додав мене чи оцінив мій список) або зі сторінки списку.
  'friend-keep': v => {
    // Запис друга бере поля з того, що лежить у friends: на застарілому пристрої (staleStop)
    // вони переписали б справжні — не запамʼятовуємо (з поясненням).
    if (staleStop()) return;
    if (v) {
      const c = socialCache.get(), name = ownOf(c.followers, v)?.name || ownOf(c.replies, v)?.name || '';
      addLive(v, name);
      socialRedraw();
      return addedToast(v, name);
    }
    if (!mayKeep(cur)) return;
    const id = friendId(cur), name = nameOf(cur);
    if (cur.uid) addLive(id, name);
    // Знімок надіслано мені цілком: він і є єдиним списком цієї людини («не раджу» в ньому не тримаємо).
    else friends.save(id, { name, kind: 'snap', follow: true, friend: true, items: cur.items.filter(x => x.a !== 1).map(({ p, ...x }) => x), added: Date.now(), lists: [(cur.title || '').slice(0, 40)].filter(Boolean) });
    redraw();
    addedToast(id, name);
  },
};

// ── відповіді, кеш і оновлення ────────────────────────────────────
let unwatch = null, unwatchF = null, watching = '', socialRedraw = () => {};
const syncKey = () => `${cloud.synced('friends')}|${cloud.synced('prefs')}`;
let lastReplies = null, syncedWas = syncKey();
// Чи можна вже писати у сховище: з входом — лише після його першого знімка з хмари.
const ready = name => canWrite(!!cloud.user, cloud.synced(name));
const seenAt = () => seenAtOf(prefs.get('seen'), prefs.get('social'));
// Авторів відповідей додаємо, лише коли друзі вже приїхали з хмари: на порожньому
// пристрої ми не знаємо ні про видалених, ні про запам'ятаних, а свіжий запис
// «follow: false» переміг би їх на всіх пристроях. До того тримаємо останні відповіді.
function autoAdd() {
  if (!lastReplies || watching !== meUid() || !ready('friends')) return;
  const map = lastReplies;
  // Не більше, ніж лишилось до межі: далі таблиця все одно показує перші FRIENDS_MAX.
  const room = Math.max(0, FRIENDS_MAX - friends.list().length);
  for (const uid of newReplyAuthors(friends.raw(), map).slice(0, room)) friends.save(uid, { uid, name: map[uid].name, kind: 'live', follow: false, added: Date.now() });
}
function onReplies(map) {
  socialCache.set({ replies: map });
  lastReplies = map;
  autoAdd();
  socialRedraw();
}
// watchReplies мовчки нічого не робить без cloud.user і сам не підписується
// після входу — тож слідкуємо за uid і підписуємось наново при кожній зміні.
function syncWatch() {
  const uid = meUid();
  // Сховище щойно отримало стан хмари: доробляємо відкладене (авто-додавання,
  // позначка «бачив» при перемальовуванні екрана «Друзі»).
  const sy = syncKey(), flipped = sy !== syncedWas;
  syncedWas = sy;
  if (uid === watching) { if (flipped) { autoAdd(); later(); } return; }
  unwatch?.(); unwatch = null; unwatchF?.(); unwatchF = null; watching = uid; lastReplies = null;
  if (started) later();   // рядок про видимість оцінок на екрані «Друзі» залежить від входу
  if (uid) unwatch = cloud.watchReplies(map => { if (watching === uid) onReplies(map); });
  if (uid) unwatchF = cloud.watchFollowers(map => { if (watching === uid) { socialCache.set({ followers: map }); socialRedraw(); } });
  if (uid) replayOutbox();   // оцінки чужих списків, що не встигли дійти минулого разу
  // Запит, початий при запуску (вхід ще не відновився), буде відкинуто: тягнемо наново.
  pullAll();
}
const pullAll = () => {
  if (!cloud.available) return;
  socialCache.set(prunedCache());   // заодно чистимо кеш від тих, за ким не стежимо
  friends.list().filter(wantsRecs).forEach(pullRecs);
};
// Сховища змінюються й з хмари (інший пристрій): перемальовуємо один раз на
// пачку змін. Обробники у свої сховища не пишуть. Єдиний запис під час малювання —
// позначка «бачив» в renderFriends — іде з markingSeen і нового малювання не
// викликає: інакше відповідь із годинником із майбутнього крутила б це по колу.
let started = false, queued = false, friendsChanged = false, markingSeen = false;
const pullMissing = () => { if (cloud.available) recsMissing(friends.raw(), socialCache.get().recs).forEach(pullRecs); };
const later = () => {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    if (friendsChanged) { friendsChanged = false; pullMissing(); }
    socialRedraw();
  });
};

// given — мої оцінки зі списків друзів (для стовпця «Я»); лічильнику «нове» вони ні до чого.
const tableOf = (c, given = givenScores(outbox.all())) => friendTable({ entries: store.list(), friends: friends.raw(), replies: c.replies, recs: c.recs, given });
export const social = {
  table: () => tableOf(socialCache.get()),
  // Крапка «нове»: хтось відповів після останнього перегляду екрана «Друзі».
  unseen: () => {
    const c = socialCache.get();
    return unseenCount(tableOf(c, {}), c.replies, seenAt());
  },
  start(redrawFn) {
    socialRedraw = redrawFn;
    if (started) return;
    started = true;
    cloud.onChange(syncWatch);
    syncWatch();
    pullAll();
    addEventListener('online', pullAll);
    addEventListener('online', replayOutbox);
    friends.onChange(() => { friendsChanged = true; later(); });
    prefs.onChange(() => { if (!markingSeen) later(); });
    listdefs.onChange(later);
  },
};

export const replyActions = {
  'reply-box': () => 'keep',
  rate: (v, el) => setScore(el, s => (s === +v ? 0 : +v)),
  'rate-half': (v, el) => setScore(el, s => (s >= 1 && s < 10 ? (s % 1 ? Math.floor(s) : s + 0.5) : s)),
  'rate-signin': () => { try { cloud.signIn(); } catch (err) { toast(t('toast.signin.fail', { e: err.message }), { ms: 5000 }); } },
  'rate-clear': (v, el) => setScore(el, () => 0),
  'note-save': (v, el) => { const box = el.closest('.reply')?.querySelector('[data-reply-note]'); if (box) saveNote(idOf(el), box.value); },
  // «повторити» й «вказати підпис»: усе, що ще не в хмарі, — однією спробою
  'reply-retry': resend,
  'reply-reload': reload,
  'who-ok': () => { if (rs.owner) replyMem.set(rs.owner, { open: true }); redraw(); },
  // Мої оцінки з полиці для тайтлів списку, яких ще немає у відповіді — одним
  // записом; спершу показуємо, що саме піде авторові.
  'rate-all': async () => {
    const st = rs;
    if (!cur || !st.ready) return;
    const rows = toSend(cur);
    if (!rows.length) return;
    const text = `${t('reply.all.text', { owner: cap(ownerName(cur)) })}\n${scoreLines(rows.map(r => ({ t: r.t, s: fmtScore(r.s) })))}`;
    if (!await confirmBox({ title: t('reply.all.title', { n: rows.length }), text, ok: t('reply.all.ok') }) || st !== rs) return;
    for (const r of rows) apply(st, r.id, r.s, st.mine.items[r.id]?.n || '');
    redraw();
    if (await commit(rows.map(r => r.id))) toast(t('toast.reply.sent', { n: rows.length }));
  },
};

// ── екран «Друзі» ─────────────────────────────────────────────────
// Фільтри живуть тут, а не у views.js: той імпортує цей модуль, а не навпаки.
const fr = { who: '', kind: 'all', tab: 'people', page: '' };
// #/friends/<id> — сторінка друга; без id — список людей (маршрут ставить це перед малюванням).
export const setFriendPage = id => { fr.page = id || ''; };
// Ключ — id друга, а він може збігтись зі службовим словом («constructor»):
// читаємо мапу лише через own-перевірку.
const cellOf = (r, id) => (Object.hasOwn(r.cells, id) ? r.cells[id] : null);
const chip = (act, v, on, label) => `<button class="chip ${on ? 'on' : ''}" data-act="${act}" data-v="${esc(v)}" aria-pressed="${on}">${label}</button>`;
const colName = c => c.name || t('fr.unsigned');
// Моя оцінка не з полиці, а зі списку друга — з позначкою, щоб їх не плутати.
const givenMark = r => (r.given ? ` <small class="fr-g" title="${t('fr.given.hint')}">${t('fr.given')}</small>` : '');

// Коментар у клітинці — значок і початок тексту; повний — у підказці й по кліку.
const frNote = n => `<button class="fr-n" data-act="fr-note" title="${esc(n)}" aria-expanded="false">${icon('chat')}<span class="cut">${esc(cutNote(n))}</span><span class="full">${esc(n)}</span></button>`;
// Два факти окремо: оцінка мого списку (з коментарем) і власна рекомендація друга
// (★, його оцінка й коментар). Підписи «оцінка» / «радить» — лише коли є обидва.
function facts(c) {
  // has — тайтл є в публічних списках друга (оцінку показуємо); зірка — лише коли він його радить
  const mine = !!(c.s || c.n), has = c.has ?? c.rec, both = mine && has;
  const star = `<span class="fr-rec" title="${t('fr.rec')}" aria-label="${t('fr.rec')}">${icon('starFill')}</span>`;
  return `${mine ? `<span class="fr-l">${both ? `<i>${t('fr.l.score')}</i>` : ''}${c.s ? `<span class="fr-s">${fmtScore(c.s)}</span>` : ''}${c.n ? frNote(c.n) : ''}</span>` : ''}${
    has ? `<span class="fr-l rec">${both ? `<i>${t(c.rec ? 'fr.l.rec' : 'fr.l.own')}</i>` : ''}${c.rec ? star : ''}${c.rs ? `<span class="fr-s">${fmtScore(c.rs)}</span>` : ''}${c.rn ? frNote(c.rn) : ''}</span>` : ''}`;
}
// На телефоні стовпців друзів немає: ті самі оцінки йдуть рядками під назвою
// (.fr-stack, перемикає CSS), тож таблицю не треба гортати вбік.
function frRow(r, cols, showAvg) {
  // тайтла немає на полиці — запам'ятовуємо для перегляду й дії take (за data-id)
  if (!r.have) remember({ id: r.id, type: r.k === 'movie' ? 'movie' : 'series', kind: r.k, title: r.t, year: r.y });
  const cells = cols.map(c => [c, cellOf(r, c.id)]);
  const own = `${r.mine ? `<span>${t('fr.me')} <span class="fr-s me">${fmtScore(r.mine)}</span>${givenMark(r)}</span>` : ''}${showAvg && r.n ? `<span>${t('fr.avg')} <span class="fr-s avg">${fmtScore(r.avg)}</span></span>` : ''}`;
  return `<tr class="fr-row" data-id="${esc(r.id)}" data-act="${r.have ? 'open' : 'preview'}" tabindex="0">
    <th scope="row" class="fr-t"><div>${ph(r.id, r.t, 'small')}<span><b>${esc(r.t)}</b><small>${esc([kindLabel(r.k), r.y].filter(Boolean).join(' · '))}</small></span>
      ${r.have ? '' : `<button class="rb" data-act="take" title="${t('take')}" aria-label="${t('take')}">${icon('plus')}</button>`}</div>
      <div class="fr-stack">${own ? `<p class="fr-own">${own}</p>` : ''}${cells.filter(([, c]) => c).map(([f, c]) => `<p><strong>${esc(colName(f))}</strong>${facts(c)}</p>`).join('')}</div></th>
    <td class="fr-c me"><span class="fr-s">${r.mine ? fmtScore(r.mine) : ''}</span>${givenMark(r)}</td>
    ${cells.map(([, c]) => `<td class="fr-c">${c ? facts(c) : ''}</td>`).join('')}
    ${showAvg ? `<td class="fr-c avg"${r.n ? ` title="${esc(t('fr.avg.n', { n: r.n }))}"` : ''}><span class="fr-s">${r.n ? fmtScore(r.avg) : ''}</span></td>` : ''}</tr>`;
}

// Секція картки одразу під «Моя оцінка»: у кого з друзів цей тайтл теж є. Згорнуто —
// імена з оцінками одним рядком; розгорнуто — оцінка, статус, позначка й коментар
// кожного, окремо — його оцінка мого списку, коли вона інша. Ім'я веде на сторінку
// друга. Та сама секція — у перегляді тайтла, якого на полиці ще немає.
let factsOpen = '';   // id тайтла, де список розгорнуто: картка перемальовується, а стан лишається
const sc = v => (v ? fmtScore(v) : '—');
function friendsBlock(id) {
  const c = socialCache.get(), list = friendFacts({ id, friends: friends.raw(), replies: c.replies, recs: c.recs, names: c.names });
  if (!list.length) return '';
  const open = factsOpen === id, nm = f => esc(f.name || t('fr.unsigned'));
  const brief = list.slice(0, 4).map(f => `<span>${nm(f)} <b>${sc(f.s || f.rs)}</b></span>`).join('') + (list.length > 4 ? `<span>+${list.length - 4}</span>` : '');
  // моя оцінка зі списку друга, коли на полиці її немає — щоб було з чим порівняти
  const given = store.get(id)?.score ? 0 : ownOf(givenScores(outbox.all()), id) || 0;
  const mark = m => (m ? `<span class="badge ${m} static">${t(m === 'rec' ? 'fr.rec' : 'fr.anti')}</span>` : '');
  const row = f => `<li><p><a href="#/friends/${esc(f.fid)}">${nm(f)}</a><b class="fr-s">${sc(f.s || f.rs)}</b>${f.st ? `<span class="fr-st"><i class="dot st-${f.st}"></i>${statusLabel(f.st)}</span>` : ''}${mark(f.mark)}</p>
      ${f.n ? `<blockquote>${esc(f.n)}</blockquote>` : ''}
      ${(f.rs && f.s && f.rs !== f.s) || f.rn ? `<p class="fr-rep">${t('fr.rep')}${f.rs && f.rs !== f.s ? ` <b>${fmtScore(f.rs)}</b>` : ''}${f.rn ? ` — ${t('quote', { x: esc(f.rn) })}` : ''}</p>` : ''}</li>`;
  return `<section class="fr-card ${open ? 'open' : ''}"><button class="fr-sum" data-act="fr-facts" data-v="${esc(id)}" aria-expanded="${open}">
      <h3>${t('nav.friends')} <small>${list.length}</small></h3><span class="fr-brief">${brief}</span>${icon('chevR')}</button>
    <div class="fr-facts">${given ? `<p class="fr-mine"><b>${t('fr.me')}</b><span class="fr-s">${fmtScore(given)}</span>${givenMark({ given: true })}</p>` : ''}<ul>${list.map(row).join('')}</ul></div></section>`;
}
// Значок на плитці бібліотеки: у скількох друзів цей тайтл теж є. Рахуємо раз на малювання.
let countsMemo = null;
export function friendCount(id) {
  if (!countsMemo) {
    const c = socialCache.get();
    countsMemo = friendCounts({ friends: friends.raw(), replies: c.replies, recs: c.recs });
    queueMicrotask(() => { countsMemo = null; });
  }
  return countsMemo.get(id) || 0;
}
setCardExtra(friendsBlock);

// «Усі оцінки» з картки тайтла: після малювання екрана підводимо до його рядка й
// на мить підсвічуємо. Відкладено, бо маршрут після малювання гортає сторінку вгору.
let focusId = '';
function showFocus() {
  if (!focusId) return;
  setTimeout(() => {
    const id = focusId;
    focusId = '';
    const row = [...app.querySelectorAll('.fr-row')].find(el => el.dataset.id === id);
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    row.classList.add('flash');
    setTimeout(() => row.classList.remove('flash'), 2200);
  }, 0);
}

// Хто бачить оцінки друзів — просто на екрані, а не лише в «Керувати друзями».
// Без входу перемикач нічого не дає: кажемо, навіщо входити.
function visLine() {
  if (!cloud.available) return '';
  if (!cloud.user) return `<p class="fr-vis">${icon('user')}<span>${t('fr.vis.signin')}</span><button class="btn sm" data-act="signin">${t('menu.signin')}</button></p>`;
  const open = !!prefs.get('social')?.open;
  return `<p class="fr-vis ${open ? 'open' : ''}">${icon(open ? 'globe' : 'user')}<span>${t(open ? 'fr.vis.open' : 'fr.vis.closed')}</span><button class="btn sm" data-act="fr-open">${t('fr.vis.change')}</button></p>`;
}

function renderTable(top) {
  const c = socialCache.get(), tb = tableOf(c);
  // Відкрили екран — усе, що було, вважаємо баченим (зберігаємо лише коли є що, а з
  // входом — коли налаштування вже приїхали з хмари; тоді екран перемалюється сам).
  if (unseenCount(tb, c.replies, seenAt()) > 0 && ready('prefs')) {
    markingSeen = true;
    try { prefs.save('seen', { seenAt: seenStamp(tb, c.replies, Date.now()) }); } finally { markingSeen = false; }
  }
  if (!tb.cols.some(x => x.id === fr.who)) fr.who = '';   // друга видалили
  const cols = fr.who ? tb.cols.filter(x => x.id === fr.who) : tb.cols;
  const rows = tb.rows.filter(r => (!fr.who || cellOf(r, fr.who)) && (fr.kind === 'all' || r.k === fr.kind));
  // Середня друзів має сенс лише для кількох: з однією людиною вона її повторює.
  const showAvg = cols.length > 1;
  const head = top(`${rows.length} ${tn('title', rows.length)}`);
  if (!tb.rows.length) {
    focusId = '';
    app.innerHTML = `${head}<div class="empty">${icon('user')}<b>${t('fr.table.empty')}</b><p>${t('fr.have.text')}</p></div>`;
    return;
  }
  // Спершу мої тайтли, далі — те, чого в мене немає, а друзі радять.
  const body = list => list.map(r => frRow(r, cols, showAvg)).join(''), recOnly = rows.filter(r => r.only);
  app.innerHTML = `${head}
    <div class="chips fr-chips">${chip('fr-who', '', !fr.who, t('fr.all'))}${tb.cols.map(x => chip('fr-who', x.id, fr.who === x.id, esc(colName(x)))).join('')}</div>
    <div class="chips fr-chips">${['all', ...KIND_IDS].map(k => chip('fr-kind', k, fr.kind === k, k === 'all' ? t('all.kinds') : t('kinds.' + k))).join('')}</div>
    ${rows.length ? `<div class="fr-wrap"><table class="fr-table"><thead><tr><th scope="col" class="fr-t">${t('fr.title')}</th><th scope="col" class="fr-c">${t('fr.me')}</th>
      ${cols.map(x => `<th scope="col" class="fr-c" title="${esc(colName(x))}"><span>${esc(colName(x))}</span></th>`).join('')}
      ${showAvg ? `<th scope="col" class="fr-c avg" title="${t('fr.avg.hint')}"><abbr title="${t('fr.avg.hint')}">${t('fr.avg')}</abbr></th>` : ''}</tr></thead>
      <tbody>${body(rows.filter(r => !r.only))}${recOnly.length ? `<tr class="fr-sub"><th scope="colgroup" colspan="${cols.length + 2 + showAvg}"><span>${t('fr.sub.recs')}</span></th></tr>${body(recOnly)}` : ''}</tbody></table></div>`
      : `<div class="empty small"><b>${t('fr.none')}</b></div>`}`;
  showFocus();
}


// ── люди ──────────────────────────────────────────────────────────
const who = p => esc(p.name || t('fr.unsigned'));
const face = p => `<span class="avatar">${esc((p.name || '?').trim()[0]?.toUpperCase() || '?')}</span>`;
const peopleNow = c => peopleView({ friends: friends.raw(), replies: c.replies, followers: c.followers, recs: c.recs, cols: c.cols, names: c.names, entries: store.list(), seenAt: seenAt() });
// Порожній екран: як додати першого друга; є чим ділитись — посилання копіюємо просто звідси.
const emptyPeople = () => `<div class="empty">${icon('user')}<b>${t('fr.empty.title')}</b>
  <ol class="fr-steps"><li>${t('fr.step.1')}</li><li>${t('fr.step.2')}</li><li>${t('fr.step.3')}</li></ol><p>${t('fr.empty.text')}</p>
  ${store.list().some(e => e.rec) ? `<button class="btn primary" data-act="sh-copy" data-v="">${icon('link')}${t('fr.empty.copy')}</button>`
    : `<button class="btn primary" data-act="go" data-v="share">${icon('share')}${t('nav.share')}</button>`}</div>`;
function renderPeople(top) {
  const v = peopleNow(socialCache.get());
  const sub = p => (p.snap ? t('fr.snap') : `${p.lists} ${tn('list', p.lists)} · ${p.shared ? `${p.shared} ${tn('shared', p.shared)}` : t('fr.shared.none')}`);
  const row = (p, i) => `<li><a class="pp-row" href="#/friends/${esc(p.id)}"><span class="pp-n">${i + 1}</span>${face(p)}
    <span class="pp-main"><b>${who(p)}${p.fresh ? `<i class="pp-new" title="${t('fr.fresh')}"></i>` : ''}</b><small>${sub(p)}</small></span>${icon('chevR')}</a></li>`;
  // хто додав мене чи оцінив мої списки: додати у відповідь або прибрати з підказок
  const hint = (p, text) => `<li class="pp-row">${face(p)}<span class="pp-main"><b>${who(p)}</b><small>${text}</small></span>
    <button class="btn sm primary" data-act="friend-keep" data-v="${esc(p.id)}">${icon('plus')}${t('fr.add')}</button>
    <button class="btn sm" data-act="fr-mute" data-v="${esc(p.id)}">${t('fr.hide')}</button></li>`;
  const any = v.friends.length || v.followers.length || v.raters.length;
  app.innerHTML = `${top(v.friends.length ? `${v.friends.length} ${tn('friend', v.friends.length)}` : '')}
    ${v.friends.length ? `<ol class="pp-list">${v.friends.map(row).join('')}</ol>` : any ? `<p class="muted pp-none">${t('fr.none.yet')}</p>` : emptyPeople()}
    ${v.followers.length ? `<h2 class="pp-h">${t('fr.added.you')}</h2><ul class="pp-list">${v.followers.map(p => hint(p, t('fr.added.you.text'))).join('')}</ul>` : ''}
    ${v.raters.length ? `<h2 class="pp-h">${t('fr.raters')}</h2><ul class="pp-list">${v.raters.map(p => hint(p, t('fr.rated.n', { n: `${p.n} ${tn('title', p.n)}` }))).join('')}</ul>` : ''}
    ${v.hidden.length ? `<details class="pp-hidden"><summary>${t('fr.hidden')} <small>${v.hidden.length}</small></summary><ul class="pp-list">${v.hidden.map(p =>
      `<li class="pp-row">${face(p)}<span class="pp-main"><b>${who(p)}</b></span><button class="btn sm" data-act="fr-restore" data-v="${esc(p.id)}">${icon('refresh')}${t('restore')}</button></li>`).join('')}</ul></details>` : ''}`;
}

// Сторінка друга: усі його публічні списки (кожен відкриває звичайну сторінку
// списку) і спільне — тайтли, які є і в мене, з обома оцінками поруч.
function renderFriend(id) {
  const f = friends.get(id);
  if (!f?.friend) { location.hash = '#/friends'; return; }
  const c = socialCache.get(), snap = f.kind === 'snap', loaded = snap || Object.hasOwn(c.recs, id);
  const items = snap ? f.items || [] : ownOf(c.recs, id) || [], rep = snap ? null : ownOf(c.replies, id);
  const name = ownOf(c.names, id) || rep?.name || f.name, p = { name };
  const lists = snap ? [] : friendLists({ items, cols: ownOf(c.cols, id) }), shared = sharedTitles(store.list(), items);
  if (!loaded) pullRecs({ id, uid: id });
  const href = l => (l.kind === 'rec' ? `#u=${id}` : l.kind === 'anti' ? antiHash(id) : listHash(id, l.name, l.key));
  const label = l => (l.kind === 'rec' ? `${icon('starFill')}${t('fr.list.rec')}` : l.kind === 'anti' ? `${icon('ban')}${t('fr.list.anti')}` : `${icon('folder')}${esc(l.name)}`);
  const rated = Object.keys(rep?.items || {}).length;
  const mark = m => (m ? `<span class="badge ${m} static">${t(m === 'rec' ? 'fr.rec' : 'fr.anti')}</span>` : '');
  const sc = v => (v ? fmtScore(v) : '—');
  // у знімка посилання немає: його тайтли показуємо просто тут
  const snapRows = snap ? items.map(x => { remember({ id: x.id, type: x.k === 'movie' ? 'movie' : 'series', kind: x.k, title: x.t, year: x.y, rec: x });
    return `<li class="fr-sh" data-id="${esc(x.id)}" data-act="${store.get(x.id) ? 'open' : 'preview'}" tabindex="0">${ph(x.id, x.t, 'small')}<span class="fr-sh-t"><b>${esc(x.t)}</b><small>${esc([kindLabel(x.k), x.y].filter(Boolean).join(' · '))}</small></span>
      <span class="fr-sh-s"><span><b>${sc(x.s)}</b></span></span></li>`; }).join('') : '';
  app.innerHTML = `<a class="pp-back" href="#/friends">${icon('chevL')}${t('nav.friends')}</a>
    <header class="page-head pp-head">${face(p).replace('avatar', 'avatar lg')}<h1>${who(p)}</h1>
      <span class="count">${snap ? t('fr.snap') : loaded ? `${lists.length} ${tn('list', lists.length)} · ${shared.length} ${tn('shared', shared.length)}` : ''}</span></header>
    ${rated ? `<p class="fr-vis">${icon('chat')}<span>${t('fr.page.rated', { n: `${rated} ${tn('title', rated)}` })}</span><button class="btn sm" data-act="fr-who-table" data-v="${esc(id)}">${t('fr.page.rated.go')}</button></p>` : ''}
    ${snap ? `<h2 class="pp-h">${esc(f.lists[0] || t('fr.list.rec'))} <small>${items.length}</small></h2><ul class="fr-shared">${snapRows}</ul>`
    : `<h2 class="pp-h">${t('fr.lists')}</h2>
      ${!loaded ? `<p class="muted pp-none">${t('fr.lists.loading')}</p>` : lists.length ? `<ul class="pp-list">${lists.map(l =>
        `<li><a class="pp-row" href="${esc(href(l))}"><span class="pp-ic">${label(l)}</span><span class="grow"></span><small>${l.n} ${tn('title', l.n)}</small>${icon('chevR')}</a></li>`).join('')}</ul>`
        : `<p class="muted pp-none">${t('fr.lists.none')}</p>`}`}
    ${!snap && shared.length ? `<h2 class="pp-h">${t('fr.shared')} <small>${shared.length}</small></h2><ul class="fr-shared">${shared.map(r =>
      `<li class="fr-sh" data-id="${esc(r.id)}" data-act="open" tabindex="0">${ph(r.id, r.t, 'small')}<span class="fr-sh-t"><b>${esc(r.t)}</b><small>${esc([kindLabel(r.k), r.y].filter(Boolean).join(' · '))}</small></span>
        <span class="fr-sh-s"><span>${who(p)} <b>${sc(r.s)}</b>${r.st ? `<i class="dot st-${r.st}" title="${statusLabel(r.st)}"></i>` : ''}${mark(r.mark)}</span><span>${t('fr.me')} <b class="me">${sc(r.mine)}</b></span></span></li>`).join('')}</ul>` : ''}
    <div class="pp-foot"><button class="chip danger" data-act="fr-del" data-v="${esc(id)}">${icon('trash')}${t(snap ? 'fr.snap.del' : 'fr.remove')}</button></div>`;
}

export function renderFriends() {
  if (fr.page) return renderFriend(fr.page);
  const tab = (v, label) => `<button class="${fr.tab === v ? 'on' : ''}" data-act="fr-tab" data-v="${v}" role="tab" aria-selected="${fr.tab === v}">${label}</button>`;
  const top = count => `<header class="page-head"><h1>${t('nav.friends')}</h1><span class="count">${count}</span><span class="grow"></span>
    <div class="seg fr-tabs" role="tablist">${tab('people', t('fr.tab.people'))}${tab('table', t('fr.tab.table'))}</div></header>${visLine()}`;
  if (fr.tab === 'table') renderTable(top);
  else {
    // Спершу малюємо (крапки «нове» ще видно цього разу), потім вважаємо все баченим,
    // як і в таблиці; запис іде з markingSeen і нового малювання не викликає.
    renderPeople(top);
    const c = socialCache.get(), tb = tableOf(c);
    if (unseenCount(tb, c.replies, seenAt()) > 0 && ready('prefs')) {
      markingSeen = true;
      try { prefs.save('seen', { seenAt: seenStamp(tb, c.replies, Date.now()) }); } finally { markingSeen = false; }
    }
  }
}

// ── дії екрана «Друзі» ────────────────────────────────────────────
const SNAP_ID = /^s[0-9a-f]{8}$/;   // id знімка (snapId): його тайтлів уже нема, повернути не можна
const manageDone = () => socialRedraw();
const friendName = (id, f) => { const c = socialCache.get(); return ownOf(c.names, id) || ownOf(c.replies, id)?.name || f.name || t('fr.unsigned'); };

Object.assign(friendActions, {
  'fr-who': v => { fr.who = v; renderFriends(); },
  'fr-kind': v => { fr.kind = v; renderFriends(); },
  'fr-tab': v => { fr.tab = v === 'table' ? 'table' : 'people'; renderFriends(); },
  // зі сторінки друга — до таблиці з його оцінками моїх списків
  'fr-who-table': v => { Object.assign(fr, { tab: 'table', who: v, kind: 'all' }); location.hash = '#/friends'; },
  // Прибрати з підказок «Тебе додали» / «Оцінили твої списки»; повернути — зі списку прихованих.
  'fr-mute': v => {
    if (staleStop()) return;
    const c = socialCache.get(), was = friends.get(v), name = was?.name || ownOf(c.followers, v)?.name || ownOf(c.replies, v)?.name || '';
    friends.save(v, { uid: v, name, kind: 'live', follow: false, kept: false, friend: false, hide: true, added: was?.added || Date.now(), lists: [] });
    manageDone();
    toast(t('fr.muted', { name: name || t('fr.unsigned') }), { label: t('restore'), action: () => { if (staleStop()) return; friends.save(v, { hide: false }); manageDone(); } });
  },
  // Розгорнути / згорнути друзів у картці: на місці, без перемальовування картки.
  'fr-facts': (v, el) => {
    factsOpen = factsOpen === v ? '' : v;
    el.closest('.fr-card').classList.toggle('open', factsOpen === v);
    el.setAttribute('aria-expanded', String(factsOpen === v));
    return 'keep';
  },
  'fr-note': (v, el) => { el.setAttribute('aria-expanded', String(el.classList.toggle('open'))); },
  // «Усі оцінки» з картки: закриваємо її й показуємо рядок цього тайтла без фільтрів.
  'fr-all': v => {
    Object.assign(fr, { who: '', kind: 'all', tab: 'table' });
    focusId = v;
    if (location.hash === '#/friends') { closeOverlay(); renderFriends(); } else location.hash = '#/friends';
  },
  // До першого знімка з хмари локальний перемикач може бути застарілим: перемкнувши
  // його, опублікували б не те, що людина бачить на інших пристроях. Відкрити оцінки
  // всім — лише після підтвердження, яке каже, що саме стане видно; закрити — одразу.
  'fr-open': async () => {
    if (!cloud.user) return;
    if (!ready('prefs')) { syncingToast(); return; }
    const open = !!prefs.get('social')?.open;
    if (!open) {
      const { people, scores } = replyStats(socialCache.get().replies);
      const now = scores ? ` ${t('fr.open.ask.n', { people: `${people} ${tn('person', people)}`, scores: `${scores} ${tn('score', scores)}` })}` : '';
      if (!await confirmBox({ title: t('fr.open.ask.title'), text: t('fr.open.ask') + now, ok: t('fr.open.ok') }) || !cloud.user || !ready('prefs')) return;
    }
    prefs.save('social', { open: !open });
    manageDone();
    toast(t(open ? 'fr.open.off' : 'fr.open.on'), { ms: 4200 });
  },
  // Сховати — це лише прибрати стовпець (повертається з прихованих разом з оцінками
  // й запам'ятаним: воно лишається на мітці видалення — friendTomb).
  // Видалити оцінки людини з хмари — окремий свідомий вибір галочкою; коли зараз це
  // неможливо (немає входу чи мережі, запис не пройшов), кажемо про це прямо.
  'fr-del': async v => {
    const f = friends.get(v);
    if (!f || staleStop()) return;
    const name = friendName(v, f);
    if (f.kind === 'snap') {
      // знімок повернути не можна: його тайтли лежать лише в цьому записі
      if (!await confirmBox({ title: t('fr.snap.del.title'), text: t('fr.snap.del.text'), ok: t('fr.snap.del'), danger: true })) return;
      if (staleStop()) return;   // поки питали, стан міг змінитись
      friends.remove(v);
      socialCache.set(prunedCache());
      if (fr.page === v) location.hash = '#/friends'; else manageDone();
      return;
    }
    const res = await confirmBox({ title: t('fr.hide.title', { name }), text: t('fr.hide.text'), ok: t('fr.hide'), check: { label: t('fr.hide.check'), ok: t('fr.hide.del'), danger: true } });
    if (!res || staleStop()) return;
    friends.remove(v);
    socialCache.set(prunedCache());
    cloud.unfollow(v).catch(e => console.warn('прибрати з друзів', e));   // у людини зникає «тебе додали»
    if (fr.page === v) location.hash = '#/friends'; else manageDone();
    if (!res.checked) { toast(t('fr.hide.done', { name }), { ms: 4200 }); return; }
    // ok: true — видалено; null — за 8 с підтвердження не дочекались, але запит лишився
    // в черзі й дійде сам (казати «не видалено» було б неправдою); false — не видаляли.
    let ok = false;
    if (cloud.user && navigator.onLine !== false) {
      try {
        ok = await Promise.race([cloud.deleteReply(cloud.user.uid, v).then(() => true), new Promise(done => setTimeout(() => done(null), 8000))]);
      } catch (e) { console.warn('видалення відповіді', e); }
    }
    toast(t(ok ? 'fr.hide.deleted' : ok === null ? 'fr.hide.unsure' : 'fr.hide.kept', { name }), { ms: ok ? 4200 : 8000 });
  },
  // Мітка видалення імені не має: ім'я підтягнеться з відповіді, коли вона є (friendTable).
  // Запам'ятане в людини (kept, lists) мітка зберегла — повертаємо його й знову показуємо.
  'fr-restore': v => {
    if (staleStop()) return;
    const hid = friends.get(v);
    if (hid?.hide) { friends.save(v, { hide: false }); return manageDone(); }   // лише прибраний з підказок
    const gone = friends.raw().find(f => f.id === v && f.deleted && !SNAP_ID.test(v));
    if (!gone) return;
    const was = hasKept(gone);   // був другом — повертається другом, разом зі своїми списками
    friends.save(v, { uid: v, name: '', kind: 'live', follow: was, kept: !!gone.kept, friend: was, lists: gone.lists || [], added: Date.now() });
    if (was) { pullRecs({ id: v, uid: v }); cloud.follow(v).catch(e => console.warn('додати в друзі', e)); }
    manageDone();
  },
});
