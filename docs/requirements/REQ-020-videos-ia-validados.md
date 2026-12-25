# REQ-020 — Referencia visual de cada seña: avatar 3D propio y video de una persona

> **Última actualización:** 2026-12-25

| Campo | Valor |
|-------|-------|
| **ID** | REQ-020 |
| **Tipo** | Feature |
| **Prioridad** | Alta |
| **Estado** | 🔄 En progreso (decisión nueva: avatar 3D propio; ver *Pendiente*) |
| **Módulo** | Aula de Señas · Estudio de Señas · contenido LSEC |
| **Depende de** | REQ-018 |

---

## Decisión vigente (2026-12-25)

1. **La referencia de cada seña es un avatar 3D propio**, hecho en el proyecto y corregido con un intérprete de LSEC.
2. **El video de una persona es la segunda opción**, solo en las señas donde exista, con permiso de uso de imagen y validado por un intérprete.
3. **Se deja el video generado con IA.** No se producen los videos ni los avatares de la decisión anterior.

**Por qué:** un avatar propio se corrige seña por seña sin volver a producir nada, se puede girar para ver la mano por todos los lados, y no depende de permisos de imagen ni de un servicio externo.

**Se mantiene de la decisión anterior:** ninguna seña se inventa, y nada llega a estudiantes como contenido validado sin la revisión de un intérprete. Mientras no la tenga, se muestra con el aviso de borrador.

**Lo que ya hay:** una mano 3D propia en el Aula de Señas (lección, repaso, deletreo, Entrenamiento y, como ayuda, evaluación) con 20 señas quietas de una mano: A, B, C, D, E, F, I, L, O, R, S, U, V, W, X, Y, 1, 2, 4 y 5. Es solo la mano, sin cuerpo, cara ni movimiento, y todas son **borrador sin revisar**. Ver [Aula de Señas](../modules/aula.md#mano-3d).

## Pendiente

- [ ] Revisión de las 20 señas de la mano 3D por un intérprete.
- [ ] Decidir hasta dónde llega el avatar: solo mano o de la cintura para arriba. Las señas con movimiento, con dos manos, con apoyo en el cuerpo o con expresión de la cara necesitan más que la mano.
- [ ] Las demás señas del catálogo. Las que no tienen descripción se completan antes con el intérprete.
- [ ] **Esquema `media`** (`app/signs/catalog.py`): hoy solo describe un video y obliga a decir si es de IA (`video`, `avatar`, `ai_generated`). Falta que pueda decir qué referencia tiene cada seña (avatar 3D, video de una persona o ambas), quién la validó y cuándo, y que el video tiene permiso de uso de imagen.
- [ ] **Aviso en pantalla:** `HO.Curriculum.mediaInfo()` escribe hoy *🤖 Video generado con IA*. Falta el texto para el avatar y para el video de una persona, y mostrar primero el avatar.
- [ ] **[`videos-ia-lsec.md`](../content/videos-ia-lsec.md)** describe la producción con IA que se deja. Falta retirarlo o reemplazarlo por la guía del avatar, junto con lo que depende de él: `scripts/gen_video_prompts.py`, su comprobación `--check` en el CI, `scripts/apply-sign-reviews.py` (pide regenerarlo) y [`onboarding/04-contenido-lsec.md`](../onboarding/04-contenido-lsec.md).

Hasta que eso se haga, el esquema, el documento y el CI siguen como están y funcionan: no hay ningún video cargado.

---

## Decisión anterior (2026-11-12, reemplazada)

> Se conserva como historia. Sus pendientes ya no se hacen.

### Contexto

Las lecciones necesitan un video de referencia de cada seña. Grabar a intérpretes reales exige permisos de uso de imagen; en su lugar los videos se generan con IA (Google Flow: Nano Banana Pro + Omni) usando **4 avatares ficticios con identidad ecuatoriana** (2 mujeres, 2 hombres) y **un intérprete de LSEC los valida** antes de que lleguen a los estudiantes.

### Decisiones

- **Aviso obligatorio:** todo video generado con IA muestra *🤖 Video generado con IA · ✔ Validado por intérprete de LSEC: nombre (fecha)*. `media.ai_generated` es obligatorio en el catálogo para que el aviso no dependa de que alguien lo recuerde.
- **Sin validación no hay video para estudiantes:** sin `media.validated_by` el video solo lo ven docentes (`/aula?unlock=all`, Estudio de Señas) con el aviso *pendiente de validación*.
- **No se inventan señas:** las 26 señas sin descripción en el catálogo tienen prompts plantilla con campos `<<…>>` que se completan con el intérprete.
- **Mano dominante derecha y video sin voltear:** el estudiante imita en espejo.

### Implementado (v0.10.0)

- Documento de producción [`docs/content/videos-ia-lsec.md`](../content/videos-ia-lsec.md): política, flujo, especificaciones, 4 avatares con su prompt maestro, asignación por unidad, y por cada una de las 50 señas: avatar, duración (4 o 6 s), prompt del fotograma inicial, del fotograma final (señas con movimiento) y del video; lista de verificación del intérprete y registro en el catálogo.
- El documento se genera con `scripts/gen_video_prompts.py` desde `catalog.json`; el CI falla si queda desactualizado (`--check`).
- Esquema `media` validado en `app/signs/catalog.py`: `video` (obligatorio), `poster`, `avatar`, `ai_generated` (obligatorio), `validated_by`, `validated_at` (AAAA-MM-DD, requiere `validated_by`).
- `HO.Curriculum.mediaInfo()` decide visibilidad y aviso; lo usan el Aula (lecciones) y el Estudio de Señas.

### Pendiente que se deja

- Generar las imágenes maestras de los 4 avatares.
- Completar con un intérprete las descripciones de las 26 señas pendientes (actualizar `catalog.json` y regenerar el documento).
- Producir los videos y guardarlos en `app/static/media/lsec/<avatar>/<sign_id>.mp4` (evaluar Git LFS o almacenamiento externo si el volumen crece).
- Validación por intérprete y registro de `media` en el catálogo.

---

*Volver al [Índice de Requisitos](./INDEX.md)*
