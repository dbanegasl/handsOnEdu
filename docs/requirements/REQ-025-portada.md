# REQ-025 — Portada nueva

> **Última actualización:** 2026-12-24

| Campo | Valor |
|-------|-------|
| **ID** | REQ-025 |
| **Tipo** | Mejora |
| **Prioridad** | Alta |
| **Estado** | ✅ Hecho (v0.25.0) |
| **Módulo** | Portada (`/`) |

---

## Problema

La portada anterior era una lista de tarjetas: no mostraba qué hace distinta a la plataforma, el reconocimiento de manos, y presentaba la lengua de señas como un módulo más. Tampoco tenía lo que piden los buscadores (dirección canónica, imagen para compartir, datos estructurados) ni dejaba adaptar la lectura.

## Solución

- **Una idea:** «Todas las manos cuentan.» Una mano 3D pintada con témpera sobre la pared de una escuela cuenta cinco capítulos con los dedos (ve, enseña, juega, avisa, cuida) y termina en un mural donde falta la huella de quien visita.
- **La tecnología, a la vista:** los 21 puntos que lee la app, 12 señas del catálogo que se pueden girar y, si la persona quiere, su propia mano copiada en vivo con la cámara.
- **«A tu manera»:** cinco modos de contraste, cuatro tipos de letra, tamaño, espacio y movimiento. Cambian la página y la escena.
- **Todo a mano:** un índice compacto enlaza las herramientas por quién las usa: aprender, jugar en clase, enseñar, instalar y desarrollar.
- **Primero la página, después la escena:** el texto no espera a nada. La escena llega después y solo donde se mueve bien; si no, quedan imágenes de la misma escena.
- **Buscadores y asistentes:** datos estructurados, `robots.txt`, `sitemap.xml` y `llms.txt`, con las direcciones de `PUBLIC_BASE_URL`.

Detalle técnico: [docs/modules/landing.md](../modules/landing.md).

## Criterios de aceptación

- [x] Lighthouse móvil: rendimiento ≥ 95; accesibilidad y buenas prácticas, 100. LCP ≤ 2,0 s, TBT ≤ 50 ms, CLS ≤ 0,02.
- [x] Primera carga ≤ 350 KB y escena ≤ 250 KB, comprobado en la CI.
- [x] Funciona sin JavaScript, sin WebGL, sin tarjeta gráfica, con ahorro de datos y con movimiento reducido.
- [x] Texto a 7:1 o más sobre la pared en los cinco modos, medido en capturas.
- [x] Al llegar a una sección desde el menú se ven su título y su contenido principal, y en un celular de 390 × 664 se ve entero «Entrar al Aula de Señas».
- [x] Todas las herramientas públicas tienen enlace en la portada, comprobado en la CI.
- [x] Todo se maneja con teclado, y sin desplazamiento horizontal a 320 px con la letra al 150 %.
- [x] Cámara solo si la persona la enciende; el video y las huellas no salen del navegador.
- [x] Sin peticiones a terceros.
- [x] Las señas dicen que son un borrador mientras ningún intérprete las valide.
- [ ] Revisión con lector de pantalla y con personas sordas y con baja visión (ver [accessibility.md §4](../accessibility.md#4-pendiente-requiere-personas)).
- [ ] Prueba en teléfonos reales y en Safari.
