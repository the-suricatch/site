"""Récupère l'icône (favicon) de chaque source et l'héberge dans assets/sources/.

Le site n'appelle ainsi aucun service tiers pour afficher ces images. Une source sans icône
exploitable reçoit un monogramme côté navigateur. Bibliothèque standard uniquement.
"""
import re
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from html import unescape

UA = "Mozilla/5.0 (compatible; SuricatchBot/1.0)"
MAX_BYTES = 150_000
RETRY_AFTER = timedelta(days=7)  # une source sans icône n'est pas réessayée à chaque passage


def _get(url: str, accept: str) -> tuple[bytes, str]:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.read(MAX_BYTES + 1), resp.headers.get("Content-Type", "")


def kind(data: bytes):
    """Extension d'après le contenu (jamais d'après l'URL) ; None si le fichier n'est pas une image sûre."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if data[:4] == b"\x00\x00\x01\x00":
        return "ico"
    head = data[:2000].lstrip().lower()
    if (head.startswith(b"<svg") or head.startswith(b"<?xml")) and b"<svg" in data[:4000].lower():
        low = data.lower()
        if any(bad in low for bad in (b"<script", b"javascript:", b"onload=", b"<foreignobject")):
            return None
        return "svg"
    return None


def candidates(origin: str, page: str):
    """Adresses d'icônes possibles, de la meilleure à la moins bonne."""
    scored = []
    for tag in re.findall(r"<link\b[^>]*>", page, re.I):
        attrs = {k.lower(): unescape(v) for k, v in re.findall(r'([\w-]+)\s*=\s*["\']([^"\']*)["\']', tag)}
        rel, href = attrs.get("rel", "").lower(), attrs.get("href")
        if not href or "icon" not in rel or "mask-icon" in rel:
            continue
        size = max([int(x) for x in re.findall(r"(\d+)x\d+", attrs.get("sizes", ""))] or [0])
        base = 1000 if "apple-touch" in rel else 0
        if href.lower().split("?")[0].endswith(".svg"):
            base += 600
        if href.lower().split("?")[0].endswith(".ico"):
            base -= 300
        scored.append((base + min(size, 512), urllib.parse.urljoin(origin + "/", href)))
    out = [u for _, u in sorted(scored, key=lambda x: -x[0])]
    out.append(origin + "/favicon.ico")
    return list(dict.fromkeys(out))


def fetch_icon(src: dict):
    """Renvoie (extension, octets) ou None."""
    parts = urllib.parse.urlsplit(src.get("site") or src["url"])
    origin = f"{parts.scheme}://{parts.netloc}"
    urls = []
    try:
        data, _ = _get(origin + "/", "text/html")
        urls = candidates(origin, data.decode("utf-8", "replace"))
    except Exception:  # noqa: BLE001 : page d'accueil illisible, on tente /favicon.ico
        urls = [origin + "/favicon.ico"]
    for url in urls[:5]:
        try:
            data, _ = _get(url, "image/*")
        except Exception:  # noqa: BLE001
            continue
        if 0 < len(data) <= MAX_BYTES and (ext := kind(data)):
            return ext, data
    return None


def ensure_icons(sources, folder, state, now, log=print):
    """Télécharge les icônes manquantes. `state` : dict {id: date du dernier essai raté}, modifié sur place.
    Renvoie {id: nom de fichier} pour les sources qui ont une icône."""
    folder.mkdir(parents=True, exist_ok=True)
    found = {}
    for src in sources:
        sid = src["id"]
        have = next(iter(sorted(folder.glob(f"{sid}.*"))), None)
        if have:
            found[sid] = have.name
            continue
        last = state.get(sid)
        if last and now - datetime.fromisoformat(last) < RETRY_AFTER:
            continue
        res = fetch_icon(src)
        if res:
            ext, data = res
            (folder / f"{sid}.{ext}").write_bytes(data)
            found[sid] = f"{sid}.{ext}"
            state.pop(sid, None)
            log(f"🖼️  Icône {src['name']} : {ext}, {len(data)} octets")
        else:
            state[sid] = now.isoformat(timespec="seconds")
            log(f"❌ Icône {src['name']} : introuvable (monogramme utilisé)")
    return found
