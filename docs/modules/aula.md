# Aula de Señas — Curso para estudiantes

## Propósito

El curso de lengua de señas (hoy LSEC) para estudiantes: aprender cada seña frente a la cámara con corrección en vivo, demostrar lo aprendido en una evaluación y repasar lo que más cuesta. Todo el reconocimiento ocurre en el navegador; el servidor solo guarda los intentos y resultados.

## URL

`http://localhost:9876/aula` · parámetros opcionales: `?lang=<código>` (catálogo, por defecto `lsec`) y `?unlock=all` (modo docente: todas las unidades abiertas).

## Archivos

| Archivo | Descripción |
|---------|-------------|
| `app/static/aula.html` | Pantallas: perfil · ruta · actividad · resultados |
| `app/static/css/aula.css` | Prefijo `.au-`; alto contraste, textos grandes, respeta `prefers-reduced-motion` |
| `app/static/js/aula.js` | Interfaz, cámara, llamadas a la API |
| `app/static/js/ho-curriculum.js` | Lógica pedagógica sin DOM (`HO.Curriculum`), probada con `node --test` |
| `app/static/js/ho-signs.js` | Motor de reconocimiento (ver `docs/sign-engine.md`) |

## Flujo

1. **Perfil:** el estudiante escribe su nombre (`POST /api/learners`). Los perfiles del equipo se recuerdan en `localStorage` para continuar con un clic.
   - Cada perfil guarda su **token secreto** (TD-013), que se envía en `X-Learner-Token`: solo ese navegador ve y guarda su progreso.
   - Un perfil de antes de v0.17 reclama su token la primera vez.
   - Con LTI (REQ-019) la identidad viene de Moodle y manda el token de lanzamiento.
2. **Ruta:** las unidades del catálogo (`units`) en orden. Cada tarjeta muestra el estado, las señas (verde = dominada, tachada = sin grabación) y el dominio promedio.
3. **Actividades:**

| Actividad | Qué hace | Confirmación | Tiempo |
|-----------|----------|--------------|--------|
| Lección | Muestra descripción, pista, plantilla de referencia y video (si existe) | Mantener la seña 1,2 s | Sin límite; *Saltar* tras 6 s |
| Evaluación | Solo la glosa; todas las señas de la unidad en orden aleatorio (mín. 5 ítems si la unidad es pequeña) | Mantener 1,2 s | 12 s por seña |
| Repaso | Hasta 8 señas practicadas con dominio < 0,8 o sin práctica en 3 días; pista a los 6 s | Mantener 1 s | 15 s por seña |
| Deletreo | Una palabra de `spelling_words` cuyas letras sean todas reconocibles; letra por letra | Mantener 0,7 s | *Saltar* tras 5 s |

Las señas con movimiento se confirman cuando la verificación DTW acierta, sin necesidad de mantenerlas.

**⏱ Sin límite de tiempo** (botón de la barra superior; WCAG 2.2.1): la Evaluación y el Repaso esperan la seña, sin temporizador. *Saltar* sigue disponible (cuenta como no lograda). La preferencia se guarda en el navegador (`ho.aula.noTimeLimit`). La sesión la registra en `details.no_time_limit` y el panel la muestra junto a la actividad.

**Accesibilidad:** al cambiar de pantalla, el foco pasa al título. Una región `aria-live` anuncia cada seña («Seña 2 de 5: U») y el resultado. Todo se maneja con el teclado. Ver [accesibilidad](../accessibility.md).

4. **Resultados:** nota (A–D en evaluaciones, % en el resto) y detalle por seña. En la evaluación dice qué señas no sumaron por la ayuda y por qué.

## Mano 3D

El botón *Ver cómo se hace* abre una mano 3D junto a la cámara (`ho-hand3d.js`). Muestra la seña elegida, siempre bien hecha, y pinta el dedo que la persona debe corregir. Se gira, se cambia de mano y se ven sus 21 puntos. Empieza cerrada, también en la lección, y no se descarga hasta abrirla. Sin 3D en el equipo salen imágenes fijas. Hay 20 señas y son **borrador sin revisar** (REQ-020).

**Entrenamiento** (botón de la ruta) es práctica libre con la mano abierta: no se guarda ni se califica.

**En la evaluación, la seña hecha con la mano 3D no suma para aprobar.** Eso alcanza al puntaje, la nota que va a Moodle, el desbloqueo de la unidad y el dominio de la seña (que no sube ni baja). La persona lo lee antes de abrirla. En lección, repaso, deletreo y Entrenamiento no tiene consecuencias.

- **Adaptación:** el docente puede permitirla en una actividad de Moodle (`hand_help=1`, ver [la integración](../moodle-integration.md)). Entonces suma. Los perfiles sin Moodle no tienen hoy ese permiso.
- **La marca se guarda al abrir la mano.** Si la persona sale y vuelve a la misma evaluación en menos de 1 hora, sigue. Se borra al terminarla o al empezar otra actividad guardada.
- **La cuenta la hace el servidor** (`_quiz_result` en `app/api/learning.py`), no el navegador. Las evaluaciones guardadas antes de esta regla conservan su nota.

## Reglas de progreso

- Una unidad se **aprueba** con ≥ 70% en su evaluación (`activity = "quiz:<unit_id>"`, leída de `GET /api/learners/{id}/sessions`).
- La primera unidad *jugable* está abierta; cada unidad jugable se abre al aprobar la anterior jugable.
- Una unidad sin señas reconocibles (sin descriptor ni plantillas) aparece como **Próximamente** y no bloquea la ruta. Al grabar plantillas en el [Estudio de Señas](./signstudio.md) se vuelve jugable.
- Dentro de una unidad, las señas sin grabación se omiten y se indica cuántas faltan.

## Datos que guarda

| Endpoint | Cuándo |
|----------|--------|
| `POST /api/sessions` | Al empezar una actividad (`module = "aula_senas"`, `activity = lesson:u1 / quiz:u1 / review / spell:OSO`) |
| `POST /api/sessions/{id}/help` | Al abrir la mano 3D en una evaluación: `sign_id`. Queda en `details.helped` |
| `POST /api/sessions/{id}/attempts` | Tras cada seña: `correct`, `confidence` (mejor puntaje), `response_ms`, `helped` (en la evaluación) |
| `POST /api/sessions/{id}/finish` | Al terminar o salir: `score`, `max_score`, `details` (ítems, unidad, palabra, si se completó, `no_time_limit`). En la evaluación con ayuda, el servidor añade `helped` y `hand_help` (si el docente la permitió) y descuenta |

Si un envío de intento falla se reintenta al cerrar la sesión.

## Contenido

En `app/content/<lang>/catalog.json`:

- `spelling_words`: lista de palabras para el deletreo (se tokenizan con los dígrafos CH, LL, RR y la Ñ).
- `media` opcional por seña: video de referencia que se muestra en la lección con su aviso (*🤖 Video generado con IA · ✔ Validado por intérprete de LSEC*). Los estudiantes solo ven videos con `validated_by`; en modo docente también los pendientes. Producción y formato: [REQ-020](../requirements/REQ-020-videos-ia-validados.md) y [docs/content/videos-ia-lsec.md](../content/videos-ia-lsec.md).

El contenido LSEC actual es un **borrador sin validar**; el aula lo indica con un aviso.
