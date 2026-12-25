// A camera that the browser hands over late must not stay on: the person left, or pressed twice,
// while the question about the permission was open. Every page that asks for the camera is here.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const JS = path.join(__dirname, '../../app/static/js');
const CATALOG = require('../../app/content/lsec/catalog.json');
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)); };

/** A page with elements that accept anything, and a browser that hands over the camera when the test says so. */
function open(files) {
  const els = new Map(), made = [], asks = [], tracks = [], images = [];
  const element = (tag) => {
    const el = {
      tagName: String(tag || 'div').toUpperCase(), style: {}, dataset: {}, on: {}, children: [], value: '', textContent: '', innerHTML: '', className: '',
      hidden: false, disabled: false, checked: false, readyState: 0, videoWidth: 640, videoHeight: 480,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(type, fn) { if (type === 'loadedmetadata') images.push(fn); else this.on[type] = fn; },
      play: () => new Promise((resolve) => images.push(resolve)),
      append(...all) { this.children.push(...all); }, appendChild(e) { this.children.push(e); return e; }, replaceChildren(...all) { this.children = all; },
      getContext: () => new Proxy({}, { get: () => () => ({}) }), querySelector: () => element(), querySelectorAll: () => [],
      setAttribute() {}, removeAttribute() {}, getAttribute: () => null, remove() {}, focus() { window.focused = this; }, load() {}, pause() {}, scrollIntoView() {}, closest: () => null,
    };
    made.push(el);
    return el;
  };
  const get = (id) => els.get(id) || els.set(id, element()).get(id);
  let begin = () => {};
  const store = new Map();
  const document = {
    getElementById: get, createElement: element, createTextNode: () => element(), querySelector: () => element(), body: element(), documentElement: element(),
    querySelectorAll: (q) => (q === '#vl-units input:checked' ? [{ value: CATALOG.units[0].id }] : []),
    addEventListener(type, fn) { if (type === 'DOMContentLoaded') begin = fn; }, removeEventListener() {},
  };
  const answer = (url, how) => (url.endsWith('/catalog') ? CATALOG : url.includes('/progress') ? { signs: [] } : url.endsWith('/model') ? null
    : how && how.method === 'POST' ? { id: 1, display_name: 'Ana', token: 't' } : []);
  const window = vm.createContext({
    document, console, URLSearchParams, performance, AbortController, URL, clearTimeout() {}, setTimeout: () => 0, setInterval: () => 0, clearInterval() {},
    location: { search: '', protocol: 'https:', host: 'localhost', hash: '', pathname: '/' }, scrollY: 0,
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, history: { replaceState() {} },
    addEventListener() {}, removeEventListener() {}, scrollTo() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    fetch: async (url, how) => ({ ok: true, status: 200, json: async () => answer(String(url), how), headers: { get: () => null },
      body: { getReader: () => ({ read: async () => ({ done: true }) }) }, arrayBuffer: async () => new ArrayBuffer(0) }),
    AudioFeedback: function () { return { play() {}, isMuted: () => false, mute() {}, unmute() {} }; },
    navigator: { userAgent: '', mediaDevices: { getUserMedia: () => new Promise((resolve) => asks.push(() => {
      const track = { on: true, stop() { this.on = false; }, addEventListener() {} };
      tracks.push(track);
      resolve({ getTracks: () => [track], getVideoTracks: () => [track] });
    })) } },
  });
  window.window = window.self = window.top = window;
  for (const file of ['ho-common.js', 'ho-hands.js', 'ho-learning.js', ...files]) vm.runInContext(fs.readFileSync(path.join(JS, file), 'utf8'), window, { filename: file });
  const page = {
    window, get, asks,
    source: 0, // recognitions running
    made: (cls) => made.find((e) => e.className === cls),
    press: (id) => { get(id).on.click({ target: get(id), preventDefault() {} }); return settle(); },
    pressNew: (text) => { made.filter((e) => e.textContent.includes(text) && !e.disabled)[0].on.click({}); return settle(); },
    accept: async (n) => { asks[n](); await settle(); },
    image: async () => { images.splice(0).forEach((fn) => fn()); await settle(); },
    on: () => tracks.filter((t) => t.on).length,
  };
  window.HO.createHandSource = (options) => {
    let running = false;
    page.status = options.onStatus;
    return { connect() { running = true; page.source++; }, close() { if (running) page.source--; running = false; }, sendFrame() {}, isOpen: () => true };
  };
  page.ready = async () => { begin(); await settle(); return page; };
  return page;
}

const SIGNS = ['ho-signs.js', 'ho-signs-model.js', 'ho-curriculum.js'];
const attendeye = async (start, leave) => {
  const p = await open(['attendeye.js']).ready();
  p.get('ae-roster-input').value = 'Ana García\nLuis Paz';
  return { p, start: () => p.press(start), leave: () => p.press(leave) };
};
const motivasign = async (start) => {
  const p = await open(['motivasign.js']).ready();
  return { p, start: () => p.press(start), leave: () => p.press('ms-btn-exit') };
};
/** How each page asks for the camera and how it is left. */
const PAGES = {
  'MotivaSign, Aprender': () => motivasign('btn-aprender'),
  'MotivaSign, Desafío': () => motivasign('btn-desafio'),
  'AttendEye, lista': () => attendeye('btn-roll-call', 'ae-btn-exit-rc'),
  'AttendEye, participación': () => attendeye('btn-participation', 'ae-btn-exit-part'),
  'Validación': async () => {
    const p = open([]);
    p.get('vl-app');
    for (const f of [...SIGNS, 'validacion.js']) vm.runInContext(fs.readFileSync(path.join(JS, f), 'utf8'), p.window, { filename: f });
    await p.ready();
    return { p, start: () => p.press('vl-start'), leave: () => p.press('vl-stop') };
  },
  'Aula de Señas': async () => {
    const p = await open([...SIGNS, 'aula.js']).ready();
    p.get('au-name').value = 'Ana';
    p.get('au-profile-form').on.submit({ preventDefault() {} });
    await settle();
    return { p, start: () => p.pressNew('Lección'), leave: () => p.press('au-btn-exit') };
  },
  'Portada': async () => {
    const p = open([]);
    p.window.HO.LandingHand = {};
    p.window.HO.getLandmarker = async () => ({ detectForVideo: () => ({}) });
    vm.runInContext(fs.readFileSync(path.join(JS, 'landing-camera.js'), 'utf8'), p.window);
    let camera;
    const story = { wake() {}, scene: {} };
    return { p, start: () => { camera = p.window.HO.LandingCamera.start({ story, area: () => ({}), leave() {}, out() {} }); return settle(); }, leave: () => { camera.stop(); return settle(); } };
  },
};
// The Aula is being changed in another branch (3D hand): its correction goes there. Take this line out with it.
const TODO = { 'Aula de Señas': 'aula.js: corregir junto con la rama de la mano 3D' };

for (const [name, visit] of Object.entries(PAGES)) {
  const options = { todo: TODO[name] };

  test(name + ': leaving while the browser asks for the camera, and accepting later', options, async () => {
    const { p, start, leave } = await visit();
    await start();
    assert.equal(p.asks.length, 1);
    await leave();
    await p.accept(0);
    await p.image();
    assert.equal(p.on(), 0, 'cameras on');
    assert.equal(p.source, 0, 'recognition running');
  });

  test(name + ': leaving before the first image arrives', options, async () => {
    const { p, start, leave } = await visit();
    await start();
    await p.accept(0);
    assert.equal(p.on(), 1);
    await leave();
    await p.image();
    assert.equal(p.on(), 0, 'cameras on');
    assert.equal(p.source, 0, 'recognition running');
  });

  test(name + ': coming back and accepting both leaves one, and none on the way out', options, async () => {
    const { p, start, leave } = await visit();
    await start();
    await leave();
    await start();
    assert.equal(p.asks.length, 2);
    await p.accept(1);
    await p.accept(0);
    await p.image();
    assert.equal(p.on(), 1, 'cameras on');
    if (name !== 'Portada') assert.equal(p.source, 1, 'recognition running'); // it reads the engine directly
    await leave();
    assert.equal(p.on(), 0);
    assert.equal(p.source, 0);
  });
}

test('Testing Lab: pressing the button twice leaves one camera, and it can be switched off', async () => {
  const p = await open(['webcam.js']).ready();
  await p.press('btn-camera');
  await p.press('btn-camera');
  assert.equal(p.asks.length, 2);
  await p.accept(0);
  await p.accept(1);
  await p.image();
  assert.equal(p.on(), 1);
  assert.equal(p.source, 1);
  await p.press('btn-camera');
  assert.equal(p.on(), 0);
  assert.equal(p.source, 0);
});

test('Testing Lab: switching it off before the first image arrives', async () => {
  const p = await open(['webcam.js']).ready();
  await p.press('btn-camera');
  await p.accept(0);
  await p.press('btn-camera');
  await p.image();
  assert.equal(p.on(), 0);
  assert.equal(p.source, 0);
});

test('AttendEye: the camera arriving late does not send the list back to the first student', async () => {
  const { p, start } = await attendeye('btn-roll-call', 'ae-btn-exit-rc');
  await start();
  await p.press('ae-btn-present');
  await p.accept(0);
  await p.image();
  assert.equal(vm.runInContext('phase', p.window), 'feedback'); // it was «reading» again, on a student already marked
});

test('GestiEdu: with «No enviar» the camera goes off, it says why and the way back has the focus', async () => {
  const p = await open(['gestiedu.js']).ready();
  await p.press('btn-start');
  await p.accept(0);
  await p.image();
  assert.equal(p.on(), 1);
  p.status('disconnected');
  assert.equal(p.on(), 0);
  assert.equal(p.source, 0);
  assert.equal(p.window.focused, p.get('btn-cam-dismiss'));
  assert.ok(p.made('camera-overlay').innerHTML.includes('No podemos ver tus manos'));
});

test('GestiEdu: if the server drops in the middle of a game, the quiz waits for it', async () => {
  const p = await open(['gestiedu.js']).ready();
  await p.press('btn-start');
  await p.accept(0);
  await p.image();
  p.status('connected');
  p.status('disconnected');
  assert.equal(p.on(), 1);
});

test('every page that asks for the camera is accounted for', () => {
  const asking = fs.readdirSync(JS).filter((f) => f.endsWith('.js') && /getUserMedia\(/.test(fs.readFileSync(path.join(JS, f), 'utf8').replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')));
  // Without a way out except leaving the page, which takes the browser's question with it; the button to ask again is not there meanwhile.
  const noExit = ['airpiano.js', 'diagnostico.js', 'gestiedu.js', 'signstudio.js', 'virtualpainter.js'];
  const tested = ['attendeye.js', 'aula.js', 'landing-camera.js', 'motivasign.js', 'validacion.js', 'webcam.js'];
  assert.deepEqual(asking.sort(), [...noExit, ...tested].sort());
});
