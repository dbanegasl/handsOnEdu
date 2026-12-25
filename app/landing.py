"""
Landing page and what search engines and assistants read (REQ-025).

`app/static/index.html` is a normal page with a few `{{placeholders}}`. They are
filled here from the installation's settings and from the sign catalog, so the
page never repeats a fact that lives somewhere else:

- `PUBLIC_BASE_URL` → canonical URL, Open Graph, JSON-LD, sitemap, robots, llms.txt
- the sign chooser → `app/content/lsec/catalog.json`
- `FAQPage` JSON-LD → the page's own questions (one source, no drift)

The result is memoized per file version and settings (see `render`).
"""
from __future__ import annotations

import json
from functools import lru_cache
from html import escape
from html.parser import HTMLParser
from pathlib import Path

from app.config import Settings
from app.signs.catalog import get_catalog

INDEX = Path(__file__).resolve().parent / "static" / "index.html"
LANGUAGE = "lsec"
# Signs the 3D hand can make (poses in static/js/landing-hand.js): the ones the
# Aula recognizes best without recordings. The first one is shown on arrival.
SIGNS = ["num_1", "num_2", "num_4", "num_5", "i", "l", "r", "s", "u", "v", "w", "y"]
FIRST_SIGN = "num_2"  # chapter 2: the hand is already counting two
# Pages worth a visit from a search engine; the rest are tools for people with an account or a class.
PUBLIC_PAGES = ["/", "/aula", "/gestiedu", "/motivasign", "/virtualpainter", "/airpiano", "/attendeye", "/privacidad"]

# The mark: a hand that counts, 0–5 fingers up (palm to the reader's right hand).
_FINGERS = [((20.5, 14.5), (21.5, 33.5), (22.5, 42)), ((30.5, 9), (30.5, 32), (30.5, 42)),
            ((40.5, 12.5), (39.5, 33), (38.5, 42)), ((49.5, 21), (47.5, 36), (46, 43)), ((7.5, 34.5), (18.5, 44), (22, 51))]
_PALM = ("M22.4 37.8H46.2C48.6 37.8 50.3 39.8 50.2 42.1C49.9 52.6 44.6 59 35 59C25.6 59 19.2 53.4 18.2 44.4"
         "C17.8 40.6 19.4 37.8 22.4 37.8Z")


def mark_paths(fingers: int) -> str:
    lines = []
    for i, (up, down, base) in enumerate(_FINGERS):
        tip = up if fingers > i else down
        lines.append(f"M{base[0]:g} {base[1]:g}L{tip[0]:g} {tip[1]:g}")
    return (f'<path d="{"".join(lines)}" fill="none" stroke="currentColor" stroke-width="8.4" stroke-linecap="round"/>'
            f'<path d="{_PALM}" fill="currentColor"/>')


def _marks() -> str:
    return "\n".join(f'    <symbol id="lp-hand-{n}" viewBox="0 0 64 64">{mark_paths(n)}</symbol>' for n in range(6))


def sign_name(sign: dict) -> str:
    return ("Número " if sign["category"] == "numeros" else "Letra ") + sign["gloss"]


def _signs() -> tuple[dict, list[dict]]:
    catalog = get_catalog(LANGUAGE)
    by_id = {s["id"]: s for s in catalog["signs"]}
    return catalog, [by_id[i] for i in SIGNS if i in by_id]


def _sign_keys(signs: list[dict]) -> str:
    out = []
    for s in signs:
        checked = " checked" if s["id"] == FIRST_SIGN else ""
        out.append(f'            <label class="lp-key"><input type="radio" name="sign" value="{escape(s["id"])}"{checked}>'
                   f'<span><span class="lp-vh">{escape(sign_name(s).split()[0])} </span>{escape(s["gloss"])}</span></label>')
    return "\n".join(out)


def _sign_cards(signs: list[dict]) -> str:
    out = []
    for s in signs:
        hidden = "" if s["id"] == FIRST_SIGN else " data-off"
        out.append(f'          <article class="lp-card" data-sign="{escape(s["id"])}"{hidden}><h3 class="lp-h3">{escape(sign_name(s))}</h3>'
                   f'<p>{escape(s["description"])}</p><p class="lp-hint"><strong>Pista:</strong> {escape(s["hint"])}</p></article>')
    return "\n".join(out)


def _notice(signs: list[dict], total: int) -> str:
    if signs and all(s.get("validated") for s in signs):
        return f"Señas del catálogo de LSEC, validadas por un intérprete. El catálogo completo tiene {total}."
    return ("<strong>Contenido en borrador:</strong> ningún intérprete ha validado todavía estas señas. "
            f"El catálogo tiene {total}; aquí están {len(signs)} de las que mejor reconoce la app.")


class _Questions(HTMLParser):
    """Questions and answers of the `<details class="lp-qa">` blocks, as plain text."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.items: list[list[str]] = []
        self._part: int | None = None
        self._inside = False

    def handle_starttag(self, tag, attrs):
        if tag == "details" and "lp-qa" in (dict(attrs).get("class") or ""):
            self._inside = True
            self.items.append(["", ""])
        elif self._inside and tag in ("summary", "p"):
            self._part = 0 if tag == "summary" else 1

    def handle_endtag(self, tag):
        if tag == "details":
            self._inside = False
        elif tag in ("summary", "p"):
            self._part = None

    def handle_data(self, data):
        if self._inside and self._part is not None:
            self.items[-1][self._part] += data


def questions(html: str) -> list[tuple[str, str]]:
    parser = _Questions()
    parser.feed(html)
    return [(" ".join(q.split()), " ".join(a.split())) for q, a in parser.items]


def json_ld(html: str, settings: Settings, version: str) -> dict:
    base = settings.public_base_url
    authors = [{"@type": "Person", "name": "Daniel Banegas"}, {"@type": "Organization", "name": "DUOTICS"}]
    project = {"@type": "Organization", "@id": f"{base}/#organizacion", "name": settings.site_publisher or "HandsOnEdu",
               "url": settings.site_publisher_url or f"{base}/", "logo": f"{base}/static/landing/img/icon-512.png"}
    if settings.source_url and not settings.site_publisher:
        project["sameAs"] = [settings.source_url]
    return {"@context": "https://schema.org", "@graph": [
        project,
        {"@type": "WebSite", "@id": f"{base}/#web", "url": f"{base}/", "name": "HandsOnEdu", "alternateName": "Todas las manos cuentan",
         "inLanguage": "es", "publisher": {"@id": f"{base}/#organizacion"}},
        {"@type": "SoftwareApplication", "@id": f"{base}/#app", "name": "HandsOnEdu", "url": f"{base}/",
         "description": "Plataforma educativa web que reconoce las manos con la cámara para aprender lengua de señas y participar en clase. "
                        "El video no sale del equipo sin permiso de la persona.",
         "applicationCategory": "EducationalApplication", "applicationSubCategory": "Lengua de señas y educación inclusiva",
         "operatingSystem": "Web", "browserRequirements": "Requiere cámara y un navegador actualizado (Chrome, Edge o Firefox)",
         "softwareVersion": version, "inLanguage": "es", "isAccessibleForFree": True,
         "license": "https://opensource.org/license/mit", "image": f"{base}/static/landing/img/og.jpg",
         "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
         "audience": {"@type": "EducationalAudience", "educationalRole": ["student", "teacher"]},
         "featureList": ["Curso de Lengua de Señas Ecuatoriana (LSEC) con corrección en vivo",
                         "Reconocimiento de manos en el navegador, 21 puntos por mano",
                         "Actividades con gestos: responder, dibujar, tocar música y pasar lista",
                         "Integración con Moodle por LTI 1.3 y envío de notas"],
         "author": authors, "publisher": {"@id": f"{base}/#organizacion"}},
        {"@type": "FAQPage", "@id": f"{base}/#preguntas", "inLanguage": "es", "mainEntity": [
            {"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in questions(html)]},
    ]}


def fill(html: str, settings: Settings, version: str) -> str:
    catalog, signs = _signs()
    total = len(catalog["signs"])
    values = {
        "base_url": escape(settings.public_base_url), "source_url": escape(settings.source_url), "version": escape(version),
        "sign_keys": _sign_keys(signs), "sign_cards": _sign_cards(signs), "sign_first": FIRST_SIGN,
        "sign_notice": _notice(signs, total), "sign_total": str(total),
        "sign_ready": str(sum(1 for s in catalog["signs"] if s.get("handshape"))), "marks": _marks(),
    }
    for key, value in values.items():
        html = html.replace("{{" + key + "}}", value)
    # "<" escaped so that no text can close the <script> element.
    data = json.dumps(json_ld(html, settings, version), ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    return html.replace("{{json_ld}}", data)


@lru_cache(maxsize=4)
def _render(_stamp: int, settings: Settings, version: str) -> bytes:
    return fill(INDEX.read_text(encoding="utf-8"), settings, version).encode("utf-8")


def render(settings: Settings, version: str) -> bytes:
    """The page's bytes; read again only when the file changes (development)."""
    return _render(INDEX.stat().st_mtime_ns, settings, version)


def robots_txt(settings: Settings) -> str:
    base = settings.public_base_url
    return "\n".join([
        "# HandsOnEdu", "User-agent: *",
        "Allow: /", "Allow: /lti/setup",
        *(f"Disallow: {p}" for p in ("/api/", "/ws/", "/lti/", "/panel", "/validacion", "/models/", "/vendor/")), "", f"Sitemap: {base}/sitemap.xml", ""])


def sitemap_xml(settings: Settings) -> str:
    base = escape(settings.public_base_url)
    urls = "".join(f"  <url><loc>{base}{path}</loc></url>\n" for path in PUBLIC_PAGES)
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
            f"{urls}</urlset>\n")


def llms_txt(settings: Settings, version: str) -> str:
    base = settings.public_base_url
    catalog, _ = _signs()
    ready = sum(1 for s in catalog["signs"] if s.get("handshape"))
    faq = "\n\n".join(f"### {q}\n\n{a}" for q, a in questions(render(settings, version).decode("utf-8")))
    return f"""# HandsOnEdu

> Plataforma educativa web, gratuita y de código abierto (MIT), que reconoce las manos con la cámara para aprender lengua de señas y participar en clase. El video no sale del equipo de la persona sin su permiso.

- Versión: {version}
- Idioma: español
- Reconocimiento: en el navegador, con MediaPipe (21 puntos por mano). Hoy reconoce manos; la cara y el cuerpo son el paso siguiente.
- Contenido: Lengua de Señas Ecuatoriana (LSEC), {len(catalog["signs"])} señas, {ready} reconocibles sin grabaciones. Es un borrador: ningún intérprete lo ha validado todavía.
- Autoría: Daniel Banegas y DUOTICS

## Para aprender y participar

- [Aula de Señas]({base}/aula): curso de LSEC por unidades, con corrección en vivo, evaluaciones, repaso y deletreo
- [GestiEdu]({base}/gestiedu): responder preguntas de inicial y primaria levantando los dedos
- [VirtualPainter]({base}/virtualpainter): dibujar en el aire con el índice
- [AirPiano]({base}/airpiano): piano sin teclas, una nota por dedo
- [MotivaSign]({base}/motivasign): práctica y retos de gestos

## Para docentes e instituciones

- [Conectar con Moodle]({base}/lti/setup): integración LTI 1.3 con envío de notas
- [Panel docente]({base}/panel): progreso del curso
- [AttendEye]({base}/attendeye): asistencia con la mano levantada
- [Estudio de Señas]({base}/signstudio): grabar señas de referencia y probar cómo se reconocen
- [Validación con intérprete]({base}/validacion): revisión de cada seña antes de usarla en un curso
- [Diagnóstico del equipo]({base}/diagnostico): cámara y velocidad de cada computadora
- [Privacidad]({base}/privacidad): qué datos se guardan y cómo borrarlos

## Para desarrollar

- [Testing Lab]({base}/testing): banco de pruebas de detección de manos, dedos y gestos
- [API Docs]({base}/docs): servicios del servidor, en OpenAPI
- [Código y guía de instalación]({settings.source_url}): repositorio con licencia MIT

## Preguntas frecuentes

{faq}
"""
