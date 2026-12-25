// The camera's frames never leave the computer before the person says yes.
// Run: node --test tests/js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const JS = path.join(__dirname, '../../app/static/js');
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

class Node {
  constructor(tag) { this.tag = tag; this.style = {}; this.children = []; this.attrs = {}; this.on = {}; this.parent = null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  append(...nodes) { for (const n of nodes) { n.parent = this; this.children.push(n); } }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((n) => n !== this); }
  addEventListener(type, fn) { (this.on[type] = this.on[type] || []).push(fn); }
  fire(type) { for (const fn of this.on[type] || []) fn({}); }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.fire('close'); }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
}

/** A page with the two real scripts, a small DOM and sockets that only count. */
function page({ serverOpen = true } = {}) {
  const sockets = [];
  class WebSocket {
    constructor() {
      this.sent = [];
      this.readyState = 0;
      sockets.push(this);
      setTimeout(() => (serverOpen ? this.arrive() : this.drop()), 0);
    }
    arrive() { this.readyState = 1; if (this.onopen) this.onopen(); }
    drop() { this.readyState = 3; if (this.onclose) this.onclose(); }
    send(data) { this.sent.push(data); }
    close() { this.readyState = 3; }
  }
  WebSocket.OPEN = 1;
  const body = new Node('body');
  const window = {
    WebSocket, console: { warn() {}, info() {} }, setTimeout, clearTimeout, queueMicrotask, performance, URLSearchParams, WebAssembly,
    document: { body, createElement: (tag) => new Node(tag) },
    location: { protocol: 'https:', host: 'escuela.example', search: '' }, navigator: { mediaDevices: {} },
  };
  window.window = window;
  vm.createContext(window);
  for (const file of ['ho-common.js', 'ho-hands.js']) vm.runInContext(fs.readFileSync(path.join(JS, file), 'utf8'), window);
  const dialogs = () => body.children.filter((n) => n.tag === 'dialog');
  const answer = (text) => dialogs()[0].all().find((n) => n.tag === 'button' && n.textContent === text).fire('click');
  const frames = () => sockets.reduce((n, s) => n + s.sent.length, 0);
  return { HO: window.HO, sockets, dialogs, answer, frames, canvas: { toDataURL: () => 'data:image/jpeg;base64,AAAA' } };
}

/** An activity that is already connected and waiting for the answer. */
async function asked(p, options = {}) {
  const socket = new p.HO.HandSocket(options);
  socket.connect();
  await tick();
  return socket;
}

test('frames leave only after «Enviar la imagen»', async () => {
  const p = page();
  const seen = [];
  const s = await asked(p, { onStatus: (status) => seen.push(status) });
  assert.equal(p.dialogs().length, 1);
  assert.equal(s.sendFrame(p.canvas), false);
  assert.equal(p.frames(), 0);
  assert.deepEqual(seen, ['connecting']);
  p.answer('Enviar la imagen');
  await tick();
  assert.equal(p.dialogs().length, 0);
  assert.equal(seen.at(-1), 'connected');
  assert.equal(s.sendFrame(p.canvas), true);
  assert.equal(p.frames(), 1);
});

for (const [how, say] of [['«No enviar»', (p) => p.answer('No enviar')], ['Esc', (p) => p.dialogs()[0].close()]]) {
  test(`${how}: no frame leaves, the module is told, and it can be asked again`, async () => {
    const p = page();
    const seen = [];
    const s = await asked(p, { onStatus: (status) => seen.push(status) });
    say(p);
    await tick();
    assert.equal(s.sendFrame(p.canvas), false);
    assert.equal(p.frames(), 0);
    assert.equal(seen.at(-1), 'disconnected');
    assert.equal(p.sockets[0].readyState, 3);
    s.connect();
    await tick();
    assert.equal(p.dialogs().length, 1);
  });
}

test('one yes is enough for the page, and two activities share one question', async () => {
  const p = page();
  const a = await asked(p);
  const b = await asked(p);
  assert.equal(p.dialogs().length, 1);
  p.answer('Enviar la imagen');
  await tick();
  assert.ok(a.isOpen() && b.isOpen());
  const c = await asked(p);
  assert.equal(p.dialogs().length, 0);
  assert.ok(c.isOpen());
});

test('leaving the activity takes the question away', async () => {
  const p = page();
  const s = await asked(p);
  s.close();
  await tick();
  assert.equal(p.dialogs().length, 0);
  assert.equal(p.frames(), 0);
});

test('a connection lost while the question is open does not look connected', async () => {
  const p = page();
  const seen = [];
  const s = await asked(p, { onStatus: (status) => seen.push(status) });
  p.sockets[0].drop();
  p.answer('Enviar la imagen');
  await tick();
  assert.equal(seen.at(-1), 'disconnected');
  assert.equal(s.isOpen(), false);
  s.close(); // no more retries
});

test('nobody is asked when the server does not offer the service', async () => {
  const p = page({ serverOpen: false });
  const seen = [];
  const s = await asked(p, { onStatus: (status) => seen.push(status) });
  assert.equal(p.dialogs().length, 0);
  assert.deepEqual(seen, ['connecting', 'disconnected']);
  s.close();
});

test('without an engine in the browser, every module goes through the question', async () => {
  const p = page(); // the engine cannot be imported here, as when a network blocks it
  const seen = [];
  const s = p.HO.createHandSource({ onStatus: (status) => seen.push(status) });
  s.connect();
  for (let i = 0; i < 100 && !p.dialogs().length; i++) await tick();
  assert.equal(p.dialogs().length, 1);
  p.answer('No enviar');
  await tick();
  assert.equal(p.frames(), 0);
  assert.equal(seen.at(-1), 'disconnected');
});

test('the question names itself and starts on the safe answer', async () => {
  const p = page();
  await asked(p);
  const nodes = p.dialogs()[0].all();
  const byId = Object.fromEntries(nodes.filter((n) => n.id).map((n) => [n.id, n]));
  assert.equal(p.dialogs()[0].attrs.role, 'alertdialog');
  assert.ok(byId[p.dialogs()[0].attrs['aria-labelledby']].textContent.includes('cámara'));
  assert.ok(byId[p.dialogs()[0].attrs['aria-describedby']].textContent.includes('no la guarda'));
  assert.equal(nodes.find((n) => n.tag === 'button').textContent, 'No enviar');
});

test('why the hands cannot be seen is said in Spanish, never with the words of the browser', () => {
  const p = page();
  for (const name of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'TypeError']) {
    const why = p.HO.cannotSee(Object.assign(new Error('Permission denied'), { name }));
    assert.equal(why.title, 'No podemos usar la cámara');
    assert.ok(!/denied|error/i.test(why.text), why.text);
  }
  assert.equal(p.HO.cannotSee().title, 'No podemos ver tus manos');
});

test('pictures of a hand: every one exists, and names go without emoji', () => {
  const window = {};
  vm.runInNewContext(fs.readFileSync(path.join(JS, 'ho-common.js'), 'utf8'), { window, document: {}, localStorage: {}, navigator: {}, console, setTimeout, location: {} });
  const HO = window.HO;
  const file = (html) => path.join(JS, '../..', /src="([^"]+)"/.exec(html)[1]);
  for (const name of Object.values(HO.GESTURE_HAND)) assert.ok(fs.existsSync(file(HO.handIcon(name))), name);
  assert.equal(HO.gestureName('fist'), 'Puño');
  assert.equal(HO.gestureName('open_hand'), 'Mano abierta');
  assert.equal(HO.gestureName('pointing'), 'Señalando');
  assert.equal(HO.gestureName('3_fingers'), '3 dedos');
  assert.equal(HO.gestureName(null), '—');
  const hints = fs.readFileSync(path.join(JS, 'gestiedu.js'), 'utf8').match(/hint: '[^']+'/g);
  assert.equal(hints.length, 10);
  for (const hint of hints) {
    const pictures = HO.handText(hint).match(/src="[^"]+"/g) || [];
    assert.ok(pictures.length, hint);
    pictures.forEach((p) => assert.ok(fs.existsSync(file(p)), p));
  }
});
