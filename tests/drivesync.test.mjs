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
