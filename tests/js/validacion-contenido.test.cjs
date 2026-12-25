/* Content review page (validacion-contenido.js): run with  node --test 'tests/js/*.test.cjs'
 * No browser: the code of the link, which answers still count, the outbox
 * (nothing is «saved» until the server says so) and the CSV. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const V = require('../../app/static/js/validacion-contenido.js');

const SIGN = { id: 'a', kind: 'static', gloss: 'A', seen: 't1', hand3d: { seen: 'h1' }, videos: [{ id: 'x1', seen: 'v1' }, { id: 'x2', seen: 'v2' }] };
const give = (sign, pairs, draft) => pairs.reduce((d, [k, v]) => V.answer(sign, d, k, v), draft || V.blank());

test('code of the link: only in its place in the fragment', () => {
  assert.equal(V.codeFrom('#revisor=ab12.Zx_-9'), 'ab12.Zx_-9');
  for (const h of ['', null, '#contenido', '#reconocimiento', '#revisor=', '#revisor=a b', '?revisor=ab.cd']) assert.equal(V.codeFrom(h), null);
});

test('each answer keeps the fingerprint of what was on screen', () => {
  const d = give(SIGN, [['description', 'yes'], ['video:x2', 'no'], ['note', 'hola']]);
  assert.deepEqual(d.seen, { description: 't1', hand3d: null, videos: { x2: 'v2' } });
  assert.equal(V.current(SIGN, d, 'video:x2'), 'no');
  assert.equal(V.current(SIGN, d, 'video:x1'), null);
  assert.deepEqual(V.blank().answers.videos, {});                       // the draft given is not touched
});

test('when a piece changes only its answer is asked again', () => {
  const all = [['description', 'yes'], ['hand3d', 'partly'], ['video:x1', 'yes'], ['video:x2', 'yes'], ['other_way', 'no']];
  const d = give(SIGN, all);
  assert.equal(V.progress(SIGN, d), 'done');
  const changed = { ...SIGN, hand3d: { seen: 'h2' } };
  assert.equal(V.progress(changed, d), 'partial');
  assert.equal(V.current(changed, d, 'hand3d'), null);
  assert.equal(V.outdated(changed, d, 'hand3d'), 'partly');
  assert.equal(V.outdated(changed, d, 'description'), null);
  assert.equal(V.progress(changed, V.answer(changed, d, 'hand3d', 'yes')), 'done');
  assert.equal(V.progress({ ...SIGN, videos: [SIGN.videos[0]] }, d), 'done');      // a video was retired
});

test('progress: nothing, half and complete; with nothing to see, describing it is the answer', () => {
  assert.equal(V.progress(SIGN, V.blank()), 'none');
  assert.equal(V.progress(SIGN, give(SIGN, [['note', 'x']])), 'partial');
  assert.equal(V.progress(SIGN, give(SIGN, [['description', 'yes']])), 'partial');
  const empty = { id: 'z', kind: 'dynamic', seen: null, hand3d: null, videos: [] };
  assert.equal(V.progress(empty, give(empty, [['other_way', 'no']])), 'partial');
  assert.equal(V.progress(empty, give(empty, [['other_way', 'no'], ['better', 'así']])), 'done');
});

test('order: with 3D hand, still, moving; inside, the catalog\'s', () => {
  const s = (id, kind, hand3d) => ({ id, kind, hand3d });
  assert.deepEqual(V.inOrder([s('j', 'dynamic'), s('g', 'static'), s('a', 'static', {}), s('h', 'static'), s('b', 'static', {})]).map((x) => x.id), ['a', 'b', 'g', 'h', 'j']);
});

// ── Outbox ────────────────────────────────────────────────────────────────

class Store {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i]; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { if (this.full) throw new Error('QuotaExceededError'); this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}
const fail = (status, message) => Object.assign(new Error(message || 'x'), { status });
function box(storage, reply) {
  const log = { sent: [], saved: [], later: [] };
  let n = 0;
  const o = new V.Outbox({
    storage, prefix: 'p.7.', newId: () => 'id' + (++n) + Math.random().toString(36).slice(2, 5), onChange() {},
    send: async (id, body, closing) => { log.sent.push({ id, body, closing }); return reply(id, body); },
    onSaved: (id, row) => log.saved.push([id, row.id]), later: (fn, ms) => { log.later.push({ fn, ms }); return () => { log.later.pop(); }; },
  });
  return [o, log];
}
const ok = (id, body) => ({ id: body.id, sign_id: id, answers: body.answers });
const yes = give(SIGN, [['description', 'yes']]), no = give(SIGN, [['description', 'no']]);

test('outbox: kept in the browser before sending and until the server confirms', async () => {
  const st = new Store();
  let during;
  const [o, log] = box(st, (id, body) => { during = JSON.parse(st.getItem('p.7.a')); return ok(id, body); });
  o.put('a', yes, 'old1');
  assert.equal(st.length, 1);
  assert.equal(log.saved.length, 0);
  await o.flush();
  assert.equal(during.id, log.sent[0].body.id);                          // the id was stored before it left
  assert.deepEqual(log.sent[0].body.base, ['old1', during.id]);
  assert.deepEqual(log.saved, [['a', during.id]]);
  assert.equal(st.length, 0);
  assert.deepEqual(o.waiting(), []);
});

test('outbox: without network it waits, tries again by itself and survives closing the page', async () => {
  const st = new Store();
  let down = true;
  const [o, log] = box(st, (id, body) => { if (down) throw new TypeError('Failed to fetch'); return ok(id, body); });
  o.put('a', yes, null); o.put('b', yes, null);
  await o.flush();
  assert.equal(o.offline, true);
  assert.equal(log.sent.length, 1);                                      // it does not insist with the rest
  assert.equal(o.waiting().length, 2);
  assert.equal(log.saved.length, 0);
  const first = log.later[0].ms;
  await o.flush();
  assert.ok(log.later[0].ms > first);
  down = false;
  const [again, log2] = box(st, ok);                                     // the page is opened again
  assert.equal(again.waiting().length, 2);
  await again.flush();
  assert.equal(log2.sent[0].body.id, log.sent[0].body.id);               // same id: the server does not repeat it
  assert.equal(log2.saved.length, 2);
  assert.equal(st.length, 0);
});

test('outbox: a lost reply and then a change still builds on the save that did arrive', async () => {
  const st = new Store();
  let lost = true;
  const [o, log] = box(st, (id, body) => { if (lost) throw fail(504); return ok(id, body); });
  o.put('a', yes, null);
  await o.flush();
  lost = false;
  o.put('a', no, null);
  await o.flush();
  assert.notEqual(log.sent[1].body.id, log.sent[0].body.id);
  assert.ok(log.sent[1].body.base.includes(log.sent[0].body.id));
});

test('outbox: what is answered while one is on its way is not lost', async () => {
  const st = new Store();
  let o; const again = () => { again.done = true; o.put('a', no, null); };
  const r = box(st, (id, body) => { if (!again.done) again(); return ok(id, body); });
  o = r[0]; const log = r[1];
  o.put('a', yes, null);
  await o.flush();
  assert.equal(log.sent.length, 2);
  assert.equal(log.sent[1].body.answers.description, 'no');
  assert.equal(log.sent[1].body.base[0], log.sent[0].body.id);
  assert.equal(st.length, 0);
});

test('outbox: a link that stopped working stops everything and erases nothing', async () => {
  for (const status of [401, 403]) {
    const st = new Store();
    const [o, log] = box(st, () => { throw fail(status, 'El enlace fue anulado'); });
    o.put('a', yes, null); o.put('b', yes, null);
    await o.flush(); await o.flush(); o.leave();
    assert.equal(o.closed, 'El enlace fue anulado');
    assert.equal(log.sent.length, 1);
    assert.equal(st.length, 2);
  }
});

test('outbox: answered somewhere else: it asks, and the rest goes on', async () => {
  const st = new Store();
  const [o, log] = box(st, (id, body) => { if (id === 'a' && !body.base.includes('other')) throw fail(409); return ok(id, body); });
  o.put('a', yes, null); o.put('b', yes, null);
  await o.flush();
  assert.deepEqual(o.problems(), ['a']);
  assert.deepEqual(log.saved.map((x) => x[0]), ['b']);
  o.put('a', no, null);                                                  // changing an answer does not decide it
  assert.deepEqual(o.problems(), ['a']);
  o.settle('a', 'other');
  await o.flush();
  assert.deepEqual(o.waiting(), []);
  o.put('a', yes, null); await o.flush();
  o.settle('a', null);                                                   // keep the other ones
  assert.equal(st.length, 0);
});

test('outbox: warns when the browser keeps no copy, and still sends', async () => {
  for (const st of [null, Object.assign(new Store(), { full: true })]) {
    const [o, log] = box(st, ok);
    o.put('a', yes, null);
    assert.equal(o.unsafe, true);
    await o.flush();
    assert.equal(o.unsafe, false);
    assert.equal(log.saved.length, 1);
  }
});

test('outbox: on closing the page it sends what is left, without erasing it', () => {
  const st = new Store();
  const [o, log] = box(st, ok);
  o.put('a', yes, null); o.put('b', yes, null);
  o.leave();
  assert.deepEqual(log.sent.map((s) => s.closing), [true, true]);
  assert.equal(st.length, 2);
});

test('outbox: another reviewer in the same browser does not see these answers', () => {
  const st = new Store();
  st.setItem('p.8.a', JSON.stringify({ answers: {}, seen: {}, base: [] }));
  st.setItem('p.7.b', 'broken');
  assert.deepEqual(box(st, ok)[0].waiting(), []);
});

// ── Report ────────────────────────────────────────────────────────────────

test('states in words and CSV for the spreadsheet', () => {
  assert.equal(V.stateText({ state: 'missing', missing: ['professional', 'deaf'] }), 'Faltan las dos partes');
  assert.equal(V.stateText({ state: 'missing', missing: ['deaf'] }), 'Falta: persona sorda');
  assert.equal(V.stateText({ state: 'disagree', missing: [] }), 'En desacuerdo');
  const a = { reviewer: 'Ana; Ejemplo', role: 'deaf', at: '2026-12-25T10:00:00+00:00', description: 'yes', hand3d: 'no', videos: { x1: 'unsure' }, better: '=1+1', other_way: 'yes', which: 'una\notra', note: 'dice "así"', current: ['description', 'video:x1'] };
  const rows = [{ sign_id: 'a', gloss: 'A', state: 'missing', missing: ['professional'], answers: [a] }, { sign_id: 'b', gloss: 'B', state: 'missing', missing: ['professional', 'deaf'], answers: [] }];
  assert.deepEqual(V.countStates(rows), { approved: 0, disagree: 0, correct: 0, missing: 2, undocumented: 0 });
  assert.deepEqual(V.choicesOf(a, { videos: [{ id: 'x1' }] }), [['Descripción', 'Sí', true], ['Mano 3D', 'No', false], ['Video 1', 'No sé', true]]);
  const csv = V.toCSV(rows);
  assert.ok(csv.startsWith('\ufeffsena;glosa;'));
  assert.ok(csv.includes('"Ana; Ejemplo";Persona sorda;2026-12-25;Sí;No;x1: No sé;Mano 3D;\'=1+1;Sí;"una\notra";"dice ""así"""'));
  assert.equal(csv.trim().split('\r\n').at(-1).split(';').length, V.CSV_COLUMNS.length);
});
