/* Validación → Contenido (/validacion, REQ-023): is what the platform shows of
 * each sign right? Two parties say so, each with a personal link: a
 * sign-language professional and a deaf person. No camera.
 *
 *   /validacion#contenido        the teacher: links of the reviewers and report
 *   /validacion#reconocimiento   the camera tests (validacion.js)
 *   /validacion#revisor=<code>   a reviewer: the signs and their own answers
 *
 * The code of a link only travels in the X-Review-Token header. Every answer is
 * saved as it is given; until the server confirms it, it waits in this browser
 * (Outbox) and the page says so. The logic without DOM is exported for node tests. */
(function (root) {
  'use strict';

  const CHOICES = { yes: 'Sí', partly: 'En parte', no: 'No', unsure: 'No sé' };
  const PARTIES = { professional: 'Profesional en lengua de señas', deaf: 'Persona sorda' };
  const GROUPS = { hand3d: 'Con mano 3D', static: 'Quietas, sin mano 3D', dynamic: 'Con movimiento' };
  const STATES = { approved: 'Aprobada', disagree: 'En desacuerdo', correct: 'Por corregir', missing: 'Falta una parte', undocumented: 'Sin descripción' };
  const PENDING = 'ho.content.pending.';   // + reviewer id + '.' + sign id
  const TEXTS = ['better', 'which', 'note'];

  /** Code of a reviewer's link in the fragment of the address, or null. */
  function codeFrom(hash) {
    const m = /^#revisor=([\w.~-]+)$/.exec(hash || '');
    return m ? m[1] : null;
  }

  // ── Answers ─────────────────────────────────────────────────────────────
  // {answers: {description, hand3d, videos: {id: choice}, better, other_way, which, note},
  //  seen: {description, hand3d, videos: {id: fingerprint}}}: `seen` is what was in front when answering.

  function blank() {
    return { answers: { description: null, hand3d: null, videos: {}, better: '', other_way: null, which: '', note: '' },
      seen: { description: null, hand3d: null, videos: {} } };
  }
  const isVideo = (key) => key.startsWith('video:');
  const read = (from, key) => (isVideo(key) ? (from.videos || {})[key.slice(6)] : from[key]) || null;

  /** What a sign shows → its fingerprint now: description, hand3d, video:<id>. */
  function pieces(sign) {
    const out = {};
    if (sign.seen) out.description = sign.seen;
    if (sign.hand3d) out.hand3d = sign.hand3d.seen;
    for (const v of sign.videos) out['video:' + v.id] = v.seen;
    return out;
  }

  /** The answer about one piece, if it is about what the sign shows now. */
  function current(sign, draft, key) {
    return read(draft.seen, key) === pieces(sign)[key] ? read(draft.answers, key) : null;
  }

  /** An answer given before that piece changed (it has to be asked again), or null. */
  function outdated(sign, draft, key) {
    return current(sign, draft, key) ? null : read(draft.answers, key);
  }

  /** A copy of the draft with one more answer and the fingerprint of what it is about. */
  function answer(sign, draft, key, value) {
    const next = JSON.parse(JSON.stringify({ answers: draft.answers, seen: draft.seen }));
    if (isVideo(key)) {
      next.answers.videos[key.slice(6)] = value;
      next.seen.videos[key.slice(6)] = pieces(sign)[key];
    } else {
      next.answers[key] = value;
      if (key === 'description' || key === 'hand3d') next.seen[key] = pieces(sign)[key];
    }
    return next;
  }

  /** 'done' | 'partial' | 'none'. With nothing to look at, describing the sign is the answer. */
  function progress(sign, draft) {
    const keys = Object.keys(pieces(sign));
    const a = draft.answers;
    const given = keys.map((k) => current(sign, draft, k)).concat(a.other_way, keys.length ? [] : a.better.trim());
    if (given.every(Boolean)) return 'done';
    return given.some(Boolean) || TEXTS.some((k) => a[k].trim()) ? 'partial' : 'none';
  }

  const groupOf = (sign) => (sign.hand3d ? 'hand3d' : sign.kind);
  /** First the signs with a 3D hand, then the still ones, then the ones that move; inside, the catalog's order. */
  function inOrder(signs) {
    return Object.keys(GROUPS).flatMap((g) => signs.filter((s) => groupOf(s) === g));
  }

  // ── Saving ──────────────────────────────────────────────────────────────

  /**
   * Answers on their way to the server. Each one stays in `storage` until the
   * server confirms it, under its own key: two tabs do not erase each other's.
   * o: {storage, prefix, send(signId, body, closing) → row, newId(), onChange(), onSaved(signId, row), later(fn, ms) → cancel}
   */
  function Outbox(o) {
    Object.assign(this, o);
    this.items = {};
    this.closed = null;      // the link stopped working: what the server said
    this.offline = false;
    this.unsafe = false;     // this browser does not keep a copy
    this.busy = false;
    this.wait = 0;
    this.cancel = null;
    for (const key of this._keys()) {
      try {
        const it = JSON.parse(this.storage.getItem(key));
        if (it && it.answers && it.seen && Array.isArray(it.base)) this.items[key.slice(this.prefix.length)] = Object.assign(it, { problem: null });
      } catch (_) { /* not ours */ }
    }
  }
  Outbox.prototype._keys = function () {
    try {
      return Array.from({ length: this.storage.length }, (_, i) => this.storage.key(i)).filter((k) => k && k.startsWith(this.prefix));
    } catch (_) { return []; }
  };
  Outbox.prototype._keep = function (signId) {
    const it = this.items[signId];
    if (it) it.kept = true;
    try {
      if (it) this.storage.setItem(this.prefix + signId, JSON.stringify(it));
      else this.storage.removeItem(this.prefix + signId);
    } catch (_) { if (it) it.kept = false; }
    this.unsafe = this.waiting().some((id) => !this.items[id].kept);
  };
  Outbox.prototype.waiting = function () { return Object.keys(this.items); };
  Outbox.prototype.problems = function () { return this.waiting().filter((id) => this.items[id].problem); };

  /** New answers for a sign, written on top of the save `savedId` (null: the first one). */
  Outbox.prototype.put = function (signId, draft, savedId) {
    const old = this.items[signId];
    const base = old ? old.base : savedId ? [savedId] : [];
    this.items[signId] = { answers: draft.answers, seen: draft.seen, base: base, id: null, problem: old && old.problem === 'conflict' ? 'conflict' : null };
    this._keep(signId);
    this.onChange();
  };
  /** After a conflict: these answers go on top of `savedId`, or are dropped. */
  Outbox.prototype.settle = function (signId, savedId) {
    if (savedId) Object.assign(this.items[signId], { base: [savedId], id: null, problem: null });
    else delete this.items[signId];
    this._keep(signId);
    this.onChange();
  };

  Outbox.prototype._body = function (signId) {
    const it = this.items[signId];
    if (!it.id) {
      // Remembered before sending: if the reply gets lost, the server may already have this one.
      it.id = this.newId();
      it.base = it.base.concat(it.id).slice(-100);
      this._keep(signId);
    }
    return { id: it.id, base: it.base, answers: it.answers, seen: it.seen };
  };

  Outbox.prototype.flush = async function () {
    if (this.cancel) { this.cancel(); this.cancel = null; }
    if (this.busy || this.closed) return;
    this.busy = true;
    let failed = false;
    this.onChange();
    for (let id; !failed && (id = this.waiting().find((x) => !this.items[x].problem));) {
      const it = this.items[id];
      try {
        const row = await this.send(id, this._body(id));
        this.offline = false;
        this.wait = 0;
        const now = this.items[id];
        if (now === it) delete this.items[id];
        else if (now) now.base = [row.id];          // more was answered meanwhile: it goes on top of this one
        this._keep(id);
        this.onSaved(id, row);
      } catch (err) {
        if (err.status === 401 || err.status === 403) { this.closed = err.message; failed = true; }
        else if (!err.status || err.status >= 500 || err.status === 408 || err.status === 429) { this.offline = true; failed = true; }
        else if (this.items[id]) this.items[id].problem = err.status === 409 ? 'conflict' : err.message;
      }
      this.onChange();
    }
    this.busy = false;
    this.onChange();
    if (this.offline && this.waiting().length) {
      this.wait = Math.min(60000, this.wait * 2 || 4000);
      this.cancel = this.later(() => this.flush(), this.wait);
    }
  };
  /** The page is closing: everything at once, without waiting for the replies. */
  Outbox.prototype.leave = function () {
    if (this.closed) return;
    for (const id of this.waiting()) if (!this.items[id].problem) this.send(id, this._body(id), true).catch(() => { /* it is still in the browser */ });
  };

  // ── Report ──────────────────────────────────────────────────────────────

  function stateText(row) {
    if (row.state !== 'missing') return STATES[row.state];
    return row.missing.length > 1 ? 'Faltan las dos partes' : 'Falta: ' + PARTIES[row.missing[0]].toLowerCase();
  }

  function countStates(rows) {
    const out = Object.fromEntries(Object.keys(STATES).map((k) => [k, 0]));
    for (const r of rows) out[r.state] += 1;
    return out;
  }

  /** [[label, choice, still counts]] of what someone answered. Videos by their number in the page, or by id once retired. */
  function choicesOf(a, sign) {
    const number = (id) => (sign ? sign.videos.findIndex((v) => v.id === id) + 1 : 0) || id;
    return [['Descripción', a.description, 'description'], ['Mano 3D', a.hand3d, 'hand3d']]
      .concat(Object.keys(a.videos).map((v) => ['Video ' + number(v), a.videos[v], 'video:' + v]))
      .filter((x) => x[1]).map((x) => [x[0], CHOICES[x[1]], a.current.includes(x[2])]);
  }

  // A note that starts like a formula must not run in the spreadsheet; semicolon + BOM: Excel in Spanish.
  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  const CSV_COLUMNS = ['sena', 'glosa', 'estado', 'revisor', 'rol', 'fecha', 'descripcion_correcta', 'mano_3d_bien', 'videos', 'ya_no_cuenta',
    'como_la_describe', 'hay_otra_forma', 'cual', 'nota'];

  /** One line per sign and person (one line alone while nobody has answered a sign). */
  function toCSV(rows) {
    const lines = [CSV_COLUMNS];
    for (const r of rows) {
      for (const a of r.answers.length ? r.answers : [null]) {
        lines.push([r.sign_id, r.gloss, stateText(r)].concat(a ? [
          a.reviewer, PARTIES[a.role], String(a.at).slice(0, 10), CHOICES[a.description], CHOICES[a.hand3d],
          Object.keys(a.videos).map((v) => v + ': ' + CHOICES[a.videos[v]]).join(', '), choicesOf(a).filter((x) => !x[2]).map((x) => x[0]).join(', '),
          a.better, CHOICES[a.other_way], a.other_way === 'yes' ? a.which : '', a.note] : Array(11).fill('')));
      }
    }
    return '\ufeff' + lines.map((l) => l.map(csvCell).join(';')).join('\r\n') + '\r\n';
  }

  const api = { codeFrom, blank, pieces, current, outdated, answer, progress, inOrder, Outbox, stateText, countStates, choicesOf, toCSV, CSV_COLUMNS, PENDING };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }
  root.HO = root.HO || {};
  root.HO.ContentReview = api;

  // ── Page ────────────────────────────────────────────────────────────────
  const L = root.HO.Learning;
  const $ = (id) => document.getElementById(id);
  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const dateText = (iso) => new Intl.DateTimeFormat('es-EC', { dateStyle: 'medium' }).format(new Date(iso));
  const V = {
    lang: new URLSearchParams(root.location.search).get('lang') || 'lsec',
    code: codeFrom(root.location.hash),    // a reviewer's link; null: the teacher
    me: null, data: null, signs: [], sign: null, group: 'all', onlyMissing: false,
    saved: {},                             // sign → last answers confirmed by the server
    outbox: null, savedAt: null, player: null, media: new Map(),
    reviewers: [], report: null, erasing: null,
  };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function button(text, cls, onClick) {
    const b = el('button', 'vl-btn ' + (cls || ''), text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  function say(text) { $('vl-c-live').textContent = text; }

  /** A request with this page's credential. A reviewer is never asked for the teacher's token. */
  function call(path, opts) {
    if (!V.code) return L.request(path, Object.assign({ admin: true }, opts));
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 20000);
    return L.request(path, Object.assign({ headers: { 'X-Review-Token': V.code }, signal: stop.signal }, opts)).finally(() => clearTimeout(timer));
  }
  const base = () => '/api/signs/' + encodeURIComponent(V.lang) + '/content';

  // ── The two parts, for the teacher ──────────────────────────────────────
  let recognition = null;          // {open, leave} of validacion.js
  let recognitionOpen = false;
  api.recognition = (handlers) => { recognition = handlers; if (!V.code) showPart(); };

  function showPart(byHand) {
    const on = root.location.hash === '#reconocimiento';
    $('vl-parts').hidden = false;
    $('vl-content').hidden = on;
    $('vl-recognition').hidden = !on;
    for (const a of $('vl-parts').querySelectorAll('a')) {
      if ((a.getAttribute('href') === '#reconocimiento') === on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    if (on && !recognitionOpen) { recognitionOpen = true; recognition.open(); }
    if (!on) {
      if (recognitionOpen) recognition.leave();
      if (V.player) V.player.end();
      openHome();
    }
    if (byHand) { const h = $(on ? 'vl-setup-title' : 'vl-c-title'); h.tabIndex = -1; h.focus(); }
  }

  root.addEventListener('hashchange', () => {
    const code = codeFrom(root.location.hash);
    if (code && code !== V.code) root.location.reload();      // another link: nothing of the previous person stays on the page
    else if (!V.code) showPart(true);
  });

  // ── Teacher: links and report ───────────────────────────────────────────
  async function openHome() {
    $('vl-c-home').hidden = false;
    $('vl-c-review').hidden = true;
    document.body.classList.remove('vl-wide');
    try {
      V.reviewers = await call(base() + '/reviewers');       // first alone: it may ask for the token
      $('vl-auth').hidden = true;
      await loadReport();
    } catch (err) {
      $('vl-auth').hidden = false;
      $('vl-auth').textContent = err.status === 401
        ? 'Esta página es para docentes: recarga y escribe el token de administrador (ADMIN_TOKEN). Si te invitaron a revisar señas, abre el enlace completo que recibiste.'
        : 'No se pudo cargar la revisión de contenido: ' + err.message + '. Recarga la página.';
      return;
    }
    renderReviewers();
    renderReport();
  }

  async function loadReport() {
    const [data, report] = await Promise.all([call(base()), call(base() + '/report')]);
    V.data = data;
    V.signs = inOrder(data.signs);
    V.report = report.content;
    V.exported = report;
    $('vl-lang').textContent = data.language.short_name;
  }

  const LINKS = { active: 'Enlace vigente hasta el ', expired: 'El enlace venció el ', revoked: 'Enlace anulado', none: 'Sin enlace en esta instalación' };

  function renderReviewers() {
    const list = $('vl-c-people');
    list.replaceChildren(...V.reviewers.map((r) => {
      const li = el('li', 'vl-person');
      const who = el('div');
      who.append(el('strong', null, r.name), el('span', null, PARTIES[r.role]));
      const link = LINKS[r.link] + (r.link === 'active' || r.link === 'expired' ? dateText(r.expires_at) : '');
      who.append(el('span', r.link === 'active' ? 'vl-muted' : 'vl-warn', link + ' · respondió ' + r.answered + ' de ' + V.signs.length + ' señas'));
      const act = el('div', 'vl-actions');
      const named = (b) => { b.setAttribute('aria-label', b.textContent + ' de ' + r.name); return b; };
      act.append(named(button('Nuevo enlace', 'vl-btn-small', () => renew(r))));
      if (r.link === 'active') act.append(named(button('Anular enlace', 'vl-btn-small', () => revoke(r))));
      act.append(named(button('Borrar', 'vl-btn-small vl-btn-danger', () => askErase(r))));
      li.append(who, act);
      return li;
    }));
    $('vl-c-nobody').hidden = V.reviewers.length > 0;
  }

  function showLink(reviewer, again) {
    $('vl-c-link-box').hidden = false;
    $('vl-c-link-title').textContent = 'Enlace de ' + reviewer.name;
    $('vl-c-link-help').textContent = (again ? 'El enlace anterior ya no sirve. ' : '')
      + 'Cópialo ahora y envíaselo solo a esa persona: no se vuelve a mostrar. Sirve hasta el ' + dateText(reviewer.expires_at) + '.';
    const input = $('vl-c-link');
    input.value = root.location.origin + '/validacion#revisor=' + reviewer.code;
    $('vl-c-copied').textContent = '';
    input.focus();
    input.select();
  }

  async function teacherDoes(work) {
    $('vl-c-problem').hidden = true;
    try {
      await work();
      V.reviewers = await call(base() + '/reviewers');
      await loadReport();
    } catch (err) {
      $('vl-c-problem').hidden = false;
      $('vl-c-problem').textContent = err.message;
    }
    renderReviewers();
    renderReport();
  }

  const days = () => Number($('vl-c-days').value);
  const create = () => teacherDoes(async () => {
    const name = $('vl-c-name').value.trim();
    const role = document.querySelector('[name=vl-c-role]:checked');
    if (!name || !role) throw new Error(name ? 'Elige qué parte es.' : 'Escribe el nombre de la persona.');
    showLink(await call(base() + '/reviewers', { body: { name: name, role: role.value, days: days() } }));
    $('vl-c-name').value = '';
    role.checked = false;
  });
  const renew = (r) => teacherDoes(async () => showLink(await call(base() + '/reviewers/' + r.id + '/link', { body: { days: days() } }), true));
  const revoke = (r) => teacherDoes(async () => {
    await call(base() + '/reviewers/' + r.id + '/revoke', { method: 'POST' });
    $('vl-c-link-box').hidden = true;
    say('Enlace de ' + r.name + ' anulado. Sus respuestas se conservan.');
  }).then(() => {
    const again = $('vl-c-people').querySelector('[aria-label="Nuevo enlace de ' + root.CSS.escape(r.name) + '"]');       // the button pressed is gone
    if (again) again.focus();
  });
  function askErase(r) {
    V.erasing = r;
    $('vl-c-erase-text').textContent = 'Se borran el nombre, el rol y las respuestas de ' + r.name + ' (' + r.answered + ' señas). No se puede deshacer.';
    $('vl-c-erase').showModal();
  }
  const erase = () => teacherDoes(async () => {
    $('vl-c-erase').close();
    await call(base() + '/reviewers/' + V.erasing.id, { method: 'DELETE' });
    $('vl-c-link-box').hidden = true;
    say('Se borró a ' + V.erasing.name + ' con sus respuestas.');
    $('vl-c-name').focus();
  });

  async function copyLink() {
    const input = $('vl-c-link');
    let ok = false;
    try { await root.navigator.clipboard.writeText(input.value); ok = true; } catch (_) {     // http on a network: no clipboard API
      input.select();
      try { ok = document.execCommand('copy'); } catch (__) { /* by hand */ }
    }
    $('vl-c-copied').textContent = ok ? 'Copiado.' : 'No se pudo copiar: selecciónalo y cópialo a mano.';
  }

  function reportRows() {
    const byId = Object.fromEntries(V.report.map((r) => [r.sign_id, r]));
    return V.signs.map((s) => byId[s.id]);
  }

  /** What one person answered: to put in the report and next to the sign. */
  function answerBlock(a, sign, full) {
    const box = el('div', 'vl-answer');
    box.append(el('strong', null, a.reviewer), el('span', 'vl-muted vl-small', ' · ' + dateText(a.at)));
    const list = el('ul');
    for (const [label, choice, counts] of choicesOf(a, sign)) {
      list.append(el('li', counts ? '' : 'vl-muted', label + ': ' + choice.toLowerCase() + (counts ? '' : ' (ya no cuenta: eso cambió)')));
    }
    if (full || a.other_way === 'yes') list.append(el('li', null, 'Otra forma: ' + (CHOICES[a.other_way] || 'sin responder').toLowerCase() + (a.other_way === 'yes' && a.which ? '. ' + a.which : '')));
    if (a.better) list.append(el('li', null, 'La describe así: ' + a.better));
    if (a.note) list.append(el('li', null, 'Nota: ' + a.note));
    box.append(list);
    return box;
  }

  function renderReport() {
    if (!V.report) return;
    const rows = reportRows();
    const n = countStates(rows);
    const tile = (value, label, cls) => { const t = el('div', 'vl-tile ' + (cls || '')); t.append(el('strong', null, value), el('span', null, label)); return t; };
    $('vl-c-tiles').replaceChildren(
      tile(n.approved + ' / ' + rows.length, 'aprobadas por las dos partes', n.approved ? 'vl-tile-ok' : ''), tile(n.disagree, 'en desacuerdo', n.disagree ? 'vl-tile-fail' : ''),
      tile(n.correct, 'por corregir', n.correct ? 'vl-tile-warn' : ''), tile(n.missing, 'esperan a una parte o a las dos'), tile(n.undocumented, 'sin descripción en el catálogo'));
    const problems = V.data.problems;
    $('vl-c-media').hidden = !problems.length;
    $('vl-c-media').textContent = 'Videos que no se muestran. ' + problems.join(' · ');
    const only = $('vl-c-filter').value;
    const shown = rows.filter((r) => !only || r.state === only);
    $('vl-c-rows').replaceChildren(...shown.map((r) => {
      const tr = el('tr'), sign = V.signs.find((s) => s.id === r.sign_id);
      const name = el('th');
      name.scope = 'row';
      name.append(button(r.gloss, 'vl-btn-small', () => openSign(sign, true)));
      name.firstChild.setAttribute('aria-label', 'Ver la seña ' + r.gloss + ' y sus respuestas');
      tr.append(name, el('td', 'vl-state vl-state-' + r.state, stateText(r)));
      for (const role of Object.keys(PARTIES)) {
        const td = el('td');
        const given = r.answers.filter((a) => a.role === role);
        td.append(...(given.length ? given.map((a) => answerBlock(a, sign)) : [el('span', 'vl-muted', 'Sin responder')]));
        tr.append(td);
      }
      return tr;
    }));
    $('vl-c-empty').hidden = shown.length > 0;
  }

  async function download(kind) {
    try { await loadReport(); } catch (err) { $('vl-c-problem').hidden = false; $('vl-c-problem').textContent = 'No se pudo descargar: ' + err.message; return; }
    renderReport();
    const text = kind === 'csv' ? toCSV(reportRows()) : JSON.stringify(V.exported, null, 2);
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([text], { type: kind === 'csv' ? 'text/csv;charset=utf-8' : 'application/json' }));
    a.download = 'contenido-senas-' + V.lang + '-' + new Date().toISOString().slice(0, 10) + '.' + kind;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ── One sign: the reviewer answers it, the teacher sees the answers ─────
  const draftOf = (id) => V.outbox.items[id] || V.saved[id] || blank();
  function mark(sign) {
    if (V.code) {
      const it = V.outbox.items[sign.id];
      if (it && it.problem) return { cls: 'vl-sign-problem', text: 'no se guardó' };
      return { done: { cls: 'vl-sign-done', text: 'respondida' }, partial: { cls: 'vl-sign-part', text: 'a medias' }, none: { cls: '', text: 'sin responder' } }[progress(sign, draftOf(sign.id))];
    }
    const r = V.report.find((x) => x.sign_id === sign.id);
    return { cls: r.state === 'approved' ? 'vl-sign-done' : r.answers.length ? 'vl-sign-part' : '', text: stateText(r).toLowerCase() };
  }
  const isDone = (sign) => mark(sign).cls === 'vl-sign-done';
  // The open sign does not vanish from the list as it is answered.
  const visible = () => V.signs.filter((s) => (V.group === 'all' || groupOf(s) === V.group) && (!V.onlyMissing || s === V.sign || !isDone(s)));

  function renderList() {
    const shown = visible(), list = $('vl-c-list');
    // Drawn again only when other signs are shown: leaving a note saves it, and the click that left it must still find its button.
    const ids = shown.map((s) => s.id).join();
    if (list.dataset.ids !== ids) {
      list.dataset.ids = ids;
      list.innerHTML = Object.keys(GROUPS).map((g) => {
        const signs = shown.filter((s) => groupOf(s) === g);
        return signs.length ? '<h2>' + GROUPS[g] + '</h2><ul>' + signs.map((s) => '<li><button type="button" data-sign="' + esc(s.id) + '">'
          + esc(s.gloss) + '<span class="vl-sr"></span></button></li>').join('') + '</ul>' : '';
      }).join('');
    }
    for (const b of list.querySelectorAll('[data-sign]')) {
      const s = V.signs.find((x) => x.id === b.dataset.sign), m = mark(s);
      b.className = m.cls;
      b.lastChild.textContent = ', ' + m.text;
      if (s === V.sign) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    }
    const done = V.signs.filter(isDone).length;
    $('vl-c-count').textContent = done + ' de ' + V.signs.length + (V.code ? ' respondidas' : ' aprobadas');
    $('vl-c-bar').style.width = 100 * done / V.signs.length + '%';
    const i = shown.indexOf(V.sign);
    for (const b of document.querySelectorAll('#vl-c-sign [data-go]')) b.disabled = !shown[i + Number(b.dataset.go)];
  }

  const radios = (name, options, value, small) => options.map(([v, t]) => '<label><input type="radio" name="' + name + '" value="' + v + '"'
    + (v === value ? ' checked' : '') + '><span>' + t + '</span></label>').join('') + (small || '');
  const FOUR = Object.entries(CHOICES);

  /** «la letra A», «el número 5», «HOLA». */
  function named(sign) {
    const kind = { dactilologia: 'la letra ', numeros: 'el número ' }[sign.category] || '';
    return kind + (kind ? sign.gloss : '«' + sign.gloss + '»');
  }

  function question(sign, key, title) {
    const draft = draftOf(sign.id);
    const before = outdated(sign, draft, key);
    return '<fieldset class="vl-choice" data-key="' + esc(key) + '"><legend>' + title + '</legend>' + radios('q-' + esc(key), FOUR, current(sign, draft, key))
      + (before ? '<p class="vl-changed">Esto cambió. Antes respondiste «' + CHOICES[before] + '». Míralo de nuevo.</p>' : '') + '</fieldset>';
  }

  function renderVideoQuestion(sign, video) {
    const box = $('vl-c-video-q');
    if (!box) return;
    const n = sign.videos.length;
    const left = sign.videos.filter((v) => !current(sign, draftOf(sign.id), 'video:' + v.id));
    const next = left.find((v) => v !== video && sign.videos.indexOf(v) > sign.videos.indexOf(video)) || left.find((v) => v !== video);
    box.innerHTML = question(sign, 'video:' + video.id, '¿El video ' + (n > 1 ? sign.videos.indexOf(video) + 1 + ' ' : '') + 'muestra ' + esc(named(sign)) + ' en ' + esc(V.data.language.short_name) + '?')
      + (n > 1 ? '<p class="vl-small vl-video-left"><span>' + (left.length ? 'Respondiste ' + (n - left.length) + ' de ' + n + ' videos.' : 'Respondiste los ' + n + ' videos.') + '</span>'
        + (next ? ' <button type="button" class="vl-btn vl-btn-small" data-video="' + sign.videos.indexOf(next) + '">Ver el video ' + (sign.videos.indexOf(next) + 1) + '</button>' : '') + '</p>' : '');
    for (const input of document.querySelectorAll('[name=vl-c-which]')) {
      const v = sign.videos[Number(input.value)];
      input.parentElement.classList.toggle('vl-answered', !!V.code && !left.includes(v));
    }
  }

  function form(sign) {
    const a = draftOf(sign.id).answers;
    const text = (key, title, rows) => '<label class="vl-field" id="vl-c-f-' + key + '"><span>' + title + '</span><textarea class="vl-input" name="' + key + '" rows="' + rows + '" maxlength="2000">' + esc(a[key]) + '</textarea></label>';
    const nothing = !Object.keys(pieces(sign)).length;
    return '<form id="vl-c-form" class="vl-card" autocomplete="off"><div id="vl-c-conflict"></div>'
      + (sign.seen ? question(sign, 'description', '¿Nuestra descripción es correcta?') : '')
      + (sign.hand3d ? question(sign, 'hand3d', '¿La mano 3D la hace bien?') : '')
      + (sign.videos.length ? '<div id="vl-c-video-q"></div>' : '')
      + text('better', sign.seen ? '¿Cómo la describirías mejor? (opcional)' : nothing ? '¿Cómo se hace?' : '¿Cómo se hace? (opcional)', nothing ? 4 : 1)
      + '<fieldset class="vl-choice" data-key="other_way"><legend>¿Hay otra forma de hacerla?</legend>' + radios('q-other_way', [['yes', 'Sí'], ['no', 'No'], ['unsure', 'No sé']], a.other_way) + '</fieldset>'
      + text('which', '¿Cuál? ¿Dónde se usa?', 1) + text('note', 'Nota (opcional)', 1)
      + '<div class="vl-form-end"><div class="vl-actions"><button type="button" class="vl-btn" data-go="-1">Anterior</button>'
      + '<button type="button" class="vl-btn vl-btn-primary" data-go="1">Siguiente seña</button></div><p id="vl-c-save" class="vl-small"></p></div></form>';
  }

  function teacherSide(sign) {
    const r = V.report.find((x) => x.sign_id === sign.id);
    const box = el('div', 'vl-card');
    box.append(el('h3', 'vl-state vl-state-' + r.state, stateText(r)));
    for (const role of Object.keys(PARTIES)) {
      const given = r.answers.filter((a) => a.role === role);
      box.append(el('h4', null, PARTIES[role]), ...(given.length ? given.map((a) => answerBlock(a, sign, true)) : [el('p', 'vl-muted', 'Sin responder.')]));
    }
    box.append(button('Volver al informe', 'vl-btn-primary', openHome));
    return box;
  }

  function credit(sign) {
    return [...new Set(sign.videos.map((v) => v.source))].map((k) => {
      const s = V.data.sources[k];
      const link = (url, text) => (url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(text) + '</a>' : esc(text));
      return '<p class="vl-small vl-credit">Video: ' + esc(s.authors) + (s.title ? '. ' + link(s.url, s.title) : '') + '. Licencia ' + link(s.license_url, s.license) + '.' + (s.changes ? ' ' + esc(s.changes) : '') + '</p>';
    }).join('');
  }

  function openSign(sign, focus) {
    if (V.player) V.player.end();
    V.player = null;
    V.sign = sign;
    document.body.classList.add('vl-wide');
    $('vl-c-home').hidden = true;
    $('vl-c-review').hidden = false;
    const n = sign.videos.length, m = sign.hand3d, photo = sign.videos.some((v) => v.photo), g = esc(sign.gloss);
    const player = n ? '<div id="vl-c-player"><div class="vl-video"><video muted playsinline loop aria-label="Video de una persona que hace la seña «' + g + '»"></video><p class="vl-video-msg" hidden></p></div>'
      + (n > 1 ? '<fieldset class="vl-choice vl-control"><legend class="vl-sr">Video</legend>' + radios('vl-c-which', sign.videos.map((v, i) => [String(i), (i ? '' : 'Video ') + (i + 1)]), '0') + '</fieldset>' : '')
      + '<div class="vl-control"><button type="button" class="vl-btn" data-do="play">Pausar</button><button type="button" class="vl-btn" data-do="-1" aria-label="Cuadro anterior" title="Cuadro anterior">◀︎|</button>'
      + '<input type="range" min="0" value="0" aria-label="Cuadro del video"><button type="button" class="vl-btn" data-do="1" aria-label="Cuadro siguiente" title="Cuadro siguiente">|▶︎</button></div>'
      + '<fieldset class="vl-choice vl-control"><legend class="vl-sr">Velocidad</legend>' + radios('vl-c-speed', [['1', 'Normal'], ['0.5', 'Lento'], ['0.25', 'Muy lento']], '1', '<span class="vl-frame"></span>') + '</fieldset>'
      + credit(sign) + '</div>' : '<p class="vl-none">No tenemos video de esta seña.</p>';
    const hands = '<div class="vl-hands' + (m ? '' : ' vl-hands-photo') + '">' + (m
      ? '<figure><img src="' + esc(m.front) + '" alt="Mano 3D que hace «' + g + '», de frente" width="480" height="480"><figcaption>Mano 3D, de frente</figcaption></figure>'
        + '<figure><img src="' + esc(m.side) + '" alt="Mano 3D que hace «' + g + '», de lado" width="480" height="480"><figcaption>Mano 3D, de lado</figcaption></figure>' : '')
      + (photo ? '<figure class="vl-close"><img id="vl-c-photo" alt="" width="480" height="480"><figcaption>Video de cerca, en un momento</figcaption></figure>' : '')
      + (m ? '' : '<p class="vl-none vl-close">Todavía no hay mano 3D para esta seña.</p>') + '</div>';
    const seen = n || m ? player + hands : '<p class="vl-none">No tenemos video ni mano 3D de esta seña. Cuéntanos cómo se hace.</p>';
    const o = sign.observed;
    $('vl-c-sign').innerHTML = '<div class="vl-sign-head"><h2 id="vl-c-gloss" tabindex="-1">' + g + '</h2><div><p class="vl-muted vl-small">Seña ' + (V.signs.indexOf(sign) + 1) + ' de ' + V.signs.length + ' · ' + GROUPS[groupOf(sign)] + '</p>'
      + '<p>' + (sign.seen ? '<strong>Nuestra descripción:</strong> ' + esc(sign.description) + (sign.hint ? '<br><strong>Pista para quien aprende:</strong> ' + esc(sign.hint) : '') : 'Todavía no tenemos descripción de esta seña.') + '</p></div>'
      + '<div class="vl-actions vl-head-go"><button type="button" class="vl-btn" data-go="-1">Anterior</button><button type="button" class="vl-btn" data-go="1">Siguiente</button></div></div>'
      + '<div class="vl-sign-body"><div><div class="vl-look' + (n || m ? '' : ' vl-look-one') + '">' + seen + '</div>'
      + (o && o.note ? '<details class="vl-observed"><summary>Lo que notamos en el video' + (V.code ? ' (ábrelo después de responder)' : '') + '</summary><p>' + esc(o.note) + '</p>' + (o.doubt ? '<p><strong>Nuestra duda:</strong> ' + esc(o.doubt) + '</p>' : '')
        + (V.data.observed_by ? '<p>' + esc(V.data.observed_by) + '</p>' : '') + '</details>' : '') + '</div><div id="vl-c-side">' + (V.code ? form(sign) : '') + '</div></div>';
    if (V.code) $('vl-c-f-which').hidden = draftOf(sign.id).answers.other_way !== 'yes';
    else $('vl-c-side').append(teacherSide(sign));
    if (n) V.player = startPlayer($('vl-c-player'), sign);
    renderList();
    renderSaving();
    if (focus) {
      $('vl-c-gloss').focus({ preventScroll: true });
      root.scrollTo(0, root.innerWidth < 761 ? $('vl-c-sign').getBoundingClientRect().top + root.scrollY - 8 : 0);
    }
  }

  function go(step) {
    const shown = visible();
    const next = shown[shown.indexOf(V.sign) + step];
    if (next) openSign(next, true);
  }

  // ── Player: loop, slower, frame by frame ────────────────────────────────
  /** Object URL of a file of the manifest: a <video> cannot send the credential of the link by itself. */
  function mediaUrl(name) {
    if (!V.media.has(name)) {
      const load = call(base() + '/media/' + encodeURIComponent(name), { raw: true }).then((res) => res.blob()).then((b) => URL.createObjectURL(b));
      load.catch(() => V.media.delete(name));        // the next try asks again
      V.media.set(name, load);
    }
    return V.media.get(name);
  }

  function startPlayer(box, sign) {
    const video = box.querySelector('video'), range = box.querySelector('[type=range]'), count = box.querySelector('.vl-frame'),
      play = box.querySelector('[data-do=play]'), msg = box.querySelector('.vl-video-msg');
    const still = root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let item = null, frames = 1, alive = true;
    const frame = () => Math.min(frames - 1, Math.floor(video.currentTime * item.fps + 0.01));
    const paint = () => {
      const text = 'Cuadro ' + (frame() + 1) + ' de ' + frames;
      range.value = frame();
      range.setAttribute('aria-valuetext', text);
      count.textContent = text;
    };
    const jump = (f) => { video.pause(); video.currentTime = ((f + frames) % frames + 0.5) / item.fps; };
    const toggle = () => { if (video.paused) video.play().catch(() => {}); else video.pause(); };
    const message = (text, retry) => {
      msg.hidden = !text;
      msg.replaceChildren(text || '', ...(retry ? [button('Volver a intentar', 'vl-btn-small', retry)] : []));
    };
    async function use(v) {
      item = v;
      renderVideoQuestion(sign, v);
      video.pause();
      message('Cargando el video…');
      try {
        const [src, pic] = await Promise.all([mediaUrl(v.file), v.photo ? mediaUrl(v.photo) : null]);
        if (!alive || item !== v) return;
        const photo = $('vl-c-photo');
        if (photo && pic) { photo.src = pic; photo.alt = 'La mano de cerca, en el video de «' + sign.gloss + '»'; }
        if (photo) photo.parentElement.hidden = !pic;
        video.src = src;
        video.playbackRate = video.defaultPlaybackRate = Number(box.querySelector('[name=vl-c-speed]:checked').value);
      } catch (err) {
        if (alive && item === v) message('No se pudo cargar el video. ', () => use(v));
      }
    }
    video.addEventListener('loadeddata', () => {
      frames = item.frames || Math.max(1, Math.round(video.duration * item.fps));
      range.max = frames - 1;
      message('');
      if (still) jump(item.still == null ? Math.floor(frames / 2) : item.still); else video.play().catch(() => {});
      paint();
    });
    video.addEventListener('error', () => { if (alive) message('Este navegador no puede mostrar el video.'); });
    const tick = () => { if (!alive) return; if (!video.paused) paint(); requestAnimationFrame(tick); };
    video.addEventListener('seeked', paint);
    video.addEventListener('play', () => { play.textContent = 'Pausar'; });
    video.addEventListener('pause', () => { play.textContent = 'Reproducir'; });
    play.textContent = 'Reproducir';
    box.addEventListener('click', (ev) => { const b = ev.target.closest('[data-do]'); if (b) { if (b.dataset.do === 'play') toggle(); else jump(frame() + Number(b.dataset.do)); } });
    range.addEventListener('input', () => jump(Number(range.value)));
    range.addEventListener('keydown', (ev) => { if (ev.key === ' ') { ev.preventDefault(); toggle(); } });
    box.addEventListener('change', (ev) => {
      if (ev.target.name === 'vl-c-speed') video.playbackRate = video.defaultPlaybackRate = Number(ev.target.value);
      if (ev.target.name === 'vl-c-which') use(sign.videos[Number(ev.target.value)]);
    });
    use(sign.videos[0]);
    tick();
    return { end() { alive = false; video.pause(); video.removeAttribute('src'); video.load(); }, item: () => item };
  }

  // ── Reviewer ────────────────────────────────────────────────────────────
  let typing = null;
  function onAnswer(ev) {
    const t = ev.target, sign = V.sign, box = t.closest('[data-key]');
    const key = box ? box.dataset.key : t.name;
    V.outbox.put(sign.id, answer(sign, draftOf(sign.id), key, t.value), (V.saved[sign.id] || {}).id);
    if (key === 'other_way') $('vl-c-f-which').hidden = t.value !== 'yes';
    const changed = box && box.querySelector('.vl-changed');
    if (changed) changed.remove();
    if (isVideo(key)) {
      renderVideoQuestion(sign, V.player.item());
      $('vl-c-video-q').querySelector('input:checked').focus();        // it was drawn again
    }
    renderList();
    clearTimeout(typing);
    typing = setTimeout(() => V.outbox.flush(), box ? 0 : 900);
  }

  /** «Guardado» only after the server said so. */
  function savingText() {
    const o = V.outbox, waiting = o.waiting().length;
    const some = waiting === 1 ? '1 seña con respuestas sin enviar' : waiting + ' señas con respuestas sin enviar';
    if (o.unsafe && waiting) return 'Este navegador no puede guardar una copia: no cierres la página hasta que diga «Guardado».';
    if (o.closed && waiting) return 'Sin guardar en el servidor: ' + some + '.';
    if (o.offline && waiting) return 'Sin conexión. Hay ' + some + ': están solo en este navegador y se envían solas al volver.';
    const stuck = o.problems().map((id) => (V.signs.find((s) => s.id === id) || { gloss: id }).gloss);
    if (stuck.length && stuck.length === waiting) return 'No se guardó: ' + stuck.join(', ') + '. Abre esa seña para resolverlo.';
    if (waiting) return 'Guardando…';
    return V.savedAt ? 'Guardado a las ' + new Intl.DateTimeFormat('es-EC', { timeStyle: 'short' }).format(V.savedAt) : 'Cada respuesta se guarda sola.';
  }

  let lastProblem = '';
  function renderSaving() {
    if (!V.code || !V.outbox) return;
    const o = V.outbox, line = $('vl-c-save');
    const bad = !!o.waiting().length && (o.offline || !!o.closed || o.unsafe || !!o.problems().length);
    if (line) { line.textContent = savingText(); line.className = 'vl-small ' + (bad ? 'vl-warn' : 'vl-muted'); }
    const banner = $('vl-c-banner');
    banner.hidden = !o.closed;
    if (o.closed) banner.textContent = o.closed + '. ' + (o.waiting().length ? 'Lo que falta enviar está en este navegador: ábrelo aquí con tu enlace nuevo y se enviará solo.' : 'Lo que ya respondiste está guardado.');
    const problem = o.closed ? '' : bad ? savingText() : '';        // the banner is an alert by itself
    if (problem !== lastProblem) { say(problem || (lastProblem && !o.waiting().length ? 'Todo guardado.' : '')); lastProblem = problem; }
    const it = V.sign && o.items[V.sign.id], conflict = $('vl-c-conflict');
    if (!conflict) return;
    const kind = it && it.problem ? it.problem : '';
    if (conflict.dataset.kind === kind) return;
    conflict.dataset.kind = kind;
    conflict.replaceChildren();
    if (kind === 'conflict') {
      const p = el('div', 'vl-banner');
      const acts = el('div', 'vl-actions');
      acts.append(button('Dejar las de aquí', 'vl-btn-small', () => settle(true)), button('Usar las otras', 'vl-btn-small', () => settle(false)));
      p.append(el('p', null, 'También respondiste esta seña en otro equipo o en otra pestaña, y no son las mismas respuestas. ¿Cuáles valen?'), acts);
      conflict.append(p);
    } else if (kind) conflict.append(el('p', 'vl-banner vl-banner-fail', 'No se guardó: ' + kind + '. Cambia la respuesta o recarga la página.'));
  }

  async function settle(mine) {
    const sign = V.sign;
    try { remember((await call('/api/content-review')).answers); } catch (err) { say('No se pudo: ' + err.message); return; }
    const other = V.saved[sign.id];
    V.outbox.settle(sign.id, mine && other ? other.id : null);
    if (mine) V.outbox.flush();
    openSign(sign, true);
  }

  function remember(rows) { V.saved = Object.fromEntries(rows.map((r) => [r.sign_id, r])); }

  function newId() {
    return Array.from(root.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  function stopReviewer(text, retry) {
    const box = $('vl-c-banner');
    box.hidden = false;
    box.replaceChildren(text + ' ', ...(retry ? [button('Volver a intentar', 'vl-btn-small', () => root.location.reload())] : []));
  }

  async function openReviewer() {
    document.title = 'Revisión de señas | HandsOnEdu';
    $('vl-title').textContent = 'Revisión de señas';
    for (const a of document.querySelectorAll('.vl-nav-link')) a.hidden = true;
    $('vl-content').hidden = false;
    let mine;
    try {
      mine = await call('/api/content-review');
      V.lang = mine.language;
      V.data = await call(base());
    } catch (err) {
      const id = V.code.split('.')[0];
      let waiting = 0;
      try { waiting = Object.keys(root.localStorage).filter((k) => k.startsWith(PENDING + id + '.')).length; } catch (_) { /* blocked */ }
      if (err.status === 401 || err.status === 403) {
        stopReviewer(err.message + '.' + (waiting ? ' En este navegador quedan respuestas sin enviar: abre aquí tu enlace nuevo y se enviarán solas.' : ''));
      } else stopReviewer('No se pudo cargar la revisión. Revisa tu conexión.', true);
      return;
    }
    V.me = mine.reviewer;
    V.signs = inOrder(V.data.signs);
    remember(mine.answers);
    let storage = null;
    try { storage = root.localStorage; } catch (_) { /* blocked: Outbox warns */ }
    V.outbox = new Outbox({
      storage: storage, prefix: PENDING + V.me.id + '.', newId: newId, onChange: () => { renderSaving(); if (V.sign) renderList(); },
      send: (signId, body, closing) => call(base() + '/answers/' + encodeURIComponent(signId), { method: 'PUT', body: body, keepalive: !!closing }),
      onSaved: (signId, row) => { V.saved[signId] = row; V.savedAt = new Date(); },
      later: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
    });
    $('vl-lang').textContent = V.data.language.short_name;
    $('vl-c-progress').hidden = false;
    $('vl-c-who').hidden = false;
    $('vl-c-me').textContent = V.me.name;
    $('vl-c-me-role').textContent = PARTIES[V.me.role] + '. Tu enlace sirve hasta el ' + dateText(V.me.expires_at) + '.';
    openSign(V.signs.find((s) => progress(s, draftOf(s.id)) !== 'done') || V.signs[0]);
    V.outbox.flush();
    root.addEventListener('online', () => V.outbox.flush());
    root.addEventListener('pagehide', () => V.outbox.leave());
    root.addEventListener('beforeunload', (ev) => { if (V.outbox.unsafe && V.outbox.waiting().length) ev.preventDefault(); });
  }

  // ── Boot ────────────────────────────────────────────────────────────────
  function init() {
    const sign = $('vl-c-sign');
    sign.addEventListener('click', (ev) => {
      const move = ev.target.closest('[data-go]'), video = ev.target.closest('[data-video]');
      if (move) go(Number(move.dataset.go));
      if (video) {
        const input = document.querySelector('[name=vl-c-which][value="' + video.dataset.video + '"]');
        input.checked = true;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.focus();
      }
    });
    sign.addEventListener('input', (ev) => { if (ev.target.closest('#vl-c-form')) onAnswer(ev); });
    sign.addEventListener('change', (ev) => { if (ev.target.tagName === 'TEXTAREA') { clearTimeout(typing); V.outbox.flush(); } });
    sign.addEventListener('submit', (ev) => ev.preventDefault());
    $('vl-c-list').addEventListener('click', (ev) => { const b = ev.target.closest('[data-sign]'); if (b) openSign(V.signs.find((s) => s.id === b.dataset.sign), true); });
    $('vl-c-group').innerHTML = '<option value="all">Todas</option>' + Object.entries(GROUPS).map(([k, t]) => '<option value="' + k + '">' + t + '</option>').join('');
    const filter = () => {
      V.group = $('vl-c-group').value;
      V.onlyMissing = $('vl-c-missing').checked;
      const fits = V.signs.filter((s) => (V.group === 'all' || groupOf(s) === V.group) && (!V.onlyMissing || !isDone(s)));
      if (fits.length && !fits.includes(V.sign)) openSign(fits[0]); else renderList();
    };
    $('vl-c-group').addEventListener('change', filter);
    $('vl-c-missing').addEventListener('change', filter);
    $('vl-c-skip').addEventListener('click', () => $('vl-c-gloss').focus());
    document.addEventListener('keydown', (ev) => { if (ev.ctrlKey && ev.key === 'Enter' && !$('vl-c-review').hidden) { ev.preventDefault(); go(ev.shiftKey ? -1 : 1); } });
    if (V.code) { openReviewer(); return; }
    $('vl-c-new').addEventListener('submit', (ev) => { ev.preventDefault(); create(); });
    $('vl-c-copy').addEventListener('click', copyLink);
    $('vl-c-erase-yes').addEventListener('click', erase);
    $('vl-c-erase-no').addEventListener('click', () => $('vl-c-erase').close());
    $('vl-c-filter').innerHTML = '<option value="">Todas las señas</option>' + Object.entries(STATES).map(([k, t]) => '<option value="' + k + '">' + t + '</option>').join('');
    $('vl-c-filter').addEventListener('change', renderReport);
    $('vl-c-csv').addEventListener('click', () => download('csv'));
    $('vl-c-json').addEventListener('click', () => download('json'));
  }

  init();
})(typeof window !== 'undefined' ? window : globalThis);
