// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickMode, parseReturn, hasDriveScope, tokenFresh, maySilent, jwtSub, sameAccount, parseFile, fileBody, needsUpload, covered, pickDuplicates, byName, enabledFor, legacyOpen } from '../js/drivesync.js';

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
  const d = { files, expired: false, writes: 0, calls: 0, nextId: 1 };
  const reply = (status, data) => ({
    ok: status >= 200 && status < 300, status,
    json: async () => data,
    text: async () => (typeof data === 'string' ? data : JSON.stringify(data)),
  });
  const meta = f => ({ id: f.id, name: f.name, version: String(f.version), createdTime: f.createdTime });
  d.fetch = async (url, opts = {}) => {
    const tok = /^Bearer (.+)$/.exec(opts.headers?.Authorization || '')?.[1];
    await new Promise(r => setImmediate(r));
    d.calls++;
    if (devices[tok]) setGlobal('localStorage', devices[tok]);
    if (!devices[tok] || d.expired) return reply(401, { error: { code: 401 } });
    const u = new URL(url), method = opts.method || 'GET';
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

test('enabledFor і legacyOpen', () => {
  assert.equal(enabledFor({ driveFor: [] }, 'u1'), false);
  assert.equal(enabledFor({ driveFor: ['u1'] }, 'u1'), true);
  assert.equal(enabledFor({ driveFor: 'all' }, 'u9'), true);
  assert.equal(legacyOpen({ legacyUntil: '' }, Date.parse('2030-01-01')), true);
  assert.equal(legacyOpen({ legacyUntil: '2027-03-01' }, Date.parse('2027-02-28')), true);
  assert.equal(legacyOpen({ legacyUntil: '2027-03-01' }, Date.parse('2027-03-02')), false);
});
