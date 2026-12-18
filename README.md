# Suricatch

Le suricate guette, *catch* attrape la news. Agrégateur d'articles par catégorie (cyber, réseau, systèmes, cloud, IA). Site statique HTML/CSS/JS, hébergé sur GitHub Pages.

## Fonctionnement

- `sources.json` : sources RSS, catégories et mots-clés de classement, durée de rétention.
- `scripts/fetch.py` : lit les flux, classe les articles, dédoublonne, purge au-delà de 30 jours, écrit `data/<catégorie>.json` + `data/index.json`.
- `.github/workflows/update.yml` : exécution quotidienne à 8 h (Paris, heure d'été/hiver gérée), commit automatique du JSON.
- `index.html` + `assets/` : l'affichage.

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
