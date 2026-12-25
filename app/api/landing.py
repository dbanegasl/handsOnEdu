"""Landing page and the files search engines and assistants ask for (REQ-025)."""
import hashlib

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, PlainTextResponse, Response

from app import landing
from app.config import settings
from app.http_cache import REVALIDATE

router = APIRouter(include_in_schema=False)


@router.api_route("/", methods=["GET", "HEAD"])
def index(request: Request):
    # Imported here: app.main imports this module.
    from app.main import APP_VERSION
    body = landing.render(settings, APP_VERSION)
    # Weak on purpose: GZipMiddleware re-encodes the body.
    etag = f'W/"{hashlib.sha1(body).hexdigest()[:24]}"'
    headers = {"ETag": etag, "Cache-Control": REVALIDATE}
    if etag in [t.strip() for t in request.headers.get("if-none-match", "").split(",")]:
        return Response(status_code=304, headers=headers)
    return Response(body, media_type="text/html; charset=utf-8", headers=headers)


@router.api_route("/robots.txt", methods=["GET", "HEAD"])
def robots():
    return PlainTextResponse(landing.robots_txt(settings), headers={"Cache-Control": REVALIDATE})


@router.api_route("/sitemap.xml", methods=["GET", "HEAD"])
def sitemap():
    return Response(landing.sitemap_xml(settings), media_type="application/xml", headers={"Cache-Control": REVALIDATE})


@router.api_route("/llms.txt", methods=["GET", "HEAD"])
def llms():
    from app.main import APP_VERSION
    return PlainTextResponse(landing.llms_txt(settings, APP_VERSION), headers={"Cache-Control": REVALIDATE})


@router.api_route("/favicon.ico", methods=["GET", "HEAD"])
def favicon():
    # Browsers and crawlers ask for it by name on every page of the app.
    return FileResponse(landing.INDEX.parent / "landing" / "img" / "favicon-96.png", media_type="image/png",
                        headers={"Cache-Control": REVALIDATE})
