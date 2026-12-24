FROM python:3.11-slim

# Filled in by the release workflow (.github/workflows/release.yml).
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="HandsOnEdu" \
      org.opencontainers.image.description="Plataforma de enseñanza de lengua de señas (LSEC) con reconocimiento de manos en el navegador e integración LTI 1.3" \
      org.opencontainers.image.source="https://github.com/dbanegasl/handsOnEdu" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}"

# System dependencies required by OpenCV and MediaPipe
RUN apt-get update && apt-get install -y \
    libgl1 \
    libglib2.0-0 \
    libsm6 \
    libxext6 \
    libxrender-dev \
    libgomp1 \
    libgles2 \
    libegl1 \
    wget \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Unprivileged user the app runs as (docker/entrypoint.sh drops to it). uid 1000
# matches the usual first user on Linux hosts, so bind-mounted data/ stays editable.
ARG APP_UID=1000
ARG APP_GID=1000
RUN groupadd --gid "$APP_GID" app \
 && useradd --uid "$APP_UID" --gid app --no-create-home --home-dir /app --shell /usr/sbin/nologin app

# Install Python dependencies first (layer cache optimization)
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Download the MediaPipe Hand Landmarker model at build time
RUN mkdir -p /app/models && \
    wget -q https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task \
    -O /app/models/hand_landmarker.task

# Vendor MediaPipe Tasks JS (bundle + WASM) so the in-browser hand engine works
# on school networks that block CDNs. Keep in sync with MP_VERSION in
# app/static/js/ho-hands.js and the mediapipe version in requirements.txt.
ARG MP_JS_VERSION=0.10.35
RUN mkdir -p /app/vendor/mediapipe/wasm && cd /app/vendor/mediapipe && \
    base=https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_JS_VERSION} && \
    wget -q $base/vision_bundle.mjs && \
    for f in vision_wasm_internal.js vision_wasm_internal.wasm \
             vision_wasm_nosimd_internal.js vision_wasm_nosimd_internal.wasm; do \
        wget -q $base/wasm/$f -O wasm/$f; \
    done && \
    echo "${MP_JS_VERSION}" > VERSION && \
    gzip -9 -k vision_bundle.mjs wasm/*.js wasm/*.wasm
# Served as-is to browsers that accept gzip (lab of 30 computers: ~19 MB → ~9 MB each).
RUN gzip -9 -k /app/models/hand_landmarker.task

COPY . .

EXPOSE 8000

# Production-safe default: no --reload (docker-compose.yml adds it for development).
# Workers: WEB_CONCURRENCY; trusted proxies for X-Forwarded-*: FORWARDED_ALLOW_IPS.
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 MPLCONFIGDIR=/tmp/matplotlib
COPY docker/entrypoint.sh /usr/local/bin/handsonedu-entrypoint
# Empty and owned by app, so the image also works started directly as uid 1000 without a volume.
RUN mkdir -p /app/data && chown app:app /app/data
ENTRYPOINT ["handsonedu-entrypoint"]
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://localhost:8000/health').status == 200 else 1)"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
