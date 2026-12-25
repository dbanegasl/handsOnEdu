# Portada (`/`)

> Requisito: [REQ-025](../requirements/REQ-025-portada.md)

La página es la pared encalada de una escuela. Una mano de yeso se moja en témpera, cuenta con los dedos los cinco capítulos (**ve, enseña, juega, avisa, cuida**) y deja su huella. Al final queda un lugar libre en el mural para la huella de quien visita. Antes de las preguntas, **Todas las herramientas** enlaza cada parte de la plataforma, agrupada por quién la usa.

## Archivos

| Archivo | Contenido |
|---|---|
| `app/static/index.html` | La página completa, legible sin JavaScript. Es una plantilla: `{{base_url}}`, `{{sign_cards}}`… |
| `app/landing.py` | Rellena la plantilla (señas del catálogo, marca, datos estructurados) y genera `robots.txt`, `sitemap.xml` y `llms.txt` |
| `app/api/landing.py` | Rutas `/`, `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/favicon.ico`, con `ETag` |
| `app/static/css/landing.css` | Prefijo `.lp-`. Los colores de cada modo de contraste están al principio |
| `app/static/js/landing.js` | Lo que funciona sin la escena: menú, panel, selector de señas, huellas y títulos. Decide si se carga la escena |
| `app/static/js/landing-hand.js` | Esqueleto de la mano, posturas (`SPECS`), copia de una mano real y formas de huella |
| `app/static/js/landing-scene.js` | Dibujo con WebGL2, sin librerías: pared, pintura, sombra, mano y puntos |
| `app/static/js/landing-story.js` | El guion: en qué lugar está la mano (`SPOTS`), qué hace en cada uno y los colores de cada modo (`LOOKS`) |
| `app/static/js/landing-camera.js` | «Usar mi cámara». Se descarga solo cuando la persona la enciende |
| `app/static/landing/` | `hand.bin` (malla), imágenes fijas, tipografías y licencias |
| `scripts/landing/build_hand.py` | `hand-right.glb` → `hand.bin` |
| `scripts/landing/fix_accent.py` | Corrige la «ó» de OpenDyslexic normal, que en la versión 0.920 trae la tilde fuera de lugar (`acento-400.woff2`) |
| `scripts/landing/make_images.py` | Imágenes fijas, imagen para compartir e iconos, dibujados por la propia escena |

## Cuándo se ve la escena 3D

`landing.js` la pide después de `load`, cuando el navegador está libre. **No** la pide si:

- no hay WebGL2, o el dibujo lo haría el procesador (`failIfMajorPerformanceCaveat` y nombre del dibujante: SwiftShader, llvmpipe…);
- la persona pidió menos movimiento, en su equipo o en el panel;
- el navegador ahorra datos.

En esos casos quedan las imágenes fijas, y todo lo demás funciona: selector de señas con tres vistas, huellas, panel y enlaces. Si la escena se pierde a mitad de la visita, la página vuelve a las imágenes.

Para probar: `/?escena=fija` fuerza las imágenes y `/?gl=sw` dibuja la escena sin tarjeta gráfica.

La escena dibuja solo si algo cambia, baja la resolución cuando los cuadros llegan tarde y se detiene con la pestaña oculta o con *Pausar movimiento*.

## Cómo se lee el texto sobre la pared

Cada bloque con `data-cal` lleva «cal» debajo: la escena tapa ahí la pintura, alisa la pared y aclara la sombra. Un bloque de texto nuevo sobre la pared necesita ese atributo.

## Tamaños

Dos números en `:root`, al principio de `landing.css`, cambian el tamaño de toda la página:

| Variable | Qué mueve |
|---|---|
| `--titles` (0.86) | El título de inicio y el de cada capítulo |
| `--hands` (0.92) | La mano 3D y las imágenes fijas |

1 es el tamaño original. Con 0.86, cada sección cabe casi entera en una pantalla: al llegar desde el menú se ven el título, el texto y el control principal. Subirlos puede volver a dejar los botones fuera en un celular.

- `--room` es el alto visible al llegar a una sección, y `--above`, la pared libre que queda encima. El menú salta ese espacio con `scroll-margin-top`.
- `--stuck` es lo que tapa la cabecera cuando queda fija; vale 0 con letra grande o en ventanas bajas, donde sube con la página.
- `--verb-line` es el alto de renglón de los títulos y `--turn`, el sitio de los botones que giran la mano. Con OpenDyslexic, que tiene letras más altas y anchas, cambian los dos.
- `fitTitles()` (`landing.js`) ajusta cada palabra al ancho disponible, también con otra tipografía o con la letra al 150 %.
- `fitBar()` mantiene la cabecera en una línea: quita primero el texto de la pausa, después el capítulo y después los enlaces, que pasan al botón *Menú*. Con 1.080 px o menos siempre hay botón; con 540 px o menos se ve la mano sin el nombre.

## Lo que se guarda en el navegador

| Clave de `localStorage` | Contenido |
|---|---|
| `maki.vista` | Contraste, letra, tamaño, espacio y movimiento |
| `ho.portada.huellas` | Hasta 12 huellas: lugar, color, giro y, si se usó la cámara, 21 puntos con la forma de la mano |

Nada de esto se envía al servidor. Si cambia, hay que actualizar `/privacidad`.

## La cámara

1. El botón abre un aviso: el video se analiza en el navegador, no se graba ni se envía, y la primera vez se descargan unos 9 MB.
2. *Encender la cámara* pide el permiso y descarga el motor de este servidor, con el avance a la vista. Nunca usa la CDN ni el modo de respaldo por el servidor (`/ws/gesture`).
3. La mano 3D copia la postura. Una mano abierta y quieta durante un segundo deja su huella, con su forma.
4. *Apagar la cámara*, cerrar el diálogo o salir de la página la apagan.

El recuadro nunca tapa la mano: `reframe()` la acomoda en el espacio libre cada vez que el recuadro cambia de tamaño.

Si algo falla, se explica y se ofrece dejar la huella sin cámara. La opción solo aparece con la escena 3D activa.

## Cambios frecuentes

| Quiero… | Dónde |
|---|---|
| Cambiar un texto | `index.html` |
| Agrandar o reducir títulos o manos | `--titles` y `--hands` en `landing.css` (ver [Tamaños](#tamaños)) |
| Enlazar una herramienta nueva | Sección `#herramientas` de `index.html`, en el grupo de quien la usa. `tests/test_landing.py` comprueba los enlaces |
| Agregar una pregunta frecuente | Otro `<details class="lp-qa">` en `index.html`. Los datos estructurados y `llms.txt` la toman de ahí |
| Agregar una seña | `SIGNS` en `app/landing.py`, su postura en `SPECS` (`landing-hand.js`) y volver a generar las imágenes. `tests/js/landing.test.cjs` exige que el motor del Aula la reconozca |
| Quitar el aviso de borrador | No se toca: desaparece cuando el catálogo marca esas señas como validadas |
| Cambiar posturas, lugares o el aspecto de la pared | `landing-story.js` / `landing-scene.js` y después `python3 scripts/landing/make_images.py http://localhost:9876` |

## Buscadores

- Las direcciones absolutas salen de `PUBLIC_BASE_URL`.
- Un proxy que envíe `X-Robots-Tag: noindex` deja la portada fuera de los buscadores, aunque `robots.txt` la permita. Para aparecer en ellos hay que quitar esa cabecera.

## Pruebas

- `tests/test_landing.py`: plantilla, direcciones, datos estructurados, rutas, enlaces a todas las herramientas y peso máximo (350 KB la primera carga, 250 KB la escena).
- `tests/js/landing.test.cjs`: preferencias, huellas y las 12 señas de la mano 3D reconocidas por el motor del Aula, con la mano derecha y con la izquierda.
- `tests/test_accessibility.py`: contraste de los cinco modos.
- `scripts/a11y-audit.py`: axe con WCAG 2.2 en los cinco modos.
