# WebSocket Protocol — HandsOnEdu

> **Desde v0.9.0 (REQ-016)** la detección corre en el navegador (`app/static/js/ho-hands.js`) y produce **exactamente este mismo JSON** sin pasar por la red. Este endpoint queda como **respaldo** cuando MediaPipe no puede cargarse en el navegador, o cuando se pide con `?engine=server`. En los dos casos, `HO.HandSocket` abre la conexión y pregunta a la persona antes de enviar la primera imagen (v0.25.0). Si el servidor no acepta la conexión, no pregunta. Los módulos no notan la diferencia: usan `HO.createHandSource()`.

## Endpoint

```
ws://localhost:9876/ws/analyze
```

En producción con HTTPS/Nginx: `wss://tu-dominio.com/ws/analyze`

---

## Client → Server (Request)

JSON enviado por cada frame:

```json
{
  "frame": "<base64-encoded JPEG string>"
}
```

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `frame` | string | Frame de video capturado del canvas del navegador, codificado en JPEG y luego en base64. **Sin prefijo** `data:image/jpeg;base64,` — solo los datos base64. |

**Recomendaciones de captura:**

| Parámetro | Valor recomendado | Notas |
|-----------|------------------|-------|
| Calidad JPEG | 0.6–0.7 | Balance entre precisión y ancho de banda |
| Resolución | 640×480 o 1280×720 | Mayor resolución mejora la detección pero aumenta latencia |
| Framerate | ≤ 30 fps | No enviar el siguiente frame hasta recibir respuesta |

---

## Server → Client (Response)

```json
{
  "hands_detected": 2,
  "hands": [
    {
      "handedness": "Right",
      "confidence": 0.94,
      "gesture": "pointing",
      "gesture_raw": "pointing",
      "finger_count": 1,
      "fingers_up": {"thumb": false, "index": true, "middle": false, "ring": false, "pinky": false},
      "landmarks": [
        {"x": 0.452, "y": 0.613, "z": -0.021},
        {"x": 0.461, "y": 0.589, "z": -0.019},
        ...
      ]
    }
  ]
}
```

### Campos de la respuesta

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `hands_detected` | integer | Número de manos detectadas. Valores: 0, 1 o 2. |
| `hands` | array | Lista de objetos de mano (0, 1 o 2 elementos). |
| `engine` | string | `"server"` (este endpoint) o `"browser"` (motor local). Desde v0.9.0. |

### Campos por objeto de mano

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `handedness` | string | `"Right"` o `"Left"`, según MediaPipe. MediaPipe Tasks etiqueta como si la imagen **no** estuviera espejada; en el canvas espejado de la app, la mano derecha real llega como `"Left"` (verificado con fotos reales, ver `docs/sign-engine.md`). |
| `confidence` | float | Confianza de lateralidad de MediaPipe [0.0–1.0]. Los módulos descartan manos por debajo de su umbral (≈0.6–0.7) para evitar falsos positivos. |
| `gesture` | string | Gesto clasificado y **suavizado** temporalmente (voto mayoritario en ventana de 5 frames). Es el campo recomendado para lógica de UI. |
| `gesture_raw` | string | Gesto del frame actual sin suavizar. Útil para diagnóstico (Testing Lab). |
| `finger_count` | integer | Número de dedos levantados (0–5), suavizado por mediana. |
| `fingers_up` | object | Booleanos por dedo: `{thumb, index, middle, ring, pinky}` del frame actual. |
| `landmarks` | array[21] | Coordenadas normalizadas de los 21 landmarks de la mano. |
| `world_landmarks` | array[21] | Coordenadas 3D métricas (metros, origen en el centro de la mano). Se guardan con las plantillas para ML futuro. Desde v0.9.0. |
| `aspect` | float | Ancho/alto del cuadro analizado. Permite deshacer el estiramiento de los ejes normalizados al calcular geometría. Desde v0.9.0. |

> **Compatibilidad**: `confidence`, `gesture_raw`, `fingers_up` (REQ-013), `engine`, `world_landmarks` y `aspect` (REQ-016) son **aditivos** — los clientes que solo leen `gesture`/`finger_count`/`landmarks` siguen funcionando sin cambios.

### Campos de cada landmark

| Campo | Tipo | Rango | Descripción |
|-------|------|-------|-------------|
| `x` | float | [0.0, 1.0] | Coordenada X normalizada al ancho del frame. |
| `y` | float | [0.0, 1.0] | Coordenada Y normalizada al alto del frame. Y=0 es la parte superior. |
| `z` | float | negativo–positivo | Profundidad relativa a la muñeca (landmark 0). Negativo = más cerca de la cámara. |

---

## Error Response

Devuelto cuando el mensaje o el frame no son válidos, o hay un error interno. **La conexión sigue abierta** salvo en `internal_error`.

| `error` | Causa |
|---------|-------|
| `invalid_payload` | El mensaje no es JSON, no tiene `frame`, o el base64 supera 2 000 000 caracteres |
| `invalid_frame` | El base64 no decodifica a una imagen |
| `internal_error` | Excepción del servidor (el detalle solo va al log; la conexión se cierra) |


```json
{
  "error": "invalid_frame",
  "hands_detected": 0,
  "hands": []
}
```


---

## Referencia de Gestos

| Valor de `gesture` | Descripción | Condición de activación |
|--------------------|-------------|------------------------|
| `"fist"` | Puño cerrado | 0 dedos arriba, pulgar dentro |
| `"thumbs_up"` | Pulgar arriba | 0 dedos arriba, pulgar extendido |
| `"pointing"` | Señalar con índice | Solo índice arriba, pulgar dentro |
| `"peace"` | Señal de paz / V | Índice + medio arriba; anular y meñique abajo |
| `"shaka"` | Shaka / aloha | Meñique arriba + pulgar extendido |
| `"i_love_you"` | Te amo (ILY) | Pulgar + índice + meñique arriba; medio y anular abajo |
| `"ok"` | OK 👌 | Pinza pulgar-índice; medio, anular y meñique extendidos |
| `"open_hand"` | Mano abierta | Los 5 dedos extendidos (pulgar incluido) |
| `"1_fingers"` | 1 dedo (no índice) | 1 dedo arriba que no activa `pointing` |
| `"2_fingers"` | 2 dedos | 2 dedos arriba que no activa `peace`/`i_love_you` |
| `"3_fingers"` | 3 dedos | 3 dedos arriba |
| `"4_fingers"` | 4 dedos | 4 dedos arriba, pulgar recogido (la mano abierta con pulgar es `open_hand`) |

> **Nota**: El clasificador usa razones de distancias entre landmarks (invariante a la orientación de la mano), no ML específico para gestos. El campo `gesture` está suavizado temporalmente; un frame ruidoso aislado no cambia el valor reportado.

---

## Referencia de Índices de Landmarks

21 landmarks por mano (MediaPipe Hand Landmarker):

| Índice | Nombre | Notas |
|--------|--------|-------|
| 0 | WRIST | Base de la mano |
| 1 | THUMB_CMC | |
| 2 | THUMB_MCP | |
| 3 | THUMB_IP | |
| 4 | THUMB_TIP | |
| 5 | INDEX_MCP | Nudillo del índice |
| 6 | INDEX_PIP | Articulación media del índice |
| 7 | INDEX_DIP | Articulación superior del índice |
| 8 | INDEX_TIP | ← Usado para dibujo/apuntado en VirtualPainter |
| 9 | MIDDLE_MCP | |
| 10 | MIDDLE_PIP | |
| 11 | MIDDLE_DIP | |
| 12 | MIDDLE_TIP | |
| 13 | RING_MCP | |
| 14 | RING_PIP | |
| 15 | RING_DIP | |
| 16 | RING_TIP | |
| 17 | PINKY_MCP | |
| 18 | PINKY_PIP | |
| 19 | PINKY_DIP | |
| 20 | PINKY_TIP | |

---

## Conexiones del Esqueleto (20 pares)

Usadas para dibujar el esqueleto de la mano sobre el canvas:

```js
const HAND_CONNECTIONS = [
  [0,1],[1,2],[2,3],[3,4],         // pulgar
  [0,5],[5,6],[6,7],[7,8],         // índice
  [0,9],[9,10],[10,11],[11,12],    // medio
  [0,13],[13,14],[14,15],[15,16],  // anular
  [0,17],[17,18],[18,19],[19,20],  // meñique
  [5,9],[9,13],[13,17]             // cruz de la palma
];
```

---

## Ciclo de Vida de la Conexión

1. El cliente abre la conexión WebSocket a `ws://localhost:9876/ws/analyze`.
2. El servidor acepta inmediatamente (sin autenticación).
3. El cliente inicia el loop de captura dentro de `requestAnimationFrame`.
4. El servidor procesa cada frame de forma síncrona (uno a la vez por conexión).
5. Cuando el cliente desconecta (cierre de pestaña, navegación), el servidor captura `WebSocketDisconnect` silenciosamente.
6. Errores de procesamiento se devuelven como JSON de error; la conexión permanece abierta.

---

## Notas de Rendimiento

- El servidor procesa frames secuencialmente — no enviar el siguiente frame antes de recibir la respuesta.
- Usar un flag booleano `processing` en el cliente para evitar acumulación de frames en cola.
- Latencia típica: **30–80 ms** por frame dependiendo del hardware del servidor.
- Enviar a la velocidad del framerate de la webcam (máx 30 fps) pero omitir si la respuesta anterior aún no llegó.

```js
// Patrón recomendado en el cliente
let processing = false;

ws.onmessage = (evt) => {
  processing = false;
  const data = JSON.parse(evt.data);
  // procesar data.hands...
};

function renderLoop() {
  requestAnimationFrame(renderLoop);
  if (!processing && ws.readyState === WebSocket.OPEN) {
    processing = true;
    ctx.translate(w, 0); ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, w, h);
    const b64 = canvas.toDataURL('image/jpeg', 0.65).split(',')[1];
    ws.send(JSON.stringify({ frame: b64 }));
  }
}
```
