# Validación de señas (`/validacion`)

> Requisito: [REQ-023](../requirements/REQ-023-validacion-interprete.md) · Guía de uso: [04 · Contenido LSEC §2](../onboarding/04-contenido-lsec.md#2-validar-las-descripciones-intérprete--editor-del-catálogo)

La página tiene dos partes:

| Parte | Quién | Pregunta | Cámara |
|---|---|---|---|
| **Contenido** (`#contenido`) | Una persona profesional en lengua de señas y una persona sorda, cada una con su enlace | ¿Está bien lo que mostramos de la seña: texto, mano 3D y videos? | No |
| **Reconocimiento** (`#reconocimiento`) | Un intérprete junto a un docente | ¿El sistema la acepta bien hecha y la rechaza mal hecha? | Sí |

El catálogo no cambia solo: lo cambia `scripts/apply-sign-reviews.py` con los informes de las dos partes.

## Contenido

### Archivos

| Archivo | Contenido |
|---|---|
| `app/static/js/validacion-contenido.js` | Lógica sin DOM (`answer`, `progress`, `Outbox`, `toCSV`…), exportada para node y como `HO.ContentReview`, y la página: enlaces e informe para el docente, preguntas para el revisor |
| `app/content_review.py` | Qué se muestra de cada seña y sus huellas, estados, informe, lectura de los videos y traslado entre bases |
| `app/api/content_reviews.py` | Las rutas y los permisos |
| `app/models.py` → `ContentReviewer`, `ContentAnswer` | Tablas `content_reviewers` y `content_answers` (migración 0005) |

### Enlaces

El docente crea un enlace por persona: `/validacion#revisor=<id>.<secreto>`.
- El código va detrás de `#`, así que no llega a los registros del servidor. La página lo envía en la cabecera `X-Review-Token`.
- En la base solo está el SHA-256 del secreto. Por eso el enlace se ve una sola vez; si se pierde, **Nuevo enlace** hace otro para la misma persona y anula el anterior.
- Vence en 7, 15, 30 o 90 días. **Anular** conserva las respuestas; **Borrar** elimina a la persona y todo lo que respondió.
- Sirve para una sola lengua, y solo para leer las señas, ver los videos y guardar las respuestas propias.

### Respuestas

- Cada respuesta se guarda sola. Mientras el servidor no la confirma, queda en el navegador (`localStorage`), la página lo dice y la reintenta. «Guardado» solo aparece después de la confirmación.
- `content_answers` solo crece: cada guardado es una fila nueva con todas las respuestas de esa seña y vale la última. El navegador pone el identificador, así que un reenvío no se duplica.
- El guardado dice sobre qué respuesta anterior se escribió (`base`). Si entre medias se respondió en otro equipo, el servidor contesta 409 y la página pregunta cuál vale.
- Cada respuesta guarda la **huella** de lo que estaba en pantalla: glosa, descripción y pista; los archivos de la mano 3D; el archivo de cada video. Si algo cambia, solo esa respuesta deja de contar y se pide otra vez. La anterior sigue en el historial.

### Estados

Cada parte aprueba con **una persona que diga «sí» a todo lo que se muestra**.

| Estado | Cuándo |
|---|---|
| Aprobada | Las dos partes aprobaron lo que se muestra hoy y nadie lo objeta |
| Falta una parte | No hay objeciones y falta al menos una aprobación. «No sé» no aprueba ni objeta |
| En desacuerdo | Sobre lo mismo, alguien dice «sí» y otra persona «no» o «en parte» |
| Por corregir | Hay un «no» o un «en parte» que nadie contradice |
| Sin descripción | El catálogo todavía no la describe: no hay texto que aprobar |

Si un video no sirve, retíralo del manifiesto: deja de mostrarse y de contar.

### Videos

No están en el repositorio. Se leen de `data/review-media/<lengua>/`, con un `manifest.json`. Sin esa carpeta todo funciona igual, sin videos.

```json
{
  "sources": {
    "taller": {
      "title": "Videos de ejemplo del taller", "authors": "Ana Ejemplo y Luis Muestra",
      "license": "CC BY 4.0", "license_url": "https://creativecommons.org/licenses/by/4.0/deed.es",
      "url": "https://example.org/videos", "changes": "Recortados y sin sonido."
    }
  },
  "observed_by": "Lo anotó el equipo de contenido; puede estar mal.",
  "observed": { "a": { "note": "El pulgar queda separado del índice.", "doubt": "¿Así también vale?" } },
  "videos": [
    { "id": "a-1", "sign": "a", "file": "a-1.mp4", "photo": "a-1.webp", "source": "taller", "fps": 30, "frames": 97, "still": 53 }
  ]
}
```

| Campo | |
|---|---|
| `sources` | De dónde sale cada video. `authors` y `license` son obligatorios y se muestran junto al video |
| `videos[].id`, `sign`, `file`, `source` | Obligatorios. `file` es `.mp4` o `.webm` y está directamente en la carpeta |
| `videos[].photo` | La mano de cerca (`.webp`, `.jpg` o `.png`). Opcional |
| `fps`, `frames`, `still` | Para avanzar cuadro a cuadro y para el cuadro fijo de quien pide menos movimiento. Opcionales; sin `fps` se usan 30 |
| `observed`, `observed_by` | Lo que el equipo notó en cada seña y quién lo notó. Se muestra cerrado, para leerlo después de responder. Opcionales |

El manifiesto se lee en cada petición: lo que se quita de él deja de servirse al momento. Un video con un error no se muestra y el informe del docente dice cuál es. Los archivos salen solo con un enlace vigente o la clave del docente, con `Cache-Control: private, no-store`.

Para llevarlos a un servidor, copia la carpeta por SSH a `data/review-media/<lengua>/` de la instalación. No los subas al repositorio. Muestran a personas: confirma antes que la licencia y su permiso lo cubren.

### Llevar las respuestas a otra base

```bash
docker compose exec -T hands-on-edu python -m app.content_review export > respuestas.json      # en la de origen
docker compose exec -T hands-on-edu python -m app.content_review import - < respuestas.json    # en la de destino
```

- Se puede repetir: solo añade lo que falta.
- Entra todo o nada: si una respuesta no es válida, dice cuál y no guarda ninguna.
- No lleva los enlaces. En el destino, crea uno con **Nuevo enlace**.
- Si borraste a una persona, bórrala en las dos bases y elimina los archivos exportados: importar uno viejo la trae de vuelta.
- El archivo tiene nombres y quién es una persona sorda. Trátalo como dato personal.

### API

| Método | Ruta (`/api/signs/{lang}/content…`) | Quién |
|---|---|---|
| GET | `` (señas, huellas, videos, créditos) | Enlace o docente |
| GET | `/media/{archivo}` | Enlace o docente |
| PUT | `/answers/{seña}` | Enlace |
| GET, POST | `/reviewers` | Docente |
| POST | `/reviewers/{id}/link`, `/reviewers/{id}/revoke` | Docente |
| DELETE | `/reviewers/{id}` | Docente |
| GET | `/report` | Docente |

`GET /api/content-review` (enlace) devuelve quién es, hasta cuándo y sus respuestas. *Docente* es `X-Admin-Token` si hay `ADMIN_TOKEN`; sin él, la instalación es abierta, como el resto del panel.

## Reconocimiento

### Archivos

| Archivo | Contenido |
|---|---|
| `app/static/validacion.html` | Las dos partes. Reconocimiento tiene tres pantallas: preparación, revisión de una seña e informe |
| `app/static/css/validacion.css` | Prefijo `.vl-`, modo claro y oscuro, informe imprimible |
| `app/static/js/validacion.js` | Lógica sin DOM: `decide`, `complete`, `summarize`, `planSigns`, `toCSV`, `Trial`. Se exporta para node y como `HO.Review`; la página se monta solo si existe `#vl-app` |
| `app/api/reviews.py` | `POST`/`GET /api/signs/{lang}/reviews` (admin) |
| `app/models.py` → `SignReview` | Tabla `sign_reviews` (migración 0004) |
| `scripts/apply-sign-reviews.py` | JSON de los informes → `assess` (Reconocimiento) y `validated`/`validated_by`/`validated_at` (Contenido) en el catálogo |

### Cómo funciona un intento

`Trial` es una máquina de estados:
1. **Cuenta atrás** de 3 s.
2. **En curso:** se reinicia `HoldVerifier`, lo que limpia el historial de las señas con movimiento. Aplica `HO.Curriculum.QUIZ`: mantener 1,2 s dentro de 12 s.
3. **Hecho:** termina con `accepted` verdadero o falso.

El reconocedor se construye como en el Aula: catálogo, plantillas y modelo activo.

### Decisión sugerida (`decide`)

1. `content_ok === false` → **corregir**.
2. Algún intento con error aceptado → **retirar**.
3. Sin plantillas, o bien hecha aceptada menos de 3 de 3 → **regrabar**.
4. Si no se cumple nada de lo anterior → **ok**.

Se muestran todos los motivos; la decisión es la de más prioridad. El intérprete puede cambiarla.

## Pruebas

- `tests/js/validacion-contenido.test.cjs` y `tests/test_content_review.py`: Contenido
- `tests/js/validacion.test.cjs`
- `tests/js/ho-curriculum.test.cjs`: `quizSigns` y `QUIZ`
- `tests/test_reviews.py`: Reconocimiento y el script del catálogo
