// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickMode, parseReturn, hasDriveScope, tokenFresh, maySilent, silentMode, signinAfterTry, jwtSub, jwtClaim, sameAccount, parseFile, fileBody, needsUpload, covered, pickDuplicates, byName, enabledFor, legacyOpen, storedMode, storedMoved, withoutMarker, hasMarker, headerState, fallbackMode, againPlan, canSaveMode } from '../js/drivesync.js';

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

test('storedMode: лише свій запис і відомий режим', () => {
  assert.equal(storedMode({ uid: 'u1', mode: 'drive' }, 'u1'), 'drive');
  assert.equal(storedMode({ uid: 'u1', mode: 'local' }, 'u1'), 'local');
  assert.equal(storedMode({ uid: 'u2', mode: 'drive' }, 'u1'), '');        // інша людина
  assert.equal(storedMode({ uid: 'u1', mode: 'migrate' }, 'u1'), '');
  for (const bad of [null, undefined, 'drive', 7, []]) assert.equal(storedMode(bad, 'u1'), '');
});

test('fallbackMode: збережений режим не міняється, без нього — за відомим станом', () => {
  const data = { firestoreHasData: true, marker: false };
  for (const legacyOpen of [true, false]) {
    assert.deepEqual(fallbackMode({ stored: 'drive', known: data, legacyOpen }), { mode: 'drive', save: false, moved: false });
    assert.deepEqual(fallbackMode({ stored: 'local', known: data, legacyOpen }), { mode: 'local', save: false, moved: false });
    assert.deepEqual(fallbackMode({ stored: 'local', known: null, legacyOpen }), { mode: 'local', save: false, moved: false });
  }
  assert.deepEqual(fallbackMode({ stored: 'legacy', known: data, legacyOpen: true }), { mode: 'legacy', save: false, moved: false });
  // Після дати вимкнення legacy не синхронізується, але збережене не переписуємо.
  assert.deepEqual(fallbackMode({ stored: 'legacy', known: null, legacyOpen: false }), { mode: 'local', save: false, moved: false });
  // Без збереженого, стан відомий.
  assert.deepEqual(fallbackMode({ stored: '', known: data, legacyOpen: true }), { mode: 'legacy', save: true, moved: false });
  assert.deepEqual(fallbackMode({ stored: '', known: data, legacyOpen: false }), { mode: 'local', save: true, moved: false });
  assert.deepEqual(fallbackMode({ stored: '', known: { firestoreHasData: true, marker: true }, legacyOpen: true }), { mode: 'local', save: true, moved: true });
  assert.deepEqual(fallbackMode({ stored: '', known: { firestoreHasData: false, marker: false }, legacyOpen: true }), { mode: 'local', save: true, moved: false });
  // Нічого не відомо (офлайн чи крок 1 не вдався).
  assert.deepEqual(fallbackMode({ stored: '', known: null, legacyOpen: true }), { mode: 'legacy', save: false, moved: false });
  assert.deepEqual(fallbackMode({ stored: '', known: null, legacyOpen: false }), { mode: 'local', save: false, moved: false });
});

test('storedMoved: лише свій local із moved: true; старий запис без поля — ні', () => {
  assert.equal(storedMoved({ uid: 'u1', mode: 'local', moved: true }, 'u1'), true);
  assert.equal(storedMoved({ uid: 'u1', mode: 'local' }, 'u1'), false);            // запис до цієї зміни
  assert.equal(storedMoved({ uid: 'u1', mode: 'local', moved: false }, 'u1'), false);
  assert.equal(storedMoved({ uid: 'u1', mode: 'local', moved: 'yes' }, 'u1'), false);
  assert.equal(storedMoved({ uid: 'u2', mode: 'local', moved: true }, 'u1'), false); // інша людина
  assert.equal(storedMoved({ uid: 'u1', mode: 'drive', moved: true }, 'u1'), false);
  for (const bad of [null, undefined, 'local', 7, []]) assert.equal(storedMoved(bad, 'u1'), false);
  // новий запис не ламає storedMode
  assert.equal(storedMode({ uid: 'u1', mode: 'local', moved: true }, 'u1'), 'local');
});

test('fallbackMode: збережений local із moved без мережі лишається застарілим', () => {
  for (const legacyOpen of [true, false]) {
    assert.deepEqual(fallbackMode({ stored: 'local', moved: true, known: null, legacyOpen }), { mode: 'local', save: false, moved: true });
    // старий запис без moved — як раніше
    assert.deepEqual(fallbackMode({ stored: 'local', known: null, legacyOpen }), { mode: 'local', save: false, moved: false });
    // відома позначка робить local застарілим і без збереженого moved
    assert.deepEqual(fallbackMode({ stored: 'local', known: { firestoreHasData: true, marker: true }, legacyOpen }), { mode: 'local', save: false, moved: true });
  }
  // moved стосується лише збереженого local
  assert.deepEqual(fallbackMode({ stored: 'legacy', moved: true, known: null, legacyOpen: false }), { mode: 'local', save: false, moved: false });
  assert.deepEqual(fallbackMode({ stored: 'drive', moved: true, known: null, legacyOpen: true }), { mode: 'drive', save: false, moved: false });
});

test('againPlan: той самий режим — нічого, лише local бере moved зі щойно прочитаної позначки', () => {
  // мережа зʼявилась, local і далі local, а позначка тепер відома — moved стає true
  assert.equal(againPlan({ mode: 'local', current: 'local', moved: false, marker: true }), 'mark');
  // сервер каже, що позначки немає — moved знімається лише так
  assert.equal(againPlan({ mode: 'local', current: 'local', moved: true, marker: false }), 'mark');
  assert.equal(againPlan({ mode: 'local', current: 'local', moved: true, marker: true }), 'keep');
  assert.equal(againPlan({ mode: 'local', current: 'local', moved: false, marker: false }), 'keep');
  assert.equal(againPlan({ mode: 'legacy', current: 'legacy', moved: false, marker: false }), 'keep');
  assert.equal(againPlan({ mode: 'drive', current: 'drive', moved: false, marker: false }), 'keep');
  assert.equal(againPlan({ mode: 'local', current: 'legacy', moved: false, marker: true }), 'restart');
  assert.equal(againPlan({ mode: 'migrate', current: 'local', moved: true, marker: false }), 'restart');
});

test('canSaveMode: local не перезаписує drive', () => {
  assert.equal(canSaveMode('drive', 'local'), false);
  assert.equal(canSaveMode('drive', 'drive'), true);
  assert.equal(canSaveMode('legacy', 'local'), true);
  assert.equal(canSaveMode('', 'local'), true);
  assert.equal(canSaveMode('local', 'drive'), true);
});

test('позначка переходу не потрапляє в prefs', () => {
  const recs = [{ id: 'social', open: true, updated: 1 }, { id: 'storage', mode: 'drive', updated: 2 }, null, { id: 'lists', updated: 3 }];
  assert.deepEqual(withoutMarker(recs).map(r => r?.id), ['social', undefined, 'lists']);
  assert.deepEqual(withoutMarker([{ id: 'storage', deleted: true, updated: 5 }]), []);   // і мітка видалення теж
  assert.equal(hasMarker(recs), true);
  assert.equal(hasMarker([{ id: 'storage', mode: 'firestore' }]), false);
  assert.equal(hasMarker([{ id: 'social' }]), false);
  assert.equal(hasMarker(undefined), false);
  assert.deepEqual(withoutMarker(undefined), []);
});

test('headerState: стан Диска → шапка', () => {
  assert.equal(headerState('ok'), 'synced');
  assert.equal(headerState('syncing'), 'synced');
  assert.equal(headerState('paused'), 'paused');
  assert.equal(headerState('signin'), 'paused');
  assert.equal(headerState('offline'), 'offline');
  assert.equal(headerState('error'), 'error');
  assert.equal(headerState('off'), 'connecting');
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

test('maySilent: lastTry у майбутньому (годинник переводили) — як спроби не було', () => {
  const now = 1_000_000_000, ok = { signedIn: true, online: true, mode: 'drive', tok: null, now, lastTry: 0, triedThisLaunch: false, busy: false };
  assert.equal(maySilent({ ...ok, lastTry: now + 1 }), true);
  assert.equal(maySilent({ ...ok, lastTry: now + 86_400_000 }), true);
  // рівно зараз — спроба щойно була
  assert.equal(maySilent({ ...ok, lastTry: now }), false);
});

test('maySilent: запас — на запуску 10 хв наперед, при поверненні вкладки лише мертвий токен', () => {
  const now = 1_000_000_000, ok = { signedIn: true, online: true, mode: 'drive', now, lastTry: 0, triedThisLaunch: false, busy: false };
  const fiveLeft = { token: 't', exp: now + 300000 };
  // типово (запуск) — запас 10 хв: токену лишилось 5 хв — уже поновлюємо
  assert.equal(maySilent({ ...ok, tok: fiveLeft }), true);
  assert.equal(maySilent({ ...ok, tok: fiveLeft, margin: 600000 }), true);
  // повернення вкладки — запас 0: живий токен не чіпаємо, мертвий — так
  assert.equal(maySilent({ ...ok, tok: fiveLeft, margin: 0 }), false);
  assert.equal(maySilent({ ...ok, tok: { token: 't', exp: now }, margin: 0 }), true);
  assert.equal(maySilent({ ...ok, tok: null, margin: 0 }), true);
});

test('silentMode: аварійне повернення — нічого; відомий режим — він; до входу — лише збережений drive', () => {
  // під аварійним поверненням нова схема мовчить за будь-якого режиму
  assert.equal(silentMode({ mode: 'drive', rollback: true, enabled: true, stored: 'drive' }), '');
  assert.equal(silentMode({ mode: '', rollback: true, enabled: true, stored: 'drive' }), '');
  // режим уже вибрано в цьому сеансі — береться він, а не збережений
  assert.equal(silentMode({ mode: 'drive', rollback: false, enabled: true, stored: 'drive' }), 'drive');
  assert.equal(silentMode({ mode: 'legacy', rollback: false, enabled: true, stored: 'drive' }), 'legacy');
  assert.equal(silentMode({ mode: 'local', rollback: false, enabled: true, stored: 'drive' }), 'local');
  // ще до SDK Firebase: лише той, хто вже на Диску і кому схему досі ввімкнено
  assert.equal(silentMode({ mode: '', rollback: false, enabled: true, stored: 'drive' }), 'drive');
  assert.equal(silentMode({ mode: '', rollback: false, enabled: false, stored: 'drive' }), '');
  for (const stored of ['', 'legacy', 'local']) assert.equal(silentMode({ mode: '', rollback: false, enabled: true, stored }), '');
});

test('silentMode + maySilent: хто не на Диску — жодної спроби', () => {
  const now = 1_000_000_000, base = { signedIn: true, online: true, tok: null, now, lastTry: 0, triedThisLaunch: false, busy: false };
  for (const stored of ['', 'legacy', 'local'])
    assert.equal(maySilent({ ...base, mode: silentMode({ mode: '', rollback: false, enabled: true, stored }) }), false);
  assert.equal(maySilent({ ...base, mode: silentMode({ mode: '', rollback: true, enabled: true, stored: 'drive' }) }), false);
  assert.equal(maySilent({ ...base, mode: silentMode({ mode: '', rollback: false, enabled: true, stored: 'drive' }) }), true);
});

test('signinAfterTry: спроба цього запуску не дала живого токена — «потрібен вхід»', () => {
  const now = 1_000_000_000;
  assert.equal(signinAfterTry(true, null, now), true);
  assert.equal(signinAfterTry(true, { token: 't', exp: now - 1 }, now), true);
  // токен живий (спроба вдалась або його приніс звичайний вхід) — пауза не потрібна
  assert.equal(signinAfterTry(true, { token: 't', exp: now + 60000 }, now), false);
  // спроби не було — звичайна пауза
  assert.equal(signinAfterTry(false, null, now), false);
});

test('sameAccount: чужий або невідомий акаунт не проходить', () => {
  const jwt = sub => 'h.' + Buffer.from(JSON.stringify({ sub })).toString('base64url') + '.s';
  assert.equal(jwtSub(jwt('111')), '111');
  assert.equal(jwtSub('сміття'), '');
  assert.equal(sameAccount('111', jwt('111')), true);
  assert.equal(sameAccount('111', jwt('222')), false);
  assert.equal(sameAccount('', jwt('111')), false);
});

test('jwtClaim: токени як від Google — base64url з «-» і «_», без доповнення, UTF-8', () => {
  const sub = '108234567890123456789';                 // 21 цифра
  const nonce = '0123456789abcdef0123456789abcdef';    // 32 hex
  const name = 'Костянтин Коваленко ✓';
  const b64u = s => Buffer.from(s).toString('base64url');
  // Добираємо заповнювач, щоб стандартний base64 мав і «+», і «/», а довжина
  // давала потрібну кількість «=» (0, 1 або 2) — ці «=» в base64url відкинуто.
  const make = pad => {
    for (let i = 0; i < 5000; i++) {
      const json = JSON.stringify({ iss: 'https://accounts.google.com', sub, nonce, name, x: '?>~'.repeat(i % 7) + i });
      const std = Buffer.from(json).toString('base64');
      const want = (3 - Buffer.byteLength(json) % 3) % 3;
      if (want === pad && std.includes('+') && std.includes('/')) return json;
    }
    throw new Error('не дібрали');
  };
  for (const pad of [0, 1, 2]) {
    const json = make(pad);
    const payload = b64u(json);
    assert.ok(payload.includes('-') && payload.includes('_') && !payload.includes('='));
    assert.equal(Buffer.from(json).toString('base64').endsWith('='.repeat(pad)), true);
    const tok = b64u(JSON.stringify({ alg: 'RS256', kid: 'k' })) + '.' + payload + '.' + b64u('підпис');
    assert.equal(jwtClaim(tok, 'sub'), sub);
    assert.equal(jwtClaim(tok, 'nonce'), nonce);
    assert.equal(jwtClaim(tok, 'name'), name);
    assert.equal(jwtSub(tok), sub);
    assert.equal(jwtClaim(tok, 'немає'), '');
  }
  const num = 'h.' + b64u(JSON.stringify({ sub: 12345, exp: 1 })) + '.s';
  for (const bad of ['', 'a.b', 'a.!!!.c', 'h.' + b64u('не json {') + '.s', 'h..s', null, undefined])
    assert.equal(jwtClaim(bad, 'sub'), '', String(bad));
  assert.equal(jwtClaim(num, 'sub'), '');
  assert.equal(jwtClaim(num, 'exp'), '');
});

test('файл: розбір, зіпсований і новіший за відомий', () => {
  assert.deepEqual(parseFile(fileBody([{ id: 'a', updated: 1 }])), { ok: true, recs: [{ id: 'a', updated: 1 }] });
  assert.deepEqual(parseFile('{не json'), { ok: false, reason: 'json' });
  assert.deepEqual(parseFile('{"v":1,"recs":{}}'), { ok: false, reason: 'json' });
  assert.deepEqual(parseFile('{"v":2,"recs":[]}'), { ok: false, reason: 'version' });
});

test('файл: приймається лише v === 1', () => {
  assert.deepEqual(parseFile('{"v":1,"recs":[]}'), { ok: true, recs: [] });
  assert.deepEqual(parseFile('{"v":7,"recs":[]}'), { ok: false, reason: 'version' });
  for (const v of ['', '"v":"1",', '"v":null,', '"v":0,', '"v":0.5,']) {
    assert.deepEqual(parseFile(`{${v}"recs":[]}`), { ok: false, reason: 'json' }, v);
  }
});

test('файл: кожен запис — обʼєкт із непорожнім рядковим id', () => {
  for (const recs of ['[null]', '[1]', '["a"]', '[{}]', '[{"id":""}]', '[{"id":5}]', '[{"id":"a"},null]', '[[]]']) {
    assert.deepEqual(parseFile(`{"v":1,"recs":${recs}}`), { ok: false, reason: 'json' }, recs);
  }
  assert.deepEqual(parseFile('{"v":1,"recs":[{"id":"a","deleted":true,"updated":3}]}').ok, true);
});

test('legacyOpen: дата, що не розбирається, — старий режим відкритий', () => {
  assert.equal(legacyOpen({ legacyUntil: '2027-13-45' }, Date.parse('2030-01-01')), true);
  assert.equal(legacyOpen({ legacyUntil: 'березень' }, Date.parse('2030-01-01')), true);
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

// --- Цикл звірки (js/drive.js) на підробці Диска в памʼяті ---

// Маленька пам'ять замість localStorage — своя на кожен «пристрій».
function memStorage() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
}
const setGlobal = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

// Підробний Диск із тими ж маршрутами, що й /__drive у tools/dev-server.mjs.
// Кожен запит відповідає в окремому кроці циклу подій і перед відповіддю
// підставляє localStorage того пристрою, чий це токен: так два пристрої
// можуть звірятися одночасно, не змішуючи свої сховища.
function fakeDrive(devices) {
  const files = new Map();   // id → { id, name, version, createdTime, content }
  const d = { files, devices, expired: false, writes: 0, calls: 0, nextId: 1 };
  const reply = (status, data) => ({
    ok: status >= 200 && status < 300, status,
    json: async () => data,
    text: async () => (typeof data === 'string' ? data : JSON.stringify(data)),
  });
  const meta = f => ({ id: f.id, name: f.name, version: String(f.version), createdTime: f.createdTime });
  // Важелі для перевірок: hang — наступний запит висить, доки його не оборве signal;
  // hold — наступний запит чекає на цю обіцянку; once401 — наступна відповідь 401;
  // onRequest(method, url) — викликається перед обробкою кожного запиту.
  d.fetch = async (url, opts = {}) => {
    assert.ok(opts.signal instanceof AbortSignal, 'запит без signal');
    const aborted = new Promise((_, rej) => {
      const fail = () => rej(new DOMException('aborted', 'AbortError'));
      if (opts.signal.aborted) fail(); else opts.signal.addEventListener('abort', fail);
    });
    aborted.catch(() => {});
    if (d.hang) { d.hang = false; await aborted; }
    const tok = /^Bearer (.+)$/.exec(opts.headers?.Authorization || '')?.[1];
    await new Promise(r => setImmediate(r));
    const hold = d.hold;
    d.hold = null;
    if (hold) await Promise.race([hold, aborted]);
    d.calls++;
    const ls = d.devices[tok];
    if (ls) setGlobal('localStorage', ls);
    if (d.once401) { d.once401 = false; return reply(401, { error: { code: 401 } }); }
    if (!ls || d.expired) return reply(401, { error: { code: 401 } });
    const u = new URL(url), method = opts.method || 'GET';
    d.onRequest?.(method, u);
    if (u.pathname === '/drive/v3/files') {
      if (method === 'GET') return reply(200, { files: [...files.values()].map(meta) });
      if (method === 'POST') {
        d.writes++;
        const f = { id: 'f' + d.nextId++, name: JSON.parse(opts.body).name, version: 1, createdTime: new Date(Date.now() + d.nextId).toISOString(), content: '' };
        files.set(f.id, f);
        return reply(200, meta(f));
      }
    }
    const one = /^\/(upload\/)?drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    const f = one && files.get(one[2]);
    if (!f) return reply(404, { error: { code: 404 } });
    if (one[1] && method === 'PATCH') { d.writes++; f.content = opts.body; f.version++; return reply(200, { id: f.id, version: String(f.version) }); }
    if (!one[1] && method === 'GET' && u.searchParams.get('alt') === 'media') return reply(200, f.content);
    if (!one[1] && method === 'DELETE') { d.writes++; files.delete(f.id); return reply(204); }
    return reply(404, { error: { code: 404 } });
  };
  d.file = name => [...files.values()].find(f => f.name === name);
  d.recs = name => JSON.parse(d.file(name).content).recs;
  return d;
}

test('drive: два пристрої сходяться, порожній не затирає, зіпсований файл не перезаписується', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const lsA = memStorage(), lsB = memStorage();
  const drv = fakeDrive({ tA: lsA, tB: lsB });
  setGlobal('localStorage', lsA);
  setGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} });
  setGlobal('navigator', { onLine: true });
  setGlobal('fetch', drv.fetch);
  const { makeSynced } = await import('../js/synced.js');
  const clean = r => (typeof r?.id === 'string' ? r : null);
  const device = (tag, ls) => {
    setGlobal('localStorage', ls);
    return Object.fromEntries(['entries', 'friends', 'listdefs', 'prefs'].map(n => [n, makeSynced(`${tag}.${n}`, clean)]));
  };
  const sA = device('a', lsA), sB = device('b', lsB);
  setGlobal('localStorage', lsA);
  const { drive: A } = await import('../js/drive.js?a');
  setGlobal('localStorage', lsB);
  const { drive: B } = await import('../js/drive.js?b');
  const tok = token => ({ token, exp: Date.now() + 3_600_000, sub: 's1' });
  const BASE = 'https://drive.test';
  const ids = recs => recs.map(r => r.id).sort();
  const pick = (recs, id) => recs.find(r => r.id === id);

  // A записує a1 → на Диску entries.json з a1
  setGlobal('localStorage', lsA);
  A.configure({ base: BASE, stores: sA });
  A.setToken(tok('tA'));
  const a1 = sA.entries.save('a1', { title: 'Перший' });
  assert.equal(await A.start('u1'), true);
  assert.equal(A.state, 'ok');
  assert.equal(A.synced('entries'), true);
  assert.deepEqual(drv.recs('entries.json'), [a1]);
  assert.equal(drv.files.size, 4);                                   // порожні сховища теж отримали файли
  assert.equal(await A.verify(), true);

  // B (порожній) звіряється → отримує a1, нічого не пише (лічильник PATCH не зріс)
  setGlobal('localStorage', lsB);
  B.configure({ base: BASE, stores: sB });
  B.setToken(tok('tB'));
  const writes = drv.writes;
  assert.equal(B.synced('entries'), false);
  assert.equal(await B.start('u1'), true);
  assert.deepEqual(sB.entries.raw(), [a1]);
  assert.equal(drv.writes, writes);
  assert.equal(B.synced('entries'), true);
  assert.equal(B.synced('prefs'), true);

  // Місцева зміна: dirty у збереженому стані, запис через 3 с, кілька змін — один запис
  const b0 = sB.entries.save('b0', { title: 'Нульовий' });
  assert.equal(JSON.parse(lsB.getItem('mws.drive.state')).files.entries.dirty, true);
  t.mock.timers.tick(2999);
  const b0b = sB.entries.save('b0', { title: 'Нульовий!' });
  t.mock.timers.tick(2999);
  await new Promise(r => setImmediate(r));
  assert.equal(drv.writes, writes);                                  // ще чекаємо
  t.mock.timers.tick(1);
  await B.syncNow();
  assert.equal(drv.writes, writes + 1);
  assert.equal(JSON.parse(lsB.getItem('mws.drive.state')).files.entries.dirty, false);
  assert.deepEqual(pick(drv.recs('entries.json'), 'b0'), b0b);
  assert.notDeepEqual(b0, b0b);
  setGlobal('localStorage', lsA);
  assert.equal(await A.syncNow(), true);

  // A і B змінюють різні записи й пишуть «одночасно» (B пише поверх A) → після ще однієї звірки A і ще однієї B
  //   в обох і на Диску — обидва записи з правильними updated
  setGlobal('localStorage', lsA);
  const a2 = sA.entries.save('a2', { title: 'Від A' });
  setGlobal('localStorage', lsB);
  const b1 = sB.entries.save('b1', { title: 'Від B' });
  setGlobal('localStorage', lsA);
  const pa = A.syncNow();
  setGlobal('localStorage', lsB);
  const pb = B.syncNow();
  assert.deepEqual(await Promise.all([pa, pb]), [true, true]);
  assert.equal(pick(drv.recs('entries.json'), 'a2'), undefined);     // B справді записав поверх A
  setGlobal('localStorage', lsA);
  assert.equal(await A.syncNow(), true);
  setGlobal('localStorage', lsB);
  assert.equal(await B.syncNow(), true);
  const all = ['a1', 'a2', 'b0', 'b1'];
  for (const recs of [sA.entries.raw(), sB.entries.raw(), drv.recs('entries.json')]) {
    assert.deepEqual(ids(recs), all);
    assert.deepEqual([pick(recs, 'a1'), pick(recs, 'a2'), pick(recs, 'b0'), pick(recs, 'b1')], [a1, a2, b0b, b1]);
  }

  // файл зіпсовано → syncNow() повертає false, drive.state === 'error', на Диску лишився той самий зіпсований вміст,
  //   у сховищі пристрою записи на місці
  const good = drv.file('entries.json').content;
  drv.file('entries.json').content = '{не json';
  drv.file('entries.json').version++;
  setGlobal('localStorage', lsA);
  const a3 = sA.entries.save('a3', { title: 'Після псування' });   // навіть із незаписаною зміною
  assert.equal(await A.syncNow(), false);
  assert.equal(A.state, 'error');
  assert.equal(drv.file('entries.json').content, '{не json');
  assert.deepEqual(ids(sA.entries.raw()), [...all, 'a3'].sort());
  assert.equal(A.synced('friends'), true);
  drv.file('entries.json').content = good;                           // людина відновила файл
  drv.file('entries.json').version++;
  assert.equal(await A.syncNow(), true);
  assert.deepEqual(pick(drv.recs('entries.json'), 'a3'), a3);

  // 401 → drive.state === 'paused'; після setToken із живим токеном syncNow() → true
  drv.expired = true;
  assert.equal(await A.syncNow(), false);
  assert.equal(A.state, 'paused');
  const calls = drv.calls;
  assert.equal(await A.syncNow(), false);                            // до нового токена в мережу не йдемо
  assert.equal(drv.calls, calls);
  drv.expired = false;
  A.setToken(tok('tA'));
  assert.equal(await A.syncNow(), true);
  assert.equal(A.state, 'ok');

  // Протухлий токен → у мережу не йдемо, пауза
  A.setToken({ token: 'tA', exp: Date.now() - 1, sub: 's1' });
  const calls2 = drv.calls;
  assert.equal(await A.syncNow(), false);
  assert.equal(A.state, 'paused');
  assert.equal(drv.calls, calls2);

  A.stop();
  B.stop();
  assert.equal(A.state, 'off');
});

// Один пристрій зі своїм localStorage і свіжим екземпляром drive.js. tag — імена
// сховищ і токен пристрою; mod — екземпляр модуля (свій на кожен запуск, бо модуль
// тримає стан). ls — готовий localStorage («перезапуск» того самого пристрою).
async function oneDevice(t, tag, { drv, mod = tag, ls = memStorage(), start = true } = {}) {
  setGlobal('localStorage', ls);
  setGlobal('document', { hidden: false, addEventListener() {}, removeEventListener() {} });
  setGlobal('navigator', { onLine: true });
  drv.devices['t' + tag] = ls;
  setGlobal('fetch', drv.fetch);
  const { makeSynced } = await import('../js/synced.js');
  const clean = r => (typeof r?.id === 'string' ? r : null);
  const s = Object.fromEntries(['entries', 'friends', 'listdefs', 'prefs'].map(n => [n, makeSynced(`${tag}.${n}`, clean)]));
  const { drive } = await import(`../js/drive.js?${mod}`);
  drive.configure({ base: 'https://drive.test', stores: s });
  if (!drive.token()) drive.setToken({ token: 't' + tag, exp: Date.now() + 3_600_000, sub: 's1' });
  t.after(() => drive.stop());
  if (start) assert.equal(await drive.start('u1'), true);
  return { drive, s, ls };
}
const ids = recs => recs.map(r => r.id).sort();
const sameRecs = (a, b) => assert.deepEqual([...a].sort((x, y) => (x.id < y.id ? -1 : 1)), [...b].sort((x, y) => (x.id < y.id ? -1 : 1)));

test('drive.touch: те, що злито не місцевою правкою, після touch їде на Диск', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const drv = fakeDrive({});
  const { drive, s } = await oneDevice(t, 'touch', { drv });
  const writes = drv.writes;
  // Без touch: запис із Firestore (хвіст) злито, але звірка його не пише.
  s.friends.applyRemote([{ id: 'f1', name: 'Хвіст', updated: 5 }]);
  assert.equal(await drive.syncNow(), true);
  assert.equal(drv.writes, writes);
  assert.deepEqual(drv.recs('friends.json'), []);
  // З touch: через 3 с запис файла, у ньому новий запис.
  s.entries.applyRemote([{ id: 'e1', title: 'З Firestore', updated: 7 }]);
  drive.touch('entries');
  assert.equal(JSON.parse(globalThis.localStorage.getItem('mws.drive.state')).files.entries.dirty, true);
  t.mock.timers.tick(3000);
  await drive.syncNow();
  assert.equal(drv.writes, writes + 1);
  assert.deepEqual(ids(drv.recs('entries.json')), ['e1']);
});

test('drive: перезапуск зі збереженою версією, але застарілим сховищем — не затирає Диск', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const drv = fakeDrive({});
  const A = await oneDevice(t, 'c1', { drv });
  A.s.entries.save('a1', { title: 'з A' });
  assert.equal(await A.drive.syncNow(), true);
  const B = await oneDevice(t, 'c2', { drv });
  assert.deepEqual(ids(B.s.entries.raw()), ['a1']);
  B.drive.stop();
  // «Перезавантаження» B: стан звірки (з тією самою версією) і токен уціліли,
  // а сховище — ні (запис у localStorage не вдався або сховище очистили).
  const ls2 = memStorage();
  for (const k of ['mws.drive.state', 'mws.drive.token']) ls2.setItem(k, B.ls.getItem(k));
  const B2 = await oneDevice(t, 'c2', { drv, mod: 'c2-reload', ls: ls2, start: false });
  assert.equal(B2.s.entries.raw().length, 0);
  assert.equal(await B2.drive.start('u1'), true);
  assert.deepEqual(ids(B2.s.entries.raw()), ['a1']);               // перший цикл сеансу таки завантажив
  B2.s.entries.save('b9', { title: 'з B' });
  assert.equal(await B2.drive.syncNow(), true);
  assert.deepEqual(ids(drv.recs('entries.json')), ['a1', 'b9']);
});

test('drive: 401 від запиту зі старим токеном не зупиняє новий; збій підписника не ламає цикл', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const drv = fakeDrive({});
  const A = await oneDevice(t, 'd1', { drv });
  A.drive.onState(() => { throw new Error('підписник зламався'); });
  let release;
  drv.hold = new Promise(r => { release = r; });
  drv.once401 = true;
  const p = A.drive.syncNow();                                      // запит списку завис зі старим токеном
  A.drive.setToken({ token: 'td1', exp: Date.now() + 7_200_000, sub: 's1' });   // тим часом прийшов новий
  release();
  assert.equal(await p, false);                                     // старий цикл отримав 401
  assert.equal(await A.drive.syncNow(), true);                      // а з новим токеном звірка йде далі
  assert.equal(A.drive.state, 'ok');
});

test('drive: завислий запит обривається за 30 с; stop() обриває запит без «офлайн»', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const drv = fakeDrive({});
  const A = await oneDevice(t, 'e1', { drv });
  drv.hang = true;
  const p = A.drive.syncNow();
  await new Promise(r => setImmediate(r));
  t.mock.timers.tick(29_999);
  await new Promise(r => setImmediate(r));
  assert.equal(A.drive.state, 'syncing');
  t.mock.timers.tick(1);
  assert.equal(await p, false);
  assert.equal(A.drive.state, 'offline');
  assert.equal(await A.drive.syncNow(), true);                      // наступний цикл не заблокований
  drv.hang = true;
  const q = A.drive.syncNow();
  await new Promise(r => setImmediate(r));
  A.drive.stop();
  assert.equal(await q, false);
  assert.equal(A.drive.state, 'off');                               // не 'offline' і без повтору
});

test('drive: дублікати, зниклий під час запису файл, зміна під час запису, новіша версія файла', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const drv = fakeDrive({});
  const A = await oneDevice(t, 'g1', { drv });
  const a1 = A.s.entries.save('a1', { title: 'з A' });
  assert.equal(await A.drive.syncNow(), true);

  // Дублікат entries.json (другий пристрій створив одночасно) з іншим записом:
  // після звірки — один файл (найстаріший) з обома записами, другий видалено.
  const orig = drv.file('entries.json').id;
  const x1 = { id: 'x1', title: 'з дубліката', updated: 7 };
  drv.files.set('dup', { id: 'dup', name: 'entries.json', version: 1, createdTime: '2999-01-01T00:00:00Z', content: fileBody([x1]) });
  assert.equal(await A.drive.syncNow(), true);
  const left = [...drv.files.values()].filter(f => f.name === 'entries.json');
  assert.deepEqual(left.map(f => f.id), [orig]);
  sameRecs(drv.recs('entries.json'), [a1, x1]);
  sameRecs(A.s.entries.raw(), [a1, x1]);

  // Файл зник між списком і записом (404 на PATCH) → створено наново з пристрою.
  const a2 = A.s.entries.save('a2', { title: 'ще' });
  drv.onRequest = (method, u) => { if (method === 'PATCH' && u.pathname.endsWith('/' + orig)) drv.files.delete(orig); };
  assert.equal(await A.drive.syncNow(), true);
  drv.onRequest = null;
  assert.notEqual(drv.file('entries.json').id, orig);
  assert.equal([...drv.files.values()].filter(f => f.name === 'entries.json').length, 1);
  sameRecs(drv.recs('entries.json'), [a1, x1, a2]);
  sameRecs(A.s.entries.raw(), [a1, x1, a2]);
  assert.equal(JSON.parse(A.ls.getItem('mws.drive.state')).files.entries.dirty, false);

  // Місцева зміна посеред запису: у цей запис вона не потрапила, позначка лишається,
  // наступний цикл її дописує.
  A.s.entries.save('a3', { title: 'перед записом' });
  let a4;
  drv.onRequest = (method) => { if (method === 'PATCH') { drv.onRequest = null; a4 = A.s.entries.save('a4', { title: 'під час запису' }); } };
  assert.equal(await A.drive.syncNow(), true);
  assert.equal(ids(drv.recs('entries.json')).includes('a4'), false);
  assert.equal(JSON.parse(A.ls.getItem('mws.drive.state')).files.entries.dirty, true);
  assert.equal(await A.drive.syncNow(), true);
  assert.deepEqual(drv.recs('entries.json').find(r => r.id === 'a4'), a4);
  assert.equal(JSON.parse(A.ls.getItem('mws.drive.state')).files.entries.dirty, false);

  // Файл записала новіша версія сайту (v: 2): не чіпаємо ні файл, ні сховище.
  const before = A.s.entries.raw();
  const newer = JSON.stringify({ v: 2, recs: [{ id: 'z', updated: 1 }], extra: true });
  drv.file('entries.json').content = newer;
  drv.file('entries.json').version++;
  A.s.entries.save('a5', { title: 'після' });
  const writes = drv.writes;
  assert.equal(await A.drive.syncNow(), false);
  assert.equal(A.drive.state, 'error');
  assert.equal(drv.file('entries.json').content, newer);
  assert.equal(drv.writes, writes);
  sameRecs(A.s.entries.raw().filter(r => r.id !== 'a5'), before);
});

test('enabledFor і legacyOpen', () => {
  assert.equal(enabledFor({ driveFor: [] }, 'u1'), false);
  assert.equal(enabledFor({ driveFor: ['u1'] }, 'u1'), true);
  assert.equal(enabledFor({ driveFor: 'all' }, 'u9'), true);
  assert.equal(legacyOpen({ legacyUntil: '' }, Date.parse('2030-01-01')), true);
  assert.equal(legacyOpen({ legacyUntil: '2027-03-01' }, Date.parse('2027-02-28')), true);
  assert.equal(legacyOpen({ legacyUntil: '2027-03-01' }, Date.parse('2027-03-02')), false);
});
