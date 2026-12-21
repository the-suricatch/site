# Suricatch

Le suricate guette, *catch* attrape la news. Agrégateur d'articles par catégorie (cyber, réseau, systèmes, cloud, IA). Site statique HTML/CSS/JS, hébergé sur GitHub Pages.

## Fonctionnement

- `sources.json` : sources RSS, catégories et mots-clés de classement, durée de rétention.
- `scripts/fetch.py` : lit les flux, classe les articles, dédoublonne, purge au-delà de 30 jours (sauf les alertes CERT-FR « en cours », conservées jusqu'à leur clôture), écrit `data/<catégorie>.json` + `data/index.json`.
- `.github/workflows/update.yml` : exécution toutes les heures, commit automatique du JSON seulement si le contenu a changé.
- `index.html` + `assets/` : l'affichage.

## Enrichissement CVE, doublons et état des sources

- `scripts/enrich.py` repère les identifiants `CVE-AAAA-NNNN` dans les articles et ajoute, dans `data/cve-meta.json` : exploitation active confirmée ([CISA KEV](https://www.cisa.gov/known-exploited-vulnerabilities-catalog)), probabilité d'exploitation ([EPSS](https://www.first.org/epss/)) et score CVSS ([NVD](https://nvd.nist.gov/developers/vulnerabilities)). Le quota NVD sans clé est faible : 60 CVE sont interrogées par passage, le reste suit les jours suivants (résultats mis en cache). Une clé facultative `NVD_API_KEY` (secret du dépôt) accélère le processus.
- Les articles qui parlent du même sujet (même CVE, ou titres quasi identiques) reçoivent un champ `group` et sont regroupés à l'affichage (« Aussi chez… »).
- `data/health.json` (état de chaque flux à chaque collecte) alimente la page `status.html`, liée en bas du site. Option par source : `stale_days` (nombre de jours sans article avant d'être déclarée « inactive », 14 par défaut).

## Ajouter une source

Ajouter un bloc dans `sources.json` :

```json
{ "id": "mon-id", "name": "Nom affiché", "url": "https://exemple.fr/feed/", "default_category": "cyber" }
```

`default_category` s'applique quand aucun mot-clé ne correspond. Les mots-clés par catégorie sont modifiables dans le même fichier.

## Test local

```bash
python3 scripts/fetch.py
python3 -m http.server 8000   # puis http://localhost:8000
```

## Mise en ligne

1. Créer un dépôt GitHub, y pousser ce dossier.
2. Settings → Pages → Source : « Deploy from a branch », branche `main`, dossier `/ (root)`.
3. Settings → Actions → General → Workflow permissions : « Read and write ».
4. Lancer une première fois le workflow depuis l'onglet Actions (« Run workflow »).
