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
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import enrich  # noqa: E402
import icons  # noqa: E402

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


LI_END_RE = re.compile(r"</li\s*>", re.I)


def clean_text(raw: str, max_chars: int) -> str:
    text = LI_END_RE.sub(" · ", raw or "")  # les listes HTML restent lisibles : « Nom · Adresse · IBAN »
    text = TAG_RE.sub(" ", text)
    text = html.unescape(text)
    text = SPACE_RE.sub(" ", text).strip()
    text = WP_FOOTER_RE.sub("", text).strip().rstrip("·").strip()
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


LEAK_STATUS = {"confirmed": "🟢", "claimed": "🟠", "untrusted": "🔴"}


def parse_bonjourlafuite(page: bytes):
    """Lit la page de Bonjour la fuite (le flux RSS ne contient que 10 entrées, la page tout l'historique).

    Chaque fuite est un bloc « timeline-entry » portant data-title, data-date et data-status.
    Les liens reprennent le format du flux RSS (…/#Nom-AAAA-MM-JJ) : mêmes identifiants d'articles.
    """
    text = page.decode("utf-8", "replace")
    items = []
    for block in text.split('<div\n          class="timeline-entry')[1:] or re.split(r'<div\s+class="timeline-entry', text)[1:]:
        title = re.search(r'data-title="([^"]*)"', block)
        day = re.search(r'data-date="(\d{4}-\d{2}-\d{2})"', block)
        if not title or not day:
            continue
        name = html.unescape(title.group(1)).strip()
        status = (re.search(r'data-status="([^"]*)"', block) or [None, ""])[1]
        tags = [html.unescape(t).strip() for t in re.findall(r'leak-data-tag">(.*?)</span>', block, re.S)]
        items.append({
            "title": f"{LEAK_STATUS.get(status, '🟢')} {name}",
            "link": f"https://bonjourlafuite.eu.org/#{urllib.parse.quote(name, safe="!'()*~")}-{day.group(1)}",
            "author": "",
            "date": datetime.strptime(day.group(1), "%Y-%m-%d").replace(tzinfo=timezone.utc),
            "summary": "".join(f"<li>{html.escape(t)}</li>" for t in tags),
            "tags": [], "image": None,
        })
    return items


ALERT_REF = re.compile(r"CERTFR-\d{4}-ALE-\d+")


def open_alerts(url: str) -> dict:
    """Lit la page des alertes du CERT-FR et renvoie {référence: True si « Alerte en cours »}."""
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        page = resp.read().decode("utf-8", "replace")
    status = {}
    for block in page.split('<div class="alert-item">')[1:]:
        ref = ALERT_REF.search(block)
        badge = re.search(r'alert-item__badge[^>]*>(.*?)</p>', block, re.S)
        if ref and badge:
            status[ref.group(0)] = "en cours" in re.sub(r"<[^>]+>", "", badge.group(1)).lower()
    return status


VOLATILE = {"updated", "checked", "last_success"}  # horodatages qui changent à chaque passage


def _stable(obj):
    if isinstance(obj, dict):
        return {k: _stable(v) for k, v in obj.items() if k not in VOLATILE}
    if isinstance(obj, list):
        return [_stable(v) for v in obj]
    return obj


def write_json(path: Path, obj) -> None:
    """Écrit le JSON, sauf si seul un horodatage change : évite un commit à chaque collecte horaire."""
    if path.exists():
        try:
            if _stable(json.loads(path.read_text(encoding="utf-8"))) == _stable(obj):
                return
        except (OSError, json.JSONDecodeError):
            pass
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
        if f.name in ("index.json", "cve-meta.json", "health.json"):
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

    # Santé des sources : on reprend l'historique du passage précédent
    stamp = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        prev_health = {h["id"]: h for h in json.loads((DATA / "health.json").read_text(encoding="utf-8")).get("sources", [])}
    except (OSError, json.JSONDecodeError, KeyError):
        prev_health = {}
    health = []

    # Alertes « en cours » : l'état (en cours / clôturée) n'est pas dans le flux RSS, on lit la page du CERT-FR.
    # Une alerte non clôturée échappe à la rétention : elle est conservée (ou ajoutée) même si elle dépasse le délai.
    alert_status = {}
    for src in cfg["sources"]:
        if not src.get("alert_status_url"):
            continue
        try:
            alert_status[src["id"]] = open_alerts(src["alert_status_url"])
            if not alert_status[src["id"]]:
                raise ValueError("aucune alerte reconnue dans la page")
            n_open = sum(alert_status[src["id"]].values())
            print(f"✅ État des alertes {src['name']} : {n_open} en cours sur {len(alert_status[src['id']])} listées")
        except Exception as exc:  # noqa: BLE001 : on garde l'état précédent (champ alert_open déjà stocké)
            alert_status.pop(src["id"], None)
            print(f"❌ État des alertes {src['name']} : {str(exc)[:120]}", file=sys.stderr)
    for a in existing.values():
        status = alert_status.get(a["source"])
        m = ALERT_REF.search(a["url"]) if status is not None else None
        if m:
            a["alert_open"] = status.get(m.group(0), False)

    def is_open_alert(src_id, link):
        m = ALERT_REF.search(link or "")
        return bool(m and alert_status.get(src_id, {}).get(m.group(0)))

    errors, added = [], 0
    for src in cfg["sources"]:
        prev = prev_health.get(src["id"], {})
        h = {"id": src["id"], "name": src["name"], "url": src["url"], "checked": stamp,
             "stale_days": src.get("stale_days", 14)}
        try:
            raw_items = (parse_bonjourlafuite if src.get("type") == "bonjourlafuite" else parse_feed)(fetch(src["url"]))
        except Exception as exc:  # noqa: BLE001 - une source KO ne doit pas tout bloquer
            errors.append(f"{src['name']}: {exc}")
            print(f"❌ {src['name']} : {exc}", file=sys.stderr)
            health.append({**h, "ok": False, "entries": 0, "error": str(exc)[:200],
                           "failures": prev.get("failures", 0) + 1,
                           "last_success": prev.get("last_success"), "newest": prev.get("newest")})
            continue
        dates = [it["date"] for it in raw_items if it["date"]]
        health.append({**h, "ok": True, "entries": len(raw_items), "error": None, "failures": 0,
                       "last_success": stamp,
                       "newest": max(dates).strftime("%Y-%m-%dT%H:%M:%SZ") if dates else prev.get("newest")})
        for it in raw_items:
            if not it["link"] or not it["title"] or not it["date"]:
                continue
            if it["date"] < cutoff and not is_open_alert(src["id"], it["link"]):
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
            if src["id"] in alert_status and ALERT_REF.search(it["link"]):
                existing[art_id]["alert_open"] = is_open_alert(src["id"], it["link"])
            cves = enrich.extract_cves(it["title"], it["summary"])
            if cves:
                existing[art_id]["cves"] = cves
            added += 1
        print(f"✅ {src['name']} : {len(raw_items)} entrées lues")

    kept = [a for a in existing.values() if parse_date(a["published"]) >= cutoff or a.get("alert_open") is True]
    kept.sort(key=lambda a: a["published"], reverse=True)
    dropped = len(existing) - len(kept)

    DATA.mkdir(parents=True, exist_ok=True)

    # CVE : repérage dans les articles, enrichissement (KEV / EPSS / CVSS) et regroupement des doublons
    for a in kept:
        found = sorted(set(a.get("cves", [])) | set(enrich.extract_cves(a["title"], a["summary"])))
        if found:
            a["cves"] = found
        else:
            a.pop("cves", None)
    try:
        old_meta = json.loads((DATA / "cve-meta.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        old_meta = {}
    all_cves = sorted({c for a in kept for c in a.get("cves", [])})
    meta = enrich.enrich(all_cves, old_meta, now)
    write_json(DATA / "cve-meta.json", meta)
    enrich.group_articles(kept)

    # État des sources (page status.html)
    for h in health:
        age = (now - parse_date(h["newest"])).days if h.get("newest") else None
        h["status"] = "error" if not h["ok"] else ("stale" if age is None or age > h["stale_days"] else "ok")
    write_json(DATA / "health.json", {"updated": stamp, "problems": sum(1 for h in health if h["status"] != "ok"),
                                      "sources": health})

    counts = {}
    for cat in cfg["categories"]:
        arts = [a for a in kept if a["category"] == cat["id"]]
        counts[cat["id"]] = len(arts)
        write_json(DATA / f"{cat['id']}.json", {"category": cat["id"], "updated": stamp, "articles": arts})
    # Icônes des sources (hébergées dans assets/sources/)
    try:
        icon_state = json.loads((DATA / "icons.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        icon_state = {}
    try:
        icon_files = icons.ensure_icons(cfg["sources"], ROOT / "assets" / "sources", icon_state, now)
    except Exception as exc:  # noqa: BLE001 : les icônes ne doivent jamais bloquer la collecte
        print(f"❌ Icônes : {str(exc)[:120]}", file=sys.stderr)
        icon_files = {}
    write_json(DATA / "icons.json", icon_state)
    # Fichier d'index : ce que le site lit en premier
    write_json(DATA / "index.json", {
        "updated": stamp,
        "retention_days": cfg.get("retention_days", 30),
        "categories": [{"id": c["id"], "label": c["label"], "count": counts[c["id"]]} for c in cfg["categories"]],
        "sources": [{"id": s["id"], "name": s["name"], **({"hide_in_all": True} if s.get("hide_in_all") else {}), **({"alert": True} if s.get("alert") else {}), **({"lang": s["lang"]} if s.get("lang") else {}), **({"icon": "assets/sources/" + icon_files[s["id"]]} if s["id"] in icon_files else {})} for s in cfg["sources"]],
    })
    print(f"→ {added} ajoutés, {dropped} purgés, {len(kept)} au total")
    # Échec seulement si TOUTES les sources sont en erreur
    return 1 if errors and len(errors) == len(cfg["sources"]) else 0




if __name__ == "__main__":
    sys.exit(main())
