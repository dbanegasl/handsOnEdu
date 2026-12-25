"""Landing page and the files for search engines and assistants (REQ-025)."""
from __future__ import annotations

import gzip
import json
import re
import xml.etree.ElementTree as ET
from dataclasses import replace
from pathlib import Path

import pytest

from app import landing
from app.api.pages import PAGES
from app.config import settings
from app.main import APP_VERSION, app
from app.signs.catalog import get_catalog

STATIC = Path(__file__).resolve().parents[1] / "app" / "static"


def ld(html: str) -> dict:
    block = re.search(r'<script type="application/ld\+json">(.*?)</script>', html, re.S)
    return json.loads(block.group(1))


@pytest.fixture
def page(client) -> str:
    r = client.get("/")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/html")
    return r.text


class TestPage:
    def test_no_placeholder_left(self, page):
        assert re.findall(r"\{\{\w+\}\}", page) == []

    def test_one_h1_with_the_message_as_text(self, page):
        h1 = re.findall(r"<h1.*?</h1>", page, re.S)
        assert len(h1) == 1
        assert " ".join(re.sub(r"<[^>]+>", " ", h1[0]).split()) == "Todas las manos cuentan."

    def test_nothing_from_third_parties(self, page):
        resources = re.findall(r'(?:src|srcset)="([^"]+)"', page) + re.findall(r'<link[^>]+rel="(?:stylesheet|preload|icon|apple-touch-icon)"[^>]*href="([^"]+)"', page)
        assert resources
        assert [r for r in resources if not r.startswith("/static/")] == []

    def test_every_local_file_exists(self, page):
        for path in set(re.findall(r'(?:src|srcset|href)="/static/([^"?#]+)', page)):
            assert (STATIC / path).is_file(), path

    def test_every_picture_reserves_its_room(self, page):
        for img in re.findall(r"<(?:img|source)[^>]*>", page):
            assert "width=" in img and "height=" in img, img

    def test_links_lead_to_pages_of_the_app(self, client, page):
        ids = set(re.findall(r'\sid="([^"]+)"', page))
        for href in set(re.findall(r'<a[^>]+href="([^"]+)"', page)):
            if href.startswith("#"):
                assert href[1:] in ids, href
            elif href.startswith("/"):
                assert client.get(href).status_code == 200, href
            else:
                assert href in (settings.source_url, "https://banegas.dev/", "https://duotics.dev/"), href

    def test_scripts_find_their_elements(self, page):
        ids = set(re.findall(r'\sid="([^"]+)"', page))
        for name in ("landing.js", "landing-camera.js"):
            wanted = set(re.findall(r"\$\('([\w-]+)'\)", (STATIC / "js" / name).read_text("utf-8")))
            assert wanted and wanted - ids == set(), name
        for button in re.findall(r"<[^>]+popovertarget=[^>]+>", page):
            target = re.search(r'popovertarget="([^"]+)"', button).group(1)
            assert re.search(rf'<[^>]+id="{target}"[^>]*\spopover[\s>]', page), button

    def test_reloading_keeps_the_place(self):
        # The canvas moves with the window; with scroll anchoring Chromium follows it to the top.
        css = (STATIC / "css/landing.css").read_text(encoding="utf-8")
        assert re.search(r"\nbody \{[^}]*overflow-anchor: none", css)

    def test_does_not_say_that_the_video_never_leaves(self, page):
        # It can, if the person allows it.
        assert "sin que el video salga" not in page
        assert "el video no sale de tu equipo sin tu permiso" in page

    def test_list_of_activities_fades_only_where_it_fits(self):
        """Under the fixed hand there must be room to read: not in low windows, not with large text."""
        css = (STATIC / "css" / "landing.css").read_text("utf-8")
        rules = re.findall(r"^( *)([^\n{}]*\.lp-plays) \{[^}]*mask-image", css, re.M)
        assert rules
        for indent, selector in rules:
            media = css[: css.index(selector)].rsplit("@media", 1)[1].split("{")[0]
            assert indent and "min-height" in media, media
            assert '"130"' in selector and '"150"' in selector, selector

    def test_five_chapters_in_order(self, page):
        assert re.findall(r'data-n="(\d)" data-verb="(\w+)"', page) == [
            ("1", "Ve"), ("2", "Enseña"), ("3", "Juega"), ("4", "Avisa"), ("5", "Cuida")]

    def test_authorship(self, page):
        foot = page[page.index("<footer"):]
        assert re.search(r'href="https://banegas\.dev/"[^>]*>@BanegasDev</a>', foot) and re.search(r'href="https://duotics\.dev/"[^>]*>DUOTICS\.DEV</a>', foot)


class TestSigns:
    def test_come_from_the_catalog(self, page):
        by_id = {s["id"]: s for s in get_catalog("lsec")["signs"]}
        assert set(landing.SIGNS) <= set(by_id)
        assert re.findall(r'name="sign" value="(\w+)"', page) == landing.SIGNS
        assert re.findall(r'name="sign" value="(\w+)" checked', page) == [landing.FIRST_SIGN]
        for i in landing.SIGNS:
            assert landing.escape(by_id[i]["description"]) in page

    def test_have_their_pictures(self):
        for i in landing.SIGNS:
            for view in ("", "-lado", "-detras"):
                assert (STATIC / "landing" / "img" / f"sign-{i}{view}.webp").is_file()

    def test_draft_notice_follows_the_catalog(self):
        assert "borrador" in landing._notice([{"validated": False}, {"validated": True}], 50)
        assert "borrador" not in landing._notice([{"validated": True}], 50)


class TestAddresses:
    """Everything absolute comes from PUBLIC_BASE_URL."""

    other = replace(settings, public_base_url="https://aula.example.edu")

    def test_canonical_and_social_card(self):
        html = landing.render(self.other, "9.9.9").decode()
        assert '<link rel="canonical" href="https://aula.example.edu/">' in html
        assert 'property="og:image" content="https://aula.example.edu/static/landing/img/og.jpg"' in html
        assert "localhost" not in html and "9.9.9" in html

    def test_robots_sitemap_and_llms(self):
        assert "Sitemap: https://aula.example.edu/sitemap.xml" in landing.robots_txt(self.other)
        urls = [e.text for e in ET.fromstring(landing.sitemap_xml(self.other).split("\n", 1)[1]).iter("{http://www.sitemaps.org/schemas/sitemap/0.9}loc")]
        assert urls == ["https://aula.example.edu" + p for p in landing.PUBLIC_PAGES]
        assert set(landing.PUBLIC_PAGES) - {"/"} <= set(PAGES)
        assert "https://aula.example.edu/aula" in landing.llms_txt(self.other, "9.9.9")

    def test_publisher_is_configuration(self):
        own = ld(landing.render(settings, "1").decode())["@graph"][0]
        assert own["name"] == "HandsOnEdu" and own["sameAs"] == [settings.source_url]
        uni = replace(settings, site_publisher="Universidad </script> X", site_publisher_url="https://example.edu/")
        html = landing.render(uni, "1").decode()
        org = ld(html)["@graph"][0]
        assert org["name"] == "Universidad </script> X" and org["url"] == "https://example.edu/"
        assert "Universidad </script>" not in html, "text must not close the <script>"


class TestStructuredData:
    def test_graph(self, page):
        graph = {n["@type"]: n for n in ld(page)["@graph"]}
        assert set(graph) == {"Organization", "WebSite", "SoftwareApplication", "FAQPage"}
        app_node = graph["SoftwareApplication"]
        assert app_node["softwareVersion"] == APP_VERSION and app_node["offers"]["price"] == "0"
        assert [a["name"] for a in app_node["author"]] == ["Daniel Banegas", "DUOTICS"]

    def test_questions_are_the_ones_on_the_page(self, client, page):
        seen = landing.questions(page)
        faq = next(n for n in ld(page)["@graph"] if n["@type"] == "FAQPage")
        assert len(seen) >= 6 and all(q and a for q, a in seen)
        assert [(q["name"], q["acceptedAnswer"]["text"]) for q in faq["mainEntity"]] == seen
        assert all(q in client.get("/llms.txt").text for q, _ in seen)


class TestHttp:
    def test_revalidates_with_an_etag(self, client):
        first = client.get("/")
        assert first.headers["cache-control"] == "no-cache"
        again = client.get("/", headers={"If-None-Match": first.headers["etag"]})
        assert again.status_code == 304 and again.content == b""
        assert client.get("/", headers={"If-None-Match": 'W/"otro"'}).status_code == 200

    @pytest.mark.parametrize("path,kind", [("/robots.txt", "text/plain"), ("/llms.txt", "text/plain"), ("/sitemap.xml", "application/xml"),
                                           ("/favicon.ico", "image/png"), ("/", "text/html")])
    def test_files_for_robots(self, client, path, kind):
        for ask in (client.get, client.head):
            r = ask(path)
            assert r.status_code == 200 and r.headers["content-type"].startswith(kind)

    def test_not_in_the_api_docs(self):
        assert not {"/", "/robots.txt", "/llms.txt"} & set(app.openapi()["paths"])


class TestWeight:
    """What a first visit costs. The scene is loaded later and only where it can run well."""

    def test_budgets(self):
        def size(*names: str) -> int:
            return sum(len(gzip.compress((STATIC / n).read_bytes(), 6)) for n in names)

        first = size("index.html", "css/landing.css", "js/landing.js") + sum(
            (STATIC / "landing" / n).stat().st_size for n in ("fonts/archivo.woff2", "fonts/atkinson-next.woff2", "img/hero.webp", "img/wall.webp", "img/print.webp"))
        scene = size("js/landing-hand.js", "js/landing-scene.js", "js/landing-story.js", "js/ho-hands.js", "landing/hand.bin")
        assert first <= 350 * 1024, f"first load: {first / 1024:.0f} KB"
        assert scene <= 250 * 1024, f"scene: {scene / 1024:.0f} KB"


def test_index_gives_access_to_every_tool(page):
    """«Todas las herramientas»: whoever knows what they come for finds it, and llms.txt says the same."""
    index = re.search(r'<section class="lp-index" id="herramientas".*?</section>', page, re.S).group(0)
    links = re.findall(r'href="([^"]+)"', index)
    assert set(links) == set(PAGES) | {"/lti/setup", "/docs", settings.source_url}
    assert len(links) == len(set(links))
    assert 'href="#herramientas"' in re.search(r'<nav class="lp-nav".*?</nav>', page, re.S).group(0)
    told = landing.llms_txt(settings, APP_VERSION)
    assert [link for link in links if f"({settings.public_base_url}{link})" not in told and f"({link})" not in told] == []
