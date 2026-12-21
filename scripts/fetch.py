#!/usr/bin/env python3
"""Collecte les flux RSS/Atom listés dans sources.json et met à jour data/*.json.

- Aucune dépendance externe (bibliothèque standard uniquement).
- Dédoublonnage par lien, rétention configurable (30 jours par défaut).
- Une source en erreur n'empêche pas les autres d'être traitées.
"""
import hashlib
import html
import json
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "sources.json"
DATA = ROOT / "data"
UA = "Mozilla/5.0 (compatible; SuricatchBot/1.0)"

NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "dc": "http://purl.org/dc/elements/1.1/",
    "content": "http://purl.org/rss/1.0/modules/content/",
    "media": "http://search.yahoo.com/mrss/",
}

CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
BARE_AMP_RE = re.compile(r"&(?!(?:[A-Za-z]+|#\d+|#x[0-9A-Fa-f]+);)")
TAG_RE = re.compile(r"<[^>]+>")
SPACE_RE = re.compile(r"\s+")
# Pied de page ajouté par WordPress : « Le post X a été publié sur Y. »
WP_FOOTER_RE = re.compile(r"\s*(Le post|The post|L['’]article)\b.*$", re.I)


def clean_text(raw: str, max_chars: int) -> str:
    text = TAG_RE.sub(" ", raw or "")
    text = html.unescape(text)
    text = SPACE_RE.sub(" ", text).strip()
    text = WP_FOOTER_RE.sub("", text).strip()
    if len(text) > max_chars:
        cut = text[:max_chars].rsplit(" ", 1)[0].rstrip(" ,;:.-–—")
        text = cut + "…"
    return text


def parse_date(value: str):
    if not value:
        return None
    value = value.strip()
    try:
        dt = parsedate_to_datetime(value)
    except (TypeError, ValueError):
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def text_of(el, path, ns=NS):
    found = el.find(path, ns)
    return (found.text or "").strip() if found is not None and found.text else ""


def extract_image(el):
    for path in ("media:content", "media:thumbnail", "enclosure"):
        node = el.find(path, NS)
        if node is not None and node.get("url") and "image" in (node.get("type") or "image"):
            return node.get("url")
    return ""


def parse_feed(xml_bytes: bytes):
    """Retourne une liste de dicts bruts (title, link, author, date, summary, tags)."""
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError:
        # Flux mal formé (caractères de contrôle, « & » non échappé) : on nettoie et on réessaye
        text = xml_bytes.decode("utf-8", errors="replace")
        text = CTRL_RE.sub("", text)
        text = BARE_AMP_RE.sub("&amp;", text)
        root = ET.fromstring(text.encode("utf-8"))
    items = []
    if root.tag.endswith("feed"):  # Atom
        for e in root.findall("atom:entry", NS):
            link = ""
            for l in e.findall("atom:link", NS):
                if l.get("rel", "alternate") == "alternate":
                    link = l.get("href", "")
                    break
            items.append({
                "title": text_of(e, "atom:title"),
                "link": link,
                "author": text_of(e, "atom:author/atom:name"),
                "date": parse_date(text_of(e, "atom:published") or text_of(e, "atom:updated")),
                "summary": text_of(e, "atom:summary") or text_of(e, "atom:content"),
                "tags": [c.get("term", "") for c in e.findall("atom:category", NS)],
                "image": extract_image(e),
            })
    else:  # RSS 2.0
        for e in root.iter("item"):
            items.append({
                "title": text_of(e, "title"),
                "link": text_of(e, "link"),
                "author": text_of(e, "dc:creator") or text_of(e, "author"),
                "date": parse_date(text_of(e, "pubDate") or text_of(e, "dc:date")),
                "summary": text_of(e, "description") or text_of(e, "content:encoded"),
                "tags": [(c.text or "").strip() for c in e.findall("category")],
                "image": extract_image(e),
            })
    return items


def build_matchers(categories):
    matchers = []
    for cat in categories:
        kws = cat.get("keywords", [])
        if kws:
            pattern = r"(?<!\w)(?:" + "|".join(re.escape(k.lower()) for k in kws) + r")(?!\w)"
            matchers.append((cat["id"], re.compile(pattern)))
    return matchers


def categorize(item, matchers, default):
    haystack = " ".join([item["title"], " ".join(item["tags"])]).lower()
    best, best_score = default, 0
    for cat_id, rx in matchers:
        score = len(rx.findall(haystack))
        if score > best_score:  # à égalité, l'ordre de sources.json fait foi
            best, best_score = cat_id, score
    return best


def fetch(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/rss+xml, application/atom+xml, application/xml, text/xml"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.read()


def write_json(path: Path, obj) -> None:
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def main() -> int:
    cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    retention = timedelta(days=cfg.get("retention_days", 30))
    max_chars = cfg.get("summary_max_chars", 240)
    now = datetime.now(timezone.utc)
    cutoff = now - retention
    matchers = build_matchers(cfg["categories"])
    valid_cats = {c["id"] for c in cfg["categories"]}

    existing = {}
    for f in DATA.glob("*.json"):
        if f.name == "index.json":
            continue
        try:
            for a in json.loads(f.read_text(encoding="utf-8")).get("articles", []):
                existing[a["id"]] = a
        except (json.JSONDecodeError, KeyError):
            print(f"⚠️  {f.name} illisible, ignoré", file=sys.stderr)

    # Supprime les articles dont la source a été retirée de sources.json
    known = {s["id"] for s in cfg["sources"]}
    existing = {k: a for k, a in existing.items() if a["source"] in known}

    # Reclasse les articles déjà stockés (catégories ou mots-clés modifiés dans sources.json)
    defaults = {s["id"]: s.get("default_category", "autre") for s in cfg["sources"]}
    forced = {s["id"]: s["force_category"] for s in cfg["sources"] if s.get("force_category")}
    for a in existing.values():
        cat = forced.get(a["source"]) or categorize({"title": a["title"], "tags": []}, matchers, defaults.get(a["source"], "autre"))
        a["category"] = cat if cat in valid_cats else "autre"

    errors, added = [], 0
    for src in cfg["sources"]:
        try:
            raw_items = parse_feed(fetch(src["url"]))
        except Exception as exc:  # noqa: BLE001 - une source KO ne doit pas tout bloquer
            errors.append(f"{src['name']}: {exc}")
            print(f"❌ {src['name']} : {exc}", file=sys.stderr)
            continue
        for it in raw_items:
            if not it["link"] or not it["title"] or not it["date"] or it["date"] < cutoff:
                continue
            art_id = hashlib.sha1(it["link"].encode()).hexdigest()[:12]
            if art_id in existing:
                continue
            cat = src.get("force_category") or categorize(it, matchers, src.get("default_category", "autre"))
            if cat not in valid_cats:
                cat = "autre"
            existing[art_id] = {
                "id": art_id,
                "title": html.unescape(it["title"]),
                "url": it["link"],
                "summary": clean_text(it["summary"], max_chars),
                "author": it["author"],
                "source": src["id"],
                "category": cat,
                "published": it["date"].strftime("%Y-%m-%dT%H:%M:%SZ"),
                "image": it["image"],
            }
            added += 1
        print(f"✅ {src['name']} : {len(raw_items)} entrées lues")

    kept = [a for a in existing.values() if parse_date(a["published"]) >= cutoff]
    kept.sort(key=lambda a: a["published"], reverse=True)
    dropped = len(existing) - len(kept)

    stamp = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    DATA.mkdir(parents=True, exist_ok=True)
    counts = {}
    for cat in cfg["categories"]:
        arts = [a for a in kept if a["category"] == cat["id"]]
        counts[cat["id"]] = len(arts)
        write_json(DATA / f"{cat['id']}.json", {"category": cat["id"], "updated": stamp, "articles": arts})
    # Fichier d'index : ce que le site lit en premier
    write_json(DATA / "index.json", {
        "updated": stamp,
        "retention_days": cfg.get("retention_days", 30),
        "categories": [{"id": c["id"], "label": c["label"], "count": counts[c["id"]]} for c in cfg["categories"]],
        "sources": [{"id": s["id"], "name": s["name"], **({"hide_in_all": True} if s.get("hide_in_all") else {})} for s in cfg["sources"]],
    })
    print(f"→ {added} ajoutés, {dropped} purgés, {len(kept)} au total")
    # Échec seulement si TOUTES les sources sont en erreur
    return 1 if errors and len(errors) == len(cfg["sources"]) else 0




if __name__ == "__main__":
    sys.exit(main())
