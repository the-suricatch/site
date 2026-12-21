"""Enrichissement des CVE (CISA KEV, EPSS, NVD) et regroupement des doublons.

- Bibliothèque standard uniquement. Toute panne d'un service externe est ignorée
  (l'article s'affiche simplement sans badge) : la collecte ne doit jamais échouer ici.
- Les métadonnées sont mises en cache dans data/cve-meta.json : NVD n'est interrogé
  que pour les CVE encore inconnues (quota d'environ 5 requêtes / 30 s sans clé).
- Clé NVD facultative : variable d'environnement NVD_API_KEY.
"""
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

CVE_RE = re.compile(r"CVE-\d{4}-\d{4,7}", re.I)
KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json"
EPSS_URL = "https://api.first.org/data/v1/epss?cve="
NVD_URL = "https://services.nvd.nist.gov/rest/json/cves/2.0?cveId="
UA = "Mozilla/5.0 (compatible; SuricatchBot/1.0)"
NVD_RETRY_DAYS = 3


def extract_cves(*texts):
    found = set()
    for t in texts:
        found.update(m.upper() for m in CVE_RE.findall(t or ""))
    return sorted(found)


def http_json(url, headers=None, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def load_kev():
    data = http_json(KEV_URL)
    return {
        v["cveID"].upper(): {
            "kev_added": v.get("dateAdded", ""),
            "ransom": str(v.get("knownRansomwareCampaignUse", "")).lower() == "known",
        }
        for v in data.get("vulnerabilities", [])
    }


def load_epss(cves, chunk=40):
    out = {}
    cves = list(cves)
    for i in range(0, len(cves), chunk):
        part = cves[i:i + chunk]
        data = http_json(EPSS_URL + ",".join(part))
        for row in data.get("data", []):
            try:
                out[row["cve"].upper()] = round(float(row["epss"]), 4)
            except (KeyError, ValueError):
                pass
    return out


def load_nvd(cve, api_key=None):
    """Retourne {'cvss': 9.8, 'sev': 'CRITICAL'} ou None si NVD n'a pas de score."""
    data = http_json(NVD_URL + cve, headers={"apiKey": api_key} if api_key else None)
    vulns = data.get("vulnerabilities") or []
    if not vulns:
        return None
    metrics = vulns[0].get("cve", {}).get("metrics", {})
    for key in ("cvssMetricV40", "cvssMetricV31", "cvssMetricV30", "cvssMetricV2"):
        rows = metrics.get(key)
        if rows:
            d = rows[0].get("cvssData", {})
            score = d.get("baseScore")
            if score is not None:
                sev = d.get("baseSeverity") or rows[0].get("baseSeverity") or ""
                return {"cvss": float(score), "sev": str(sev).upper()}
    return None


def enrich(cves, meta, now, nvd_budget=60, log=print):
    """Met à jour `meta` (dict CVE -> infos) pour l'ensemble `cves` et retourne le nouveau dict."""
    cves = sorted(set(cves))
    meta = {k: v for k, v in meta.items() if k in cves}  # purge des CVE qui ne sont plus affichées
    for c in cves:
        meta.setdefault(c, {})

    # 1) CISA KEV : exploitation active confirmée
    try:
        kev = load_kev()
        for c in cves:
            m = meta[c]
            if c in kev:
                m.update(kev=True, kev_added=kev[c]["kev_added"], ransom=kev[c]["ransom"])
            else:
                for k in ("kev", "kev_added", "ransom"):
                    m.pop(k, None)
        log(f"✅ CISA KEV : {sum(1 for c in cves if meta[c].get('kev'))} CVE exploitées sur {len(cves)}")
    except Exception as exc:  # noqa: BLE001
        log(f"❌ CISA KEV : {exc}")

    # 2) EPSS : probabilité d'exploitation à 30 jours
    try:
        for c, v in load_epss(cves).items():
            if c in meta:
                meta[c]["epss"] = v
        log(f"✅ EPSS : {sum(1 for c in cves if 'epss' in meta[c])} scores")
    except Exception as exc:  # noqa: BLE001
        log(f"❌ EPSS : {exc}")

    # 3) NVD : score CVSS (mis en cache ; quota limité)
    key = os.environ.get("NVD_API_KEY") or None
    pause = 0.7 if key else 6.5
    budget = nvd_budget * (3 if key else 1)
    retry_before = (now - timedelta(days=NVD_RETRY_DAYS)).strftime("%Y-%m-%d")
    todo = [c for c in cves if "cvss" not in meta[c] and meta[c].get("nvd_tried", "") < retry_before]
    todo.sort(reverse=True)  # CVE les plus récentes d'abord
    todo.sort(key=lambda c: not meta[c].get("kev"))  # puis celles exploitées (tri stable)
    todo = todo[:budget]
    done = fails = 0
    for i, c in enumerate(todo):
        if i:
            time.sleep(pause)
        try:
            res = load_nvd(c, key)
            meta[c]["nvd_tried"] = now.strftime("%Y-%m-%d")
            if res:
                meta[c].update(res)
                done += 1
        except urllib.error.HTTPError as exc:
            if exc.code in (403, 429):
                log(f"⚠️  NVD : quota atteint ({exc.code}), on reprend à la prochaine collecte")
                break
            meta[c]["nvd_tried"] = now.strftime("%Y-%m-%d")
        except Exception as exc:  # noqa: BLE001 - délai dépassé, réseau... : on réessaie la CVE suivante
            log(f"❌ NVD {c} : {exc}")
            fails += 1
            if fails >= 3:
                log("⚠️  NVD : 3 échecs de suite, on reprend à la prochaine collecte")
                break
            continue
        fails = 0
    if todo:
        log(f"✅ NVD : {done} score(s) CVSS obtenus ({len(todo)} CVE interrogées)")
    return meta


# ---------- Regroupement des doublons ----------
STOP = set("the and for with des les une pour dans sur par est aux that this from has have are not new via vulnerability vulnerabilities vulnerabilite vulnerabilites multiples multiple security securite avis alerte".split())


def _tokens(title):
    t = unicodedata.normalize("NFD", title or "").encode("ascii", "ignore").decode().lower()
    return {w for w in re.findall(r"[a-z0-9]{3,}", t) if w not in STOP and not w.startswith("cve")}


def group_articles(articles):
    """Pose `group` (identifiant du groupe) sur les articles qui parlent du même sujet.

    Deux articles sont liés s'ils partagent une CVE (articles citant au plus 3 CVE, pour ne pas
    fusionner des bulletins « multiples ») ou si leurs titres sont presque identiques.
    """
    n = len(articles)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i, j):
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[max(ri, rj)] = min(ri, rj)

    by_cve = {}
    for i, a in enumerate(articles):
        cves = a.get("cves") or []
        if 1 <= len(cves) <= 3:
            for c in cves:
                if c in by_cve:
                    union(i, by_cve[c])
                else:
                    by_cve[c] = i
    toks = [_tokens(a["title"]) for a in articles]
    times = [datetime.fromisoformat(a["published"].replace("Z", "+00:00")) for a in articles]
    for i in range(n):
        if len(toks[i]) < 4:
            continue
        for j in range(i + 1, n):
            if articles[i]["source"] == articles[j]["source"] or len(toks[j]) < 4:
                continue
            if abs((times[i] - times[j]).days) > 5:
                continue
            inter = len(toks[i] & toks[j])
            if inter >= 4 and inter / len(toks[i] | toks[j]) >= 0.7:
                union(i, j)

    members = {}
    for i in range(n):
        members.setdefault(find(i), []).append(i)
    for idxs in members.values():
        if len(idxs) >= 2 and len({articles[i]["source"] for i in idxs}) >= 2:
            gid = min(articles[i]["id"] for i in idxs)
            for i in idxs:
                articles[i]["group"] = gid
        else:
            for i in idxs:
                articles[i].pop("group", None)
    return articles
