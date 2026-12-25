/**
 * HandsOnEdu — landing page logic (REQ-025)
 *
 * Everything here works without the 3D scene: reading panel, chosen sign,
 * hand prints. The scene (landing-scene.js, landing-story.js, hand.bin) is
 * fetched after the page is ready and only when a real GPU will draw it;
 * otherwise the still images of the same scene stay.
 *
 * `?gl=sw` forces the scene without a GPU (tests); `?escena=fija` forces the stills.
 */
(function (global) {
  'use strict';

  // ── Pure helpers (tests/js/landing.test.cjs) ───────────────────────────────

  const VIEW_KEY = 'maki.vista';
  const PRINTS_KEY = 'ho.portada.huellas';
  const MAX_PRINTS = 12;
  const OPTIONS = {
    contraste: ['auto', 'claro', 'oscuro', 'contraste-claro', 'contraste-oscuro', 'suave'],
    letra: ['sitio', 'lexend', 'opendyslexic', 'sistema'],
    tamano: ['100', '115', '130', '150'],
    espacio: ['normal', 'amplio'],
    movimiento: ['auto', 'quieto'],
  };
  const INK = { achiote: '#D93A1E', anil: '#1F3FBF', retama: '#F6B60D', hoja: '#13805B', cucarda: '#E4577F', naranjilla: '#EE7622' };

  /** Preferences read from storage → always complete and valid. */
  function cleanView(raw) {
    const out = {};
    Object.keys(OPTIONS).forEach((k) => { out[k] = raw && OPTIONS[k].includes(String(raw[k])) ? String(raw[k]) : OPTIONS[k][0]; });
    return out;
  }

  /** The contrast mode that is really shown when the choice is «Automático». */
  function effectiveLook(contrast, dark, more) {
    if (contrast !== 'auto') return contrast;
    if (more) return dark ? 'contraste-oscuro' : 'contraste-claro';
    return dark ? 'oscuro' : 'claro';
  }

  /** Stored prints: drop whatever is not a print of ours. */
  function cleanPrints(raw) {
    const num = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
    return (Array.isArray(raw) ? raw : []).filter((p) => p && /^[a-z-]+$/.test(p.s) && num(p.x, 0, 1) && num(p.y, 0, 1) && num(p.k, 0.02, 2) && num(p.r, -4, 4) && INK[p.c]
      && (p.p === undefined || (Array.isArray(p.p) && p.p.length === 42 && p.p.every((v) => num(v, -3, 3))))).slice(-MAX_PRINTS);
  }

  function yawText(deg) {
    const d = ((deg % 360) + 360) % 360;
    if (d < 20 || d > 340) return 'De frente';
    if (d > 160 && d < 200) return 'Por detrás';
    if (d >= 70 && d <= 110) return 'De lado, por el pulgar';
    if (d >= 250 && d <= 290) return 'De lado, por el meñique';
    return 'Girada ' + Math.round(deg) + ' grados';
  }

  /** The person's own print without the 3D scene: `p` = 21 points [x, y…], y up, one hand length tall → SVG. */
  function ownMark(p) {
    const at = (k) => p[k * 2] + ' ' + -p[k * 2 + 1], line = (ks, w) => '<path stroke-width="' + w + '" d="M' + ks.map(at).join('L') + '"/>';
    const ux = (p[10] + p[34]) / 2 - p[0], uy = (p[11] + p[35]) / 2 - p[1], n = Math.hypot(ux, uy) || 1;
    // The two pads of the heel of the hand: up from the wrist and to each side.
    const heel = (up, side) => (p[0] + (ux * up + uy * side) / n).toFixed(3) + ' ' + -(p[1] + (uy * up - ux * side) / n).toFixed(3);
    const turn = p[10] > p[34] ? 1 : -1;
    return '<svg viewBox="-.81 -.81 1.62 1.62" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">' +
      line([2, 3], 0.116) + line([3, 4], 0.106) + [5, 9, 13, 17].map((k, i) => line([k, k + 1], 0.106 - i * 0.004) + line([k + 1, k + 2], 0.1 - i * 0.004) + line([k + 2, k + 3], 0.094 - i * 0.004)).join('') +
      '<path fill="currentColor" stroke-width=".12" d="M' + [at(5), at(9), at(13), at(17), heel(0.12, -0.13 * turn), heel(0.02, -0.09 * turn), heel(0.02, 0.08 * turn), heel(0.12, 0.13 * turn), at(2)].join('L') + 'Z"/></svg>';
  }

  /** What is said after leaving a print. */
  function printText(count, replaced) {
    if (replaced) return 'Listo. La pared guarda ' + count + ' huellas tuyas: esta reemplaza a la más antigua.';
    return count === 1 ? 'Listo. Tu mano ya está en la pared.' : 'Listo. Llevas ' + count + ' huellas en la pared.';
  }

  const api = { cleanView: cleanView, effectiveLook: effectiveLook, cleanPrints: cleanPrints, yawText: yawText, printText: printText, ownMark: ownMark, OPTIONS: OPTIONS, MAX_PRINTS: MAX_PRINTS };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ── Page ───────────────────────────────────────────────────────────────────

  const doc = document, root = doc.documentElement;
  const $ = (id) => doc.getElementById(id);
  const all = (sel) => Array.from(doc.querySelectorAll(sel));
  const query = new URLSearchParams(location.search);
  const media = { dark: matchMedia('(prefers-color-scheme: dark)'), more: matchMedia('(prefers-contrast: more)'), still: matchMedia('(prefers-reduced-motion: reduce)') };
  let story = null;

  const store = {
    get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; } },
    set(key, value) { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* storage blocked: only for this visit */ } },
  };

  // ── «A tu manera» ──────────────────────────────────────────────────────────

  let view = cleanView(store.get(VIEW_KEY));
  const look = () => effectiveLook(view.contraste, media.dark.matches, media.more.matches);
  const quiet = () => view.movimiento === 'quieto' || media.still.matches;
  const panel = $('lp-panel'), form = $('lp-panel-form'), ways = $('lp-ways');

  function showView() {
    Object.keys(OPTIONS).forEach((k) => {
      root.setAttribute('data-' + k, view[k]);
      form.elements[k].value = view[k];
    });
    all('#lp-ways input').forEach((i) => { i.checked = i.value === look(); });
    const theme = doc.querySelector('meta[name="theme-color"]');
    theme.content = getComputedStyle(root).getPropertyValue('--bg').trim();
    if (story) { story.setLook(look()); story.quiet = quiet(); }
    $('lp-pause').hidden = !story || quiet();
    drawFallbackPrints();
  }
  function choose(key, value) {
    const before = quiet();
    view = cleanView(Object.assign({}, view, { [key]: value }));
    store.set(VIEW_KEY, view);
    showView();
    if (key !== 'contraste') relayout();
    if (before && !quiet()) loadScene();
  }
  form.addEventListener('change', (e) => choose(e.target.name, e.target.value));
  ways.addEventListener('change', (e) => { choose('contraste', e.target.value); });
  $('lp-panel-reset').addEventListener('click', () => {
    view = cleanView(null);
    store.set(VIEW_KEY, null);
    showView();
    relayout();
  });
  function openPanel() { panel.showModal(); $('lp-panel-t').focus(); panel.scrollTop = 0; }
  $('lp-access').addEventListener('click', openPanel);
  all('[data-open-access]').forEach((b) => b.addEventListener('click', openPanel));
  all('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));
  Object.values(media).forEach((m) => m.addEventListener('change', () => { showView(); if (!quiet()) loadScene(); }));

  // ── Scroll: chapter in the header, titles that open, active activity ───────

  const chapters = all('.lp-ch'), verbs = all('.lp-verb'), plays = all('#lp-plays li'), list = $('lp-plays'), playSpot = doc.querySelector('.lp-spot--play');
  let ticking = false, chapter = null, playing = null, hoverPlay = null;

  function onScroll() {
    ticking = false;
    const vh = global.innerHeight, mid = vh * 0.5;
    const now = chapters.find((c) => { const r = c.getBoundingClientRect(); return r.top < mid && r.bottom > mid; }) || null;
    if (now !== chapter) {
      chapter = now;
      $('lp-count').hidden = !now;
      if (now) {
        $('lp-count-mark').setAttribute('href', '#lp-hand-' + now.dataset.n);
        $('lp-count-text').textContent = 'Capítulo ' + now.dataset.n + ' de ' + chapters.length + ': ' + now.dataset.verb.toLowerCase();
      }
    }
    if (!quiet()) verbs.forEach((v) => {
      const r = v.getBoundingClientRect();
      if (r.bottom < -200 || r.top > vh + 200) return;
      const k = Math.min(1, Math.max(0, (vh * 0.98 - r.top) / (vh * 0.62)));
      const wide = Number(v.dataset.fit) || 100, thin = v.dataset.fit ? 62 : 80; // the mural's title, narrower, would go from two lines to one
      v.style.setProperty('--open', (thin + (wide - thin) * (1 - Math.pow(1 - k, 2))).toFixed(1));
    });
    list.style.setProperty('--cut', Math.round(playSpot.getBoundingClientRect().bottom - list.getBoundingClientRect().top) + 'px');
    let best = null, bestD = Infinity;
    plays.forEach((li) => { const r = li.getBoundingClientRect(), d = Math.abs((r.top + r.bottom) / 2 - vh * 0.52); if (d < bestD) { bestD = d; best = li; } });
    setPlay(hoverPlay || best);
  }
  /** Titles fill their column in any typeface: first with the width axis, then with the size. */
  function fitTitles() {
    const measure = (el, open) => { el.style.setProperty('--open', open); return el.scrollWidth; };
    verbs.filter((v) => v.id !== 'mural-t').forEach((v) => {
      const room = v.parentElement.clientWidth, was = v.style.getPropertyValue('--open');
      v.style.setProperty('--fit', 1);
      v.style.width = 'max-content';
      const thin = measure(v, 62), wide = measure(v, 112), most = Number(v.dataset.wide) || 112;
      const open = wide > thin * 1.05 ? 62 + ((room - thin) / (wide - thin)) * 50 : 62;
      v.dataset.fit = Math.max(62, Math.min(most, open)).toFixed(1);
      v.style.setProperty('--fit', Math.min(1, (room / thin) * 0.99).toFixed(3));
      v.style.width = '';
      v.style.setProperty('--open', was || v.dataset.fit);
    });
    all('.lp-h1 span').forEach((l) => {
      l.style.setProperty('--fit', 1);
      if (view.letra === 'sitio') return;
      // As wide as Archivo would be: the whole column on a phone; on a computer, the share that its size leaves.
      const st = getComputedStyle(l), share = root.clientWidth <= 700 ? 1 : parseFloat(st.fontSize) / ((l.clientWidth * st.getPropertyValue('--k')) / 100);
      const r = doc.createRange();
      r.selectNodeContents(l);
      l.style.setProperty('--fit', ((l.clientWidth * share * 0.99) / r.getBoundingClientRect().width).toFixed(3));
    });
  }
  function requestScroll() { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }
  function setPlay(li) {
    if (!li || li === playing) return;
    playing = li;
    plays.forEach((o) => o.toggleAttribute('data-on', o === li));
    if (story) story.play(li.dataset.play);
  }
  plays.forEach((li) => {
    li.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') { hoverPlay = li; setPlay(li); } });
    li.addEventListener('pointerleave', () => { hoverPlay = null; });
    li.addEventListener('focusin', () => { hoverPlay = li; setPlay(li); });
    li.addEventListener('focusout', () => { hoverPlay = null; });
  });
  addEventListener('scroll', requestScroll, { passive: true });

  // ── Chosen sign ────────────────────────────────────────────────────────────

  const signs = $('lp-signs'), range = $('lp-turn-range'), signImg = $('lp-sign-img'), left = $('lp-left');
  let yaw = 0, mirror = false;

  function showSign() {
    const id = signs.elements.sign.value;
    all('#lp-cards .lp-card').forEach((c) => c.toggleAttribute('data-off', c.dataset.sign !== id));
    range.value = String(yaw);
    range.setAttribute('aria-valuetext', yawText(yaw));
    all('.lp-chip[data-yaw]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.yaw) === yaw)));
    left.setAttribute('aria-pressed', String(mirror));
    if (story) { story.sign = { pose: id, yaw: yaw, mirror: mirror }; story.counting = false; story.wake(); return; }
    const side = yaw === 75 ? '-lado' : yaw === 180 ? '-detras' : '';
    const src = '/static/landing/img/sign-' + id + side + '.webp';
    if (!signImg.src.endsWith(src)) signImg.src = src;
    signImg.style.transform = 'translate(-50%, -50%)' + (mirror ? ' scaleX(-1)' : '');
  }
  signs.addEventListener('submit', (e) => e.preventDefault());
  signs.addEventListener('change', (e) => { if (e.target.name === 'sign') showSign(); });
  range.addEventListener('input', () => { yaw = Number(range.value); showSign(); });
  all('.lp-chip[data-yaw]').forEach((b) => b.addEventListener('click', () => { yaw = Number(b.dataset.yaw); showSign(); }));
  left.addEventListener('click', () => { mirror = !mirror; showSign(); });
  $('lp-turn').hidden = false;
  range.hidden = true; // the slider needs the 3D hand; the three views do not
  range.previousElementSibling.hidden = true;
  (function () { // drag the hand sideways; a vertical swipe keeps scrolling the page
    const spot = $('lp-sign-spot');
    let from = null;
    spot.addEventListener('pointerdown', (e) => { if (story) { from = { x: e.clientX, yaw: yaw }; spot.setPointerCapture(e.pointerId); } });
    spot.addEventListener('pointermove', (e) => {
      if (!from) return;
      yaw = Math.max(-90, Math.min(180, Math.round((from.yaw + (e.clientX - from.x) * (mirror ? -0.6 : 0.6)) / 5) * 5));
      showSign();
    });
    ['pointerup', 'pointercancel'].forEach((t) => spot.addEventListener(t, () => { from = null; }));
  })();

  // ── Hand prints of the visitor ─────────────────────────────────────────────

  let mine = cleanPrints(store.get(PRINTS_KEY));
  const layer = doc.createElement('div');
  $('lp-stage').append(layer);

  const section = (id) => { const el = $(id); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height }; };
  function locate(p) { const s = section(p.s); return s && { x: s.x + p.x * s.w, y: s.y + p.y * s.h }; }
  const hands = () => parseFloat(getComputedStyle(root).getPropertyValue('--hands')) || 1; // size of every hand, set in landing.css
  const sizeOf = (p) => p.k * Math.min(root.clientWidth, 1500);
  const shapeOf = (p) => (p.p ? { points: Array.from({ length: 21 }, (_, i) => [p.p[i * 2], p.p[i * 2 + 1]]), radius: HO.LandingHand.RADIUS } : null);

  function drawFallbackPrints() {
    layer.textContent = '';
    if (story) return;
    const flat = look().startsWith('contraste');
    mine.forEach((p) => {
      const at = locate(p);
      if (!at) return;
      const el = doc.createElement('i'), size = sizeOf(p) * 1.62;
      el.className = 'lp-print';
      el.style.cssText = 'left:' + (at.x - size / 2) + 'px;top:' + (at.y - size / 2) + 'px;width:' + size + 'px;color:' + (flat ? 'var(--text)' : INK[p.c]) + ';transform:rotate(' + -p.r + 'rad)';
      if (p.p) { el.classList.add('lp-print--own'); el.innerHTML = ownMark(p.p); }
      layer.append(el);
    });
  }
  function toStory(p) {
    const at = locate(p);
    if (!at) return null;
    const out = { at: p, x: at.x, y: at.y, size: sizeOf(p), rot: p.r, ink: p.c };
    if (p.p) out.tile = story.bakeOwn(shapeOf(p));
    return out;
  }
  function refreshMine() {
    $('lp-mine').hidden = !mine.length;
    drawFallbackPrints();
  }
  let replaced = false; // the last print took the place of the oldest one
  /** Leave a print at a page point; `extra` may carry colour and the person's own shape. */
  function leavePrint(x, y, size, extra) {
    const host = all('main > section').find((s) => { const r = s.getBoundingClientRect(); return y >= r.top + scrollY && y <= r.bottom + scrollY; });
    if (!host) return null;
    const g = $('lp-gap').getBoundingClientRect(), gx = g.left + g.width / 2, gy = g.top + scrollY + g.height / 2, near = Math.min(g.width, g.height) * 0.5;
    if (Math.hypot(x - gx, y - gy) < near && !mine.some((q) => { const at = locate(q); return at && Math.hypot(at.x - gx, at.y - gy) < near * 0.6; })) { x = gx; y = gy; } // the free place
    // Anchored to its section; around the free place, to that place, which moves when the text above grows.
    const inGap = Math.abs(x - gx) <= g.width / 2 && Math.abs(y - gy) <= g.height / 2;
    const s = section(inGap ? 'lp-gap' : host.id), round = (v) => Math.round(v * 1e4) / 1e4;
    const inks = Object.keys(INK);
    const p = Object.assign({ s: inGap ? 'lp-gap' : host.id, x: round((x - s.x) / s.w), y: round((y - s.y) / s.h), k: round(size / Math.min(root.clientWidth, 1500)),
      r: round((Math.random() - 0.5) * 0.5), c: inks[(mine.length + 1) % inks.length] }, extra);
    if (!cleanPrints([p]).length) return null;
    mine.push(p);
    replaced = mine.length > MAX_PRINTS;
    if (replaced) { const oldest = mine.shift(); if (story) story.forget(oldest); }
    store.set(PRINTS_KEY, mine);
    refreshMine(); // first: its text may push the place down
    if (story) { const q = toStory(p); q.wet = 1; story.stamp(q); }
    return p;
  }
  const said = { hero: $('lp-said'), mural: $('lp-said-mural') };
  const HERO_PLACES = [[0.42, -0.36], [-0.5, 0.36], [0.5, 0.42], [-0.42, -0.5], [0.12, -0.5], [0.05, 0.12]];
  const HERO_PLACES_WIDE = [[0.03, 0.3], [-0.5, 0.28], [0.03, -0.24], [0.56, 0.28]]; // phone: title above, text below
  let turn = 0;
  function stampFrom(where) {
    const el = where === 'hero' ? doc.querySelector('.lp-spot--hero') : $('lp-gap');
    const r = el.getBoundingClientRect(), u = Math.min(r.width, r.height) * hands();
    const places = r.width > r.height * 1.15 ? HERO_PLACES_WIDE : HERO_PLACES;
    const spot = where === 'hero' ? places[turn++ % places.length] : mine.some((p) => p.s === 'lp-gap') ? [(Math.random() - 0.5) * 0.9, (Math.random() - 0.5) * 0.7] : [0, 0];
    leavePrint(r.left + r.width / 2 + spot[0] * u, r.top + scrollY + r.height / 2 + spot[1] * u, u * (where === 'hero' ? 0.36 : 0.74), where === 'mural' && !spot[0] ? { r: 0.08 } : null);
    said[where].textContent = printText(mine.length, replaced);
    // On a phone the place may be out of the window: bring it in, after the text has grown.
    const now = el.getBoundingClientRect(), seen = Math.min(now.bottom, innerHeight) - Math.max(now.top, 60);
    if (seen < now.height * 0.75) el.scrollIntoView({ block: 'nearest', behavior: quiet() ? 'auto' : 'smooth' });
  }
  all('[data-stamp]').forEach((b) => { b.hidden = false; b.addEventListener('click', () => stampFrom(b.dataset.stamp)); });
  $('lp-forget').addEventListener('click', () => {
    mine = [];
    store.set(PRINTS_KEY, null);
    if (story) story.forget();
    refreshMine();
    said.mural.textContent = 'Tus huellas se borraron de este navegador.';
    doc.querySelector('[data-stamp="mural"]').focus();
  });
  // Touching the bare wall. A click, not a pointerdown: a swipe must keep scrolling.
  doc.querySelector('main').addEventListener('click', (e) => {
    if (e.defaultPrevented || e.target.closest('a, button, input, label, summary, details, table, figure, dialog, [data-cal], .lp-spot--sign, .lp-turn')) return;
    if (String(getSelection())) return;
    leavePrint(e.clientX, e.clientY + scrollY, Math.max(110, Math.min(230, root.clientWidth * 0.14)));
  });

  // ── Scene ──────────────────────────────────────────────────────────────────

  const script = (src) => new Promise((ok, no) => { const s = doc.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error(src)); doc.head.append(s); });
  let loading = null;

  function areas() {
    const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height }; };
    const grow = (r, k) => ({ x: r.x - k, y: r.y - k, w: r.w + 2 * k, h: r.h + 2 * k });
    const gap = rect($('lp-gap')), u = Math.min(gap.w, gap.h);
    const st = getComputedStyle(list), fades = (st.maskImage || st.webkitMaskImage || 'none') !== 'none'; // the CSS decides when
    return {
      height: Math.round(doc.body.getBoundingClientRect().height),
      hands: hands(),
      washes: all('[data-cal]').map((el) => Object.assign(rect(el), { list: fades && list.contains(el) })).filter((r) => r.w > 0),
      mural: rect($('lp-mural-art')),
      holes: [grow(rect(doc.querySelector('.lp-mural-copy')), 18), { x: gap.x + gap.w / 2 - u * 0.42, y: gap.y + gap.h / 2 - u * 0.46, w: u * 0.84, h: u * 0.92 }],
      row: rect($('lp-row')),
      band: rect($('lp-foot')).y - 7,
    };
  }
  const fingers = { thumb: 'thumb', index: 'index', middle: 'middle', ring: 'ring', pinky: 'pinky' };
  let lastRead = '';
  function onRead(points) {
    // The app's own reading (ho-hands.js), run on the points of the 3D hand.
    const up = HO.fingerStates(points.map((p) => ({ x: p[0], y: -p[1], z: 0 })));
    const key = Object.keys(fingers).map((f) => (up[f] ? 1 : 0)).join('');
    if (key === lastRead) return;
    lastRead = key;
    all('#lp-read li').forEach((li) => {
      const on = !!up[li.dataset.finger];
      li.toggleAttribute('data-up', on);
      li.querySelector('b').textContent = on ? 'estirado' : 'doblado';
    });
  }
  const prop = $('lp-prop');
  function onProp(kind, value) {
    prop.hidden = value === null;
    if (kind === 'answer') prop.textContent = value || '';
    else if (kind === 'game') prop.innerHTML = value === null ? '' : '<svg class="lp-mark" viewBox="0 0 64 64"><use href="#lp-hand-' + Number(value) + '"/></svg>';
  }

  function stillOnly() {
    const saver = navigator.connection && navigator.connection.saveData;
    return query.get('escena') === 'fija' || quiet() || saver;
  }
  /**
   * Context for the scene, or null when it would be drawn by software (no GPU,
   * virtual machine, PageSpeed): there the still images do better. `force` skips the check.
   */
  function context(canvas, force) {
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: true, depth: true, stencil: false, powerPreference: 'high-performance',
      failIfMajorPerformanceCaveat: !force, preserveDrawingBuffer: false,
    });
    if (!gl || force) return gl;
    let name = String(gl.getParameter(gl.RENDERER)); // Firefox tells the real one here
    const info = /webkit/i.test(name) && gl.getExtension('WEBGL_debug_renderer_info');
    if (info) name = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name) ? null : gl;
  }

  function loadScene() {
    if (loading || stillOnly()) return;
    loading = (async () => {
      const force = query.get('gl') === 'sw';
      const canvas = $('lp-wall');
      const gl = context(canvas, force);
      if (!gl) return;
      const [res] = await Promise.all([fetch('/static/landing/hand.bin'), script('/static/js/landing-hand.js').then(() => script('/static/js/landing-scene.js')).then(() => script('/static/js/landing-story.js')), script('/static/js/ho-hands.js')]);
      if (!res.ok) throw new Error('hand.bin ' + res.status);
      const made = new HO.LandingStory.Story({
        canvas: canvas, gl: gl, hand: await res.arrayBuffer(), look: look(), quiet: quiet(),
        spots: () => { const o = {}; all('[data-spot]').forEach((el) => { o[el.dataset.spot] = el; }); return o; },
        areas: areas, locate: locate, onRead: onRead, onProp: onProp, onLost: sceneLost,
        onShown: () => { root.classList.add('lp-live'); $('lp-read').hidden = false; relayout(); },
      });
      story = made;
      made.sign = { pose: signs.elements.sign.value, yaw: yaw, mirror: mirror };
      if (playing) made.playing = playing.dataset.play;
      await made.start();
      if (story !== made) return; // the context was lost meanwhile
      mine.forEach((p) => { const q = toStory(p); if (q) made.prints.mine.push(made._print(q)); });
      made.version++;
      range.hidden = false;
      range.previousElementSibling.hidden = false;
      all('[data-camera]').forEach((b) => { b.hidden = !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia); });
      showView();
    })().catch((err) => { console.info('Escena 3D no disponible:', err && err.message); sceneLost(); });
  }
  /** Back to the still images: no context, or it was lost. */
  function sceneLost() {
    if (story) story.stop();
    story = null;
    root.classList.remove('lp-live');
    $('lp-read').hidden = true;
    $('lp-pause').hidden = true;
    range.hidden = true;
    range.previousElementSibling.hidden = true;
    prop.hidden = true;
    all('[data-camera]').forEach((b) => { b.hidden = true; });
    if (cam.open) cameraOut('La escena 3D se cerró, y la cámara necesita de ella. Tus huellas siguen guardadas.');
    if (yaw !== 0 && yaw !== 75 && yaw !== 180) yaw = 0;
    showSign();
    refreshMine();
  }

  addEventListener('pointermove', (e) => {
    if (!story || e.pointerType === 'touch') return;
    story.pointer = { x: e.clientX / innerWidth, y: e.clientY / innerHeight, on: 1 };
  }, { passive: true });
  $('lp-pause').addEventListener('click', (e) => {
    // Only the name changes: a pressed state too would say «Reanudar, pressed».
    story.paused = e.currentTarget.toggleAttribute('data-paused');
    e.currentTarget.querySelector('.lp-tool-text').textContent = story.paused ? 'Reanudar movimiento' : 'Pausar movimiento';
  });

  // ── Camera, only when asked ────────────────────────────────────────────────

  const cam = $('lp-cam'), camLive = $('lp-cam-live'), camOff = $('lp-cam-off'), camPlain = $('lp-cam-plain');
  const camAgain = Object.assign(camPlain.cloneNode(), { id: 'lp-cam-again' });
  camPlain.before(camAgain);
  let camera = null, opener = null, wasOn = false;

  all('[data-camera]').forEach((b) => b.addEventListener('click', () => {
    opener = b;
    wasOn = false;
    $('lp-cam-ask').hidden = false;
    camLive.hidden = true;
    cam.classList.remove('lp-cam--on');
    cam.showModal();
    $('lp-cam-t').focus();
  }));
  all('[data-cam-close]').forEach((b) => b.addEventListener('click', () => cam.close()));

  /** What the header and the dialog leave free of the window: from, to. */
  const camFree = () => [Math.max(0, $('lp-top').getBoundingClientRect().bottom), cam.getBoundingClientRect().top];
  /** The part of it with wall behind, across the free place of the mural. */
  function cameraArea() {
    const g = $('lp-gap').getBoundingClientRect(), [top, end] = camFree(), x = Math.max(0, g.left);
    return { left: x, top: top, width: Math.min(root.clientWidth, g.right) - x, height: Math.max(80, Math.min(end, $('mural').getBoundingClientRect().bottom) - top) };
  }
  /** Bring the free place of the mural to the middle of that part. */
  function frameGap() {
    const [top, end] = camFree(), g = $('lp-gap').getBoundingClientRect();
    scrollBy({ top: g.top + g.height / 2 - (top + end) / 2, behavior: 'instant' });
  }
  /** `off`: no camera; the dialog says why and what can be done. */
  function cameraView(off) {
    $('lp-cam-ask').hidden = true;
    camLive.hidden = false;
    cam.classList.add('lp-cam--on');
    cam.classList.toggle('lp-cam--off', off);
    camPlain.hidden = !off;
    camAgain.hidden = true;
    camOff.textContent = off ? 'Cerrar' : 'Apagar la cámara';
    camOff.focus();
  }
  /** `again`: text of the button that turns it on once more, if that makes sense. */
  function cameraOut(why, again) {
    if (camera) camera.stop();
    camera = null;
    cameraView(true);
    $('lp-cam-msg').textContent = why;
    camAgain.hidden = !again;
    camAgain.textContent = again || '';
  }
  async function cameraOn() {
    wasOn = true;
    $('lp-cam-msg').textContent = '';
    cameraView(false);
    frameGap();
    try {
      if (!HO.LandingCamera) await script('/static/js/landing-camera.js');
    } catch (_) {
      if (cam.open) cameraOut('No se pudo cargar esta parte. Revisa tu conexión y vuelve a intentar.', 'Intentar otra vez');
      return;
    }
    if (!cam.open || camLive.hidden || camera || !story) return; // closed meanwhile
    camera = HO.LandingCamera.start({
      story: story, area: cameraArea, out: cameraOut,
      leave: (x, y, size, extra) => { leavePrint(x, y, size, extra); return printText(mine.length, replaced); },
    });
  }
  $('lp-cam-on').addEventListener('click', cameraOn);
  camAgain.addEventListener('click', cameraOn);
  camOff.addEventListener('click', () => cam.close());
  camPlain.addEventListener('click', () => { cam.close(); stampFrom('mural'); });
  cam.addEventListener('close', () => {
    if (camera) camera.stop();
    camera = null;
    // The browser returns the focus to the button that opened it, which may be far from here or gone.
    if (wasOn) doc.querySelector(story ? '#mural [data-camera]' : '[data-stamp="mural"]').focus();
    else if (opener.hidden) { const t = opener.closest('section').querySelector('h2'); t.tabIndex = -1; t.focus(); }
    if (doc.activeElement !== doc.body) doc.activeElement.scrollIntoView({ block: 'nearest' }); // the browser gives it the focus without showing it
  });
  addEventListener('pagehide', () => { if (camera) camera.stop(); });
  const reframe = () => { if (cam.open && !camLive.hidden && !cam.classList.contains('lp-cam--off')) frameGap(); };
  new ResizeObserver(reframe).observe(cam); // the box grows with what it says
  addEventListener('resize', () => requestAnimationFrame(reframe));

  // ── Menu of sections, where the header has no room for them ────────────────

  const nav = doc.querySelector('.lp-nav');
  if (nav.popover) { // it opens and closes without this
    nav.addEventListener('beforetoggle', () => nav.style.setProperty('--under', Math.round($('lp-top').getBoundingClientRect().bottom) + 'px'));
    nav.addEventListener('click', (e) => { if (e.target.closest('a')) nav.hidePopover(); });
    let width = innerWidth;
    addEventListener('resize', () => { // not when only the height changes: a phone does that while scrolling
      if (innerWidth !== width && nav.matches(':popover-open')) nav.hidePopover();
      width = innerWidth;
    });
  }

  // The header keeps to one line: it gives up the words of the pause button, then the chapter, the list and, if that is not enough, following the page.
  function fitBar() {
    if (nav.popover && nav.matches(':popover-open')) return; // the list is out of the header now
    const bar = $('lp-top'), count = $('lp-count'), text = $('lp-count-text'), pause = $('lp-pause'), was = [count.hidden, text.textContent, pause.hidden];
    count.hidden = pause.hidden = false; // as when it is fullest
    text.textContent = 'Capítulo 2 de 5: enseña';
    for (let n = 0; n <= 4; n++) {
      bar.dataset.tight = n;
      if ($('lp-access').offsetTop < bar.firstElementChild.offsetTop + bar.firstElementChild.offsetHeight) break;
    }
    [count.hidden, text.textContent, pause.hidden] = was;
  }

  // An activity taller than the window (large letters, little screen) is reached with Tab by its beginning, not by its middle.
  doc.querySelector('.lp-plays').addEventListener('focusin', (e) => requestAnimationFrame(() => {
    const a = e.target;
    if (a.matches(':focus-visible') && a.offsetHeight > innerHeight * 0.7) a.scrollIntoView({ block: 'start', behavior: 'instant' });
  }));

  // ── Layout and start ───────────────────────────────────────────────────────

  let pending = 0;
  function relayout() {
    if (pending) return;
    pending = requestAnimationFrame(() => { pending = 0; fitBar(); fitTitles(); if (story) story.layout(); else drawFallbackPrints(); onScroll(); });
  }
  addEventListener('resize', relayout);
  if (doc.fonts) doc.fonts.ready.then(relayout);
  const sizes = new ResizeObserver(relayout);
  sizes.observe(doc.querySelector('main'));
  all('[data-cal]').forEach((el) => sizes.observe(el)); // a text that grows takes its lime with it

  showView();
  fitBar();
  fitTitles();
  refreshMine();
  range.setAttribute('aria-valuetext', yawText(0));
  all('.lp-chip[data-yaw="0"]').forEach((b) => b.setAttribute('aria-pressed', 'true'));
  onScroll();
  const idle = global.requestIdleCallback || ((f) => setTimeout(f, 200));
  if (doc.readyState === 'complete') idle(loadScene, { timeout: 1200 });
  else addEventListener('load', () => idle(loadScene, { timeout: 1200 }));
  global.HO = global.HO || {};
  global.HO.landing = { get story() { return story; }, relayout: relayout };
})(typeof window !== 'undefined' ? window : globalThis);
