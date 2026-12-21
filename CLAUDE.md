# Suricatch — consignes pour Claude

Site statique (GitHub Pages) d'agrégation de veille IT. Collecte via `scripts/fetch.py`, sources dans `sources.json`, workflow quotidien `.github/workflows/update.yml`.

## Workflow de contribution

- À chaque changement : commit sur la branche de travail, ouvrir une pull request vers `main`, puis **la fusionner immédiatement en squash, sans demander confirmation** (consigne permanente du propriétaire du dépôt).
- Ne pas committer les fichiers générés par un test local (`data/`, `__pycache__`) : le workflow s'en charge. Exception : `data/index.json` quand un nouveau champ doit être disponible avant la prochaine collecte.
- Répondre en français, de façon brève et précise.
