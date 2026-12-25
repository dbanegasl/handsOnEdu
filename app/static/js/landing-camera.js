/**
 * HandsOnEdu — «Usar mi cámara» on the landing page (REQ-025)
 *
 * Loaded only when somebody asks for it. The hand of the wall copies the
 * person's; keeping it open for a second leaves a print with its own shape.
 *
 * Privacy: the video is read in this page and discarded frame by frame. Unlike
 * the activities, there is no server fallback here: if the browser engine is
 * not available the page says so and offers a print without the camera.
 */
(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const HO = global.HO;
  const H = HO.LandingHand;
  const HOLD_MS = 1000;
  const AWAY_MS = 4000; // with the tab hidden this long, the camera is turned off
  // Files the engine needs, with their size once unpacked (progress is counted on it).
  const FILES = [['vision_bundle.mjs', 136993], ['wasm/vision_wasm_internal.js', 322044], ['wasm/vision_wasm_internal.wasm', 11153617]];
  const MODEL_BYTES = 7819105;

  const AGAIN = 'Intentar otra vez';

  /** Something the person can solve: its message is shown and the camera can be tried again. */
  class Failure extends Error { constructor(message) { super(message); this.friendly = true; } }
  const between = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  /** Bring the files into the browser's cache with a visible progress; the engine then opens them from there. */
  async function download(signal, onProgress) {
    const list = FILES.map(([f, n]) => [HO.VENDOR_BASE + f, n]).concat([[HO.MODEL_LOCAL, MODEL_BYTES]]);
    const total = list.reduce((a, f) => a + f[1], 0);
    let got = 0;
    await Promise.all(list.map(async ([url]) => {
      const res = await fetch(url, { signal: signal });
      if (!res.ok) throw new Error(url + ' ' + res.status);
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        got += value.length;
        onProgress(Math.min(99, Math.round((got / total) * 100)));
      }
    }));
  }

  /**
   * options: story, area() → free part of the window, leave(x, y, size, print) → text to say,
   * out(why, again) when the camera goes off by itself (`again`: how to call turning it on once more)
   */
  function start(options) {
    const story = options.story, video = $('lp-cam-video'), view = $('lp-cam-view'), ctx = view.getContext('2d', { willReadFrequently: false });
    const msg = $('lp-cam-msg'), bar = $('lp-cam-bar');
    const frame = document.createElement('canvas'), fx = frame.getContext('2d');
    const abort = new AbortController();
    let stream = null, raf = 0, stopped = false, lastSeen = 0, open = null, armed = true, count = 0, target = null, lastTime = -1, pressUntil = 0;
    let hiddenAt = 0, awayTimer = 0, left = false;

    const say = (text) => { if (msg.textContent !== text) msg.textContent = text; };
    ctx.clearRect(0, 0, view.width, view.height);
    bar.hidden = false;
    bar.value = 0;
    bar.setAttribute('aria-label', 'Descarga');

    async function run() {
      say('Descargando el reconocimiento de manos…');
      try {
        await download(abort.signal, (p) => { if (stopped) return; bar.value = p; say('Descargando el reconocimiento de manos: ' + Math.floor(p / 10) * 10 + ' %'); });
      } catch (_) {
        throw new Failure('No se pudo descargar el reconocimiento de manos. Revisa tu conexión.');
      }
      if (stopped) return;
      say('Preparando la cámara. Acepta el permiso del navegador.');
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: false });
      } catch (err) {
        throw new Failure(err && err.name === 'NotFoundError' ? 'No se encontró una cámara en este equipo.'
          : err && err.name === 'NotAllowedError' ? 'El navegador no tiene permiso para usar la cámara. Puedes darlo con el icono que está junto a la dirección de la página.'
            : 'No se pudo abrir la cámara. Quizás otro programa la está usando.');
      }
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
      stream.getVideoTracks()[0].addEventListener('ended', () => out('La cámara se desconectó o el navegador le quitó el permiso.', AGAIN));
      away();
      video.srcObject = stream;
      await video.play();
      const engine = await HO.getLandmarker(true);
      if (stopped) return;
      bar.hidden = true;
      bar.setAttribute('aria-label', 'Tiempo con la mano quieta');
      say('Levanta una mano frente a la cámara.');
      const loop = () => {
        if (stopped) return;
        raf = requestAnimationFrame(loop);
        if (video.readyState < 2 || video.currentTime === lastTime) return;
        lastTime = video.currentTime;
        read(engine, performance.now());
      };
      loop();
    }

    function read(engine, now) {
      const w = frame.width = 384, h = frame.height = Math.round((384 * video.videoHeight) / video.videoWidth) || 288;
      fx.setTransform(-1, 0, 0, 1, w, 0); // as in a mirror
      fx.drawImage(video, 0, 0, w, h);
      const res = engine.detectForVideo(frame, now), lm = res.landmarks && res.landmarks[0];
      ctx.drawImage(frame, 0, 0, view.width, view.height);
      if (!lm) {
        open = null; armed = true;
        bar.hidden = true;
        if (now - lastSeen > 900) say('No veo tu mano. Acércala o busca más luz.');
        return;
      }
      lastSeen = now;
      ctx.fillStyle = '#FFFFFF'; ctx.strokeStyle = '#16182B'; ctx.lineWidth = 1.5;
      lm.forEach((p) => { ctx.beginPath(); ctx.arc(p.x * view.width, p.y * view.height, 3.2, 0, 7); ctx.fill(); ctx.stroke(); });

      // The mirror shows the person's right hand as the one that presses the wall: back to the reader.
      const side = ((res.handedness || res.handednesses || [])[0] || [])[0], isLeft = !!side && side.categoryName === 'Right';
      const src = (res.worldLandmarks && res.worldLandmarks[0]) || lm.map((p) => ({ x: p.x * w, y: p.y * h, z: p.z * w }));
      const pts = src.map((p) => [isLeft ? -p.x : p.x, -p.y, p.z]);
      const copy = H.fromLandmarks(story.scene.rig, pts), q = copy.rot;
      const rot = isLeft ? [q[0], -q[1], -q[2], q[3]] : q;
      const px = (i) => [lm[i].x * w, lm[i].y * h];
      const palm = Math.hypot(px(9)[0] - px(0)[0], px(9)[1] - px(0)[1]) / h;
      // The hand moves inside the part of the window that nothing covers.
      const area = options.area(), room = Math.min(area.width, area.height);
      const cx = (lm[0].x + lm[9].x) / 2, cy = (lm[0].y + lm[9].y) / 2;
      const size = between(palm * 2.1 * room, room * 0.34, room * 0.78);
      target = {
        x: area.left + between(area.width * (0.5 + (cx - 0.5) * 1.25), size * 0.5, area.width - size * 0.5),
        y: global.scrollY + area.top + between(area.height * (0.5 + (cy - 0.52) * 1.2), size * 0.64, area.height - size * 0.5),
        z: size * 0.3, size: size, rot: rot, pose: copy.pose, points: 1, mirror: isLeft, rate: 22,
      };

      // Open and still for a second → print.
      const up = HO.fingerStates(lm), wide = up.thumb && up.index && up.middle && up.ring && up.pinky;
      const still = open && Math.hypot(open.x - target.x, open.y - target.y) < size * 0.16;
      if (!wide) { open = null; armed = true; bar.hidden = true; say('Abre la mano y mantenla quieta un segundo.'); }
      else if (armed) {
        if (!still) open = { x: target.x, y: target.y, since: now };
        const held = now - open.since;
        bar.hidden = false;
        bar.value = Math.min(100, (held / HOLD_MS) * 100);
        say('Así, quieta…');
        if (held >= HOLD_MS) {
          armed = false; open = null;
          bar.hidden = true;
          const own = H.printFrom(lm.map((p) => [p.x * w, -p.y * h]));
          const tilt = Math.atan2(px(9)[0] - px(0)[0], px(0)[1] - px(9)[1]);
          const text = options.leave(target.x, target.y, size, { c: story.inkName, r: Math.round(-tilt * 1e3) / 1e3, p: own.points.flat().map((v) => Math.round(v * 1e3) / 1e3) });
          pressUntil = now + 380;
          say(text + (count++ ? '' : ' Ciérrala y ábrela para dejar otra.'));
        }
      }
      if (now < pressUntil) { target.z = size * 0.08; target.points = 0; }
      story.camera = target;
      story.wake();
    }

    run().catch((err) => {
      if (stopped || left) return;
      if (err && err.friendly) { out(err.message, AGAIN); return; }
      console.info('Cámara no disponible:', err && err.message);
      out('El reconocimiento de manos no funciona en este navegador. No enviamos tu video a ningún servidor, así que no hay otra forma de usar la cámara aquí.');
    });

    /** The camera goes off by itself. */
    function out(why, again) {
      if (stopped) return;
      stop();
      options.out(why, again);
    }

    /** Nobody keeps a camera on in a tab they left. The reason is said on return. */
    function away() {
      clearTimeout(awayTimer);
      if (document.hidden) {
        hiddenAt = Date.now();
        if (stream) awayTimer = setTimeout(() => { left = true; release(); }, AWAY_MS);
      } else if (left || (stream && hiddenAt && Date.now() - hiddenAt > AWAY_MS)) { // a sleeping phone does not run the timer
        out('La cámara se apagó porque saliste de esta pestaña.', 'Encender otra vez');
      } else hiddenAt = 0;
    }
    document.addEventListener('visibilitychange', away);

    function release() {
      cancelAnimationFrame(raf);
      if (stream) stream.getTracks().forEach((t) => t.stop());
      stream = null;
      video.srcObject = null;
      story.camera = null;
      story.station = null; // the hand goes back to where the page wants it
      story.wake();
    }
    function stop() {
      if (stopped) return;
      stopped = true;
      document.removeEventListener('visibilitychange', away);
      clearTimeout(awayTimer);
      abort.abort();
      release();
      ctx.clearRect(0, 0, view.width, view.height);
    }
    return { stop: stop };
  }

  HO.LandingCamera = { start: start };
})(window);
