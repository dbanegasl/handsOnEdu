// MotivaSign: nothing is played, timed or saved while nobody can see the hands, and the person is told why.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const CODE = fs.readFileSync(path.join(__dirname, '../../app/static/js/motivasign.js'), 'utf8');
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** The page with the least it needs: elements that accept anything, and a clock that is moved by hand. `o.camera`: what getUserMedia() does; `o.name`: who plays. */
function load(o = {}) {
  const els = {}, timers = new Map();
  let now = 0, n = 0;
  const el = (id) => els[id] || (els[id] = {
    id: id, style: {}, dataset: {}, textContent: '', hidden: false, readyState: 0, attrs: {}, on: {},
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(type, fn) { this.on[type] = fn; if (type === 'loadedmetadata') fn(); },
    getContext: () => ({ clearRect() {} }), append() {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; }, focus() { page.focus = id; },
  });
  const page = { asking: false, status: null, el: el, focus: null, tracks: [], saved: [] };
  const document = { getElementById: el, querySelectorAll: () => [], addEventListener: (type, fn) => { page.start = fn; } };
  const context = vm.createContext({
    document: document, window: { addEventListener() {} }, console: console,
    navigator: { mediaDevices: { getUserMedia: o.camera || (async () => {
      const track = { on: true, stop() { this.on = false; } };
      page.tracks.push(track);
      return { getTracks: () => [track] };
    }) } },
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    setTimeout: (fn, ms) => { timers.set(++n, { at: now + ms, fn: fn }); return n; }, clearTimeout: (id) => timers.delete(id),
    AudioFeedback: function () { return { play() {}, isMuted: () => false }; },
    HO: {
      Learning: { LearnerPicker: () => ({ value: () => o.name || '' }), Recorder: function () { return { start: () => page.saved.push('start'), finish: async () => { page.saved.push('finish'); return { saved: true, learner: {} }; } }; } },
      askingToSendVideo: () => page.asking, cannotSee: (err) => (err ? { title: 'camera', text: err.name } : { title: 'hands', text: 'why' }),
      createHandSource: (h) => { page.status = h.onStatus; return { connect() { h.onStatus('connecting'); }, close() {}, sendFrame() {} }; },
    },
  });
  vm.runInContext(CODE, context);
  page.start();
  page.read = (what) => vm.runInContext(what, context);
  page.pass = (ms) => {
    const end = now + ms;
    for (;;) {
      const next = [...timers].filter((t) => t[1].at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      timers.delete(next[0]); now = next[1].at; next[1].fn();
    }
    now = end;
  };
  return page;
}

test('Challenge: no sign is lost while the question about the camera is open', async () => {
  const p = load();
  p.el('btn-desafio').on.click();
  await settle();
  p.asking = true;
  p.status('disconnected'); // the server closed meanwhile: it is still not an answer
  await settle();
  p.pass(60000);
  assert.equal(p.read('phase'), 'idle');
  assert.equal(p.read('answers.length'), 0);
  p.asking = false;
  p.status('connected');
  await settle();
  assert.equal(p.read('phase'), 'reading');
  p.pass(2500 + 6000 + 1200); // see it, do it, feedback
  assert.equal(p.read('answers.length'), 1); // from here on, it is timed
});

/** The notice, read aloud with the focus on the way out; nothing went on behind it. */
function told(p, title, text) {
  p.pass(60000);
  assert.equal(p.read('phase'), 'idle');
  assert.equal(p.read('answers.length'), 0);
  assert.deepEqual(p.saved, []);
  assert.ok(p.tracks.every((t) => !t.on), 'the camera is off');
  assert.equal(p.el('ms-sign-label').textContent, title);
  assert.equal(p.el('ms-sign-hint').textContent, text);
  assert.equal(p.focus, 'ms-btn-exit');
  assert.equal(p.el('ms-btn-exit').attrs['aria-describedby'], 'ms-sign-label ms-sign-hint ms-status-msg');
}

for (const [mode, button] of [['Practice', 'btn-aprender'], ['Challenge', 'btn-desafio']]) {
  test(mode + ': with «No enviar», or with the server down, it does not go on', async () => {
    const p = load({ name: 'Ana' });
    p.el(button).on.click();
    await settle();
    p.status('disconnected');
    await settle();
    told(p, 'hands', 'why');
    p.el('ms-btn-exit').on.click();
    p.el(button).on.click(); // and it can be tried again
    await settle();
    p.status('connected');
    await settle();
    p.pass(2500);
    assert.equal(p.read('phase'), 'detecting');
    assert.equal(p.el('ms-btn-exit').attrs['aria-describedby'], undefined);
  });

  test(mode + ': without a camera it does not go on', async () => {
    const p = load({ name: 'Ana', camera: async () => { throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }); } });
    p.el(button).on.click();
    await settle();
    told(p, 'camera', 'NotAllowedError');
  });
}

test('Challenge: what is saved begins when the hands are seen', async () => {
  const p = load({ name: 'Ana' });
  p.el('btn-desafio').on.click();
  await settle();
  assert.deepEqual(p.saved, []);
  p.status('connected');
  await settle();
  assert.deepEqual(p.saved, ['start']);
});

test('Challenge: if the server drops, the clock waits and the sign starts again when it is back', async () => {
  const p = load();
  p.el('btn-desafio').on.click();
  await settle();
  p.status('connected');
  await settle();
  p.pass(2500 + 5000);
  p.status('disconnected');
  p.status('connecting');
  p.status('disconnected');
  p.pass(60000);
  assert.equal(p.read('answers.length'), 0);
  assert.equal(p.tracks[0].on, true);
  p.status('connected');
  p.pass(2500 + 5000);
  assert.equal(p.read('answers.length'), 0);
  p.pass(1000 + 1200);
  assert.equal(p.read('answers.length'), 1);
});

test('Challenge: leaving while it waits starts nothing', async () => {
  const p = load();
  p.el('btn-desafio').on.click();
  await settle();
  const late = p.status;
  p.el('ms-btn-exit').on.click();
  late('connected');
  await settle();
  p.pass(60000);
  assert.equal(p.read('phase'), 'idle');
});

test('Practice has no clock: the sign is shown at once', async () => {
  const p = load();
  p.el('btn-aprender').on.click();
  await settle();
  assert.equal(p.read('phase'), 'reading');
  p.pass(1000);
  p.status('connected'); // the engine arrives: the sign does not start again
  await settle();
  p.pass(1500);
  assert.equal(p.read('phase'), 'detecting');
});
