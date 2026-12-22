(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const list = $("#list"), segs = $("#segments"), q = $("#q"), bar = $("#bar");
  const state = { data: null, cat: "all", query: "" };

  // ---------- Sources favorites (enregistrées dans le navigateur) ----------
  // On mémorise les sources MASQUÉES : une nouvelle source ajoutée plus tard apparaît donc par défaut.
  const HIDDEN_KEY = "hidden-sources";
  const hidden = new Set((() => { try { return JSON.parse(localStorage.getItem(HIDDEN_KEY)) || []; } catch { return []; } })());
  const saveHidden = () => localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));

  // ---------- Filtres : période et mots-clés (enregistrés dans le navigateur) ----------
  const FILTERS_KEY = "filters";
  const filters = Object.assign({ period: "all", from: "", to: "", keywords: [], mode: "any", alerts: false, lang: "all", unread: false },
    (() => { try { return JSON.parse(localStorage.getItem(FILTERS_KEY)) || {}; } catch { return {}; } })());
  if (!Array.isArray(filters.keywords)) filters.keywords = [];
  const saveFilters = () => localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  function inPeriod(iso) {
    const t = new Date(iso).getTime(), now = new Date();
    switch (filters.period) {
      case "today": return t >= startOfDay(now).getTime();
      case "7": return t >= now.getTime() - 7 * 864e5;
      case "30": return t >= now.getTime() - 30 * 864e5;
      case "custom": {
        if (filters.from && t < new Date(filters.from + "T00:00:00").getTime()) return false;
        if (filters.to && t > new Date(filters.to + "T23:59:59.999").getTime()) return false;
        return true;
      }
      default: return true;
    }
  }
  function matchesKeywords(a) {
    if (!filters.keywords.length) return true;
    const hay = norm(`${a.title} ${a.summary} ${a.author} ${srcNameOf(a.source)}`);
    const test = (k) => hay.includes(norm(k));
    return filters.mode === "all" ? filters.keywords.every(test) : filters.keywords.some(test);
  }
  const srcNameOf = (id) => (state.data.sources.find((s) => s.id === id) || {}).name || id;
  // ---------- Lu / non lu (enregistré dans le navigateur) ----------
  const READ_KEY = "read-articles";
  const read = new Set((() => { try { return JSON.parse(localStorage.getItem(READ_KEY)) || []; } catch { return []; } })());
  const saveRead = () => localStorage.setItem(READ_KEY, JSON.stringify([...read]));
  const idsOf = (a) => [a.id, ...(a.also || []).map((o) => o.id)];
  const isRead = (a) => idsOf(a).every((id) => read.has(id));
  const langOf = (id) => ((state.data.sources.find((s) => s.id === id)) || {}).lang || "";
  // Alerte « en cours » : article d'une source marquée « alert » (CERT-FR · Alertes) que le CERT-FR n'a pas encore clôturée
  // (champ alert_open posé par la collecte ; à défaut, publié il y a moins de 7 jours)
  const ALERT_FALLBACK_DAYS = 7;
  const alertSources = () => new Set(state.data.sources.filter((x) => x.alert).map((x) => x.id));
  const isAlert = (a, set = alertSources()) => set.has(a.source) &&
    (a.alert_open !== undefined ? a.alert_open : Date.now() - new Date(a.published) < ALERT_FALLBACK_DAYS * 864e5);
  const isExploited = (a) => (a.cves || []).some((id) => ((state.data.cve || {})[id] || {}).kev);
  const visibleArticles = () => { const alertSet = alertSources(); return state.data.articles.filter((a) =>
    !hidden.has(a.source) && inPeriod(a.published) && matchesKeywords(a) && (!filters.alerts || isAlert(a, alertSet))
    && (filters.lang === "all" || langOf(a.source) === filters.lang) && (!filters.unread || !read.has(a.id))); };

  // ---------- Thème (clair / sombre / auto) ----------
  const root = document.documentElement;
  const themeBtn = $("#theme");
  const ICONS = {
    light: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    dark: '<svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>',
  };
  const systemDark = () => matchMedia("(prefers-color-scheme: dark)").matches;
  const currentTheme = () => root.dataset.theme || (systemDark() ? "dark" : "light");
  function applyTheme(t) {
    if (t) root.dataset.theme = t;
    themeBtn.innerHTML = currentTheme() === "dark" ? ICONS.dark : ICONS.light;
  }
  themeBtn.addEventListener("click", () => {
    const next = currentTheme() === "dark" ? "light" : "dark";
    localStorage.setItem("theme", next);
    applyTheme(next);
  });
  applyTheme(localStorage.getItem("theme"));

  // ---------- Utilitaires ----------
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const rtf = new Intl.RelativeTimeFormat("fr", { numeric: "auto" });

  function relTime(iso) {
    const mins = Math.round((new Date(iso) - Date.now()) / 60000);
    if (Math.abs(mins) < 60) return rtf.format(mins, "minute");
    if (Math.abs(mins) < 1440) return rtf.format(Math.round(mins / 60), "hour");
    return rtf.format(Math.round(mins / 1440), "day");
  }
  const isToday = (iso) => new Date(iso).toDateString() === new Date().toDateString();
  function dayLabel(iso) {
    const d = new Date(iso), today = new Date();
    const diff = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 864e5);
    if (diff === 0) return "Aujourd’hui";
    if (diff === 1) return "Hier";
    const s = d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function highlight(text, query) {
    const safe = esc(text);
    if (!query) return safe;
    const terms = norm(query).split(/\s+/).filter(Boolean);
    const plain = norm(text); // même longueur que text pour les caractères courants
    if (plain.length !== text.length) return safe;
    const ranges = [];
    terms.forEach((t) => { let i = -1; while ((i = plain.indexOf(t, i + 1)) !== -1) ranges.push([i, i + t.length]); });
    if (!ranges.length) return safe;
    ranges.sort((a, b) => a[0] - b[0]);
    let out = "", pos = 0;
    for (const [a, b] of ranges) {
      if (a < pos) continue;
      out += esc(text.slice(pos, a)) + "<mark>" + esc(text.slice(a, b)) + "</mark>";
      pos = b;
    }
    return out + esc(text.slice(pos));
  }

  // ---------- Contrôle segmenté ----------
  function buildSegments() {
    const counts = {};
    visibleArticles().forEach((a) => (counts[a.category] = (counts[a.category] || 0) + 1));
    const cats = state.data.categories.filter((c) => counts[c.id]);
    segs.innerHTML = '<span class="thumb"></span>' + cats.map((c) =>
      `<button class="seg" role="tab" data-cat="${c.id}" aria-selected="${c.id === state.cat}">${esc(c.label)}</button>`).join("");
    moveThumb(false);
  }
  function moveThumb(animate = true) {
    const thumb = segs.querySelector(".thumb"), sel = segs.querySelector('[aria-selected="true"]');
    if (!thumb) return;
    thumb.style.opacity = sel ? "" : "0"; // accueil : aucun onglet sélectionné
    if (!sel) return;
    if (!animate) thumb.style.transition = "none";
    thumb.style.width = sel.offsetWidth + "px";
    thumb.style.transform = `translateX(${sel.offsetLeft - 2}px)`;
    if (!animate) { thumb.offsetWidth; thumb.style.transition = ""; }
    sel.scrollIntoView({ inline: "center", block: "nearest", behavior: animate ? "smooth" : "auto" });
  }
  function goTo(cat) {
    state.cat = cat;
    history.replaceState(null, "", cat === "all" ? location.pathname : "#" + cat);
    segs.querySelectorAll(".seg").forEach((x) => x.setAttribute("aria-selected", x.dataset.cat === cat));
    moveThumb();
    render();
    scrollTo({ top: 0 });
  }
  segs.addEventListener("click", (e) => {
    const b = e.target.closest(".seg");
    if (b) goTo(b.dataset.cat === state.cat ? "all" : b.dataset.cat); // re-cliquer l'onglet actif revient à l'accueil
  });
  $("#home-link").addEventListener("click", (e) => { e.preventDefault(); q.value = ""; state.query = ""; goTo("all"); });
  list.addEventListener("click", (e) => {
    const g = e.target.closest("[data-go]"); if (g) goTo(g.dataset.go);
    if (e.target.closest('[data-act="alerts"]')) { filters.alerts = true; syncKev(); applyFilters(); window.scrollTo({ top: 0 }); }
  });

  // ---------- Rendu ----------
  // ---------- CVE : badges d'exploitation, gravité, probabilité ----------
  const sevClass = (x) => (x >= 9 ? "crit" : x >= 7 ? "high" : x >= 4 ? "med" : "low");
  function cveBadges(ids) {
    if (!ids.length) return "";
    const metas = ids.map((id) => (state.data.cve || {})[id]).filter(Boolean);
    const kev = metas.some((m) => m.kev), ransom = metas.some((m) => m.ransom);
    const cvss = Math.max(0, ...metas.map((m) => m.cvss || 0));
    const epss = Math.max(0, ...metas.map((m) => m.epss || 0));
    const pills = [
      kev && `<span class="pill kev" title="Exploitation active confirmée (catalogue CISA KEV)">Exploitée${ransom ? " · ransomware" : ""}</span>`,
      cvss > 0 && `<span class="pill sev ${sevClass(cvss)}" title="Score CVSS de base (NVD)">CVSS ${cvss.toFixed(1)}</span>`,
      epss >= 0.01 && `<span class="pill epss" title="Probabilité d’exploitation sous 30 jours (EPSS)">EPSS ${Math.round(epss * 100)} %</span>`,
      `<span class="cves">${esc(ids.slice(0, 2).join(", "))}${ids.length > 2 ? ` +${ids.length - 2}` : ""}</span>`,
    ].filter(Boolean);
    return `<div class="badges">${pills.join("")}</div>`;
  }
  // Regroupe les articles d'un même sujet (champ « group » posé par la collecte)
  function collapseGroups(items) {
    const seen = new Map(), out = [];
    for (const a of items) {
      if (a.group && seen.has(a.group)) { seen.get(a.group).also.push(a); continue; }
      const c = { ...a, also: [] };
      if (a.group) seen.set(a.group, c);
      out.push(c);
    }
    return out;
  }

  const chevron = '<svg class="chev" viewBox="0 0 8 13"><path d="M1.5 1.5l5 5-5 5"/></svg>';
  // Articles affichés dans l'onglet courant (avant regroupement) : filtres + recherche
  function currentItems() {
    const { sources } = state.data;
    const srcName = Object.fromEntries(sources.map((s) => [s.id, s.name]));
    const terms = norm(state.query).split(/\s+/).filter(Boolean);
    // Sources marquées « hide_in_all » : absentes de l'onglet « Tout », visibles dans leur catégorie
    const hiddenInAll = new Set(sources.filter((s) => s.hide_in_all).map((s) => s.id));
    // Accueil : articles du jour ; avec une recherche, toutes les catégories
    return visibleArticles().filter((a) =>
      (state.cat === "all" ? (terms.length || filters.alerts || (!hiddenInAll.has(a.source) && isToday(a.published))) : a.category === state.cat) &&
      terms.every((t) => norm(`${a.title} ${a.summary} ${a.author} ${srcName[a.source] || ""}`).includes(t)));
  }

  const kevOf = (a) => [a, ...(a.also || [])].some(isExploited);
  // Pastille de la source : icône hébergée sur le site, à défaut un monogramme coloré
  const MONO_COLORS = ["#1769B5", "#F28A24", "#0B2340", "#16A36A", "#DC4545", "#2B7FCB", "#B5651D", "#3B5B8C"];
  function srcIconHTML(id, name) {
    const base = String(name || id).split(" · ")[0];
    const words = base.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    const mono = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2)).toUpperCase();
    let h = 0; for (const c of base) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const icon = ((state.data.sources.find((x) => x.id === id)) || {}).icon;
    return `<span class="src-ico${icon ? "" : " mono"}" data-mono="${esc(mono)}" style="--ic:${MONO_COLORS[h % MONO_COLORS.length]}" aria-hidden="true">${icon ? `<img src="${esc(icon)}" alt="" loading="lazy" decoding="async">` : ""}</span>`;
  }
  // Icône introuvable ou illisible : on bascule sur le monogramme
  list.addEventListener("error", (e) => {
    if (e.target.tagName === "IMG" && e.target.parentElement.classList.contains("src-ico")) { e.target.parentElement.classList.add("mono"); e.target.remove(); }
  }, true);
  function cellHTML(a, i, srcName, catName) {
    const rd = isRead(a);
    return `<li class="cell${rd ? " is-read" : ""}" data-ids="${esc(idsOf(a).join(" "))}" style="--i:${Math.min(i, 14)}">
          <button type="button" class="rd" aria-pressed="${rd}" aria-label="${rd ? "Marquer comme non lu" : "Marquer comme lu"}" title="${rd ? "Marquer comme non lu" : "Marquer comme lu"}"></button>
          ${srcIconHTML(a.source, srcName[a.source])}
          <div class="meta"><span class="tag" data-cat="${a.category}">${esc(catName[a.category] || a.category)}</span><span class="src">${esc(srcName[a.source] || a.source)}</span></div>
          <h3><a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">${highlight(a.title, state.query)}</a></h3>
          ${cveBadges([...new Set([a, ...a.also].flatMap((x) => x.cves || []))])}
          ${a.summary ? `<p>${highlight(a.summary, state.query)}</p>` : ""}
          ${a.also.length ? `<div class="also">Aussi chez : ${a.also.map((o) => `<a href="${esc(o.url)}" target="_blank" rel="noopener noreferrer">${esc(srcName[o.source] || o.source)}</a>`).join(" · ")}</div>` : ""}
          <div class="by">${a.author ? `<span class="auth">${esc(a.author)}</span> · ` : ""}${relTime(a.published)}</div>${chevron}
        </li>`;
  }

  // ---------- Page d'accueil : le point sur la journée ----------
  // ---------- Carrousel des dernières actus (5 maximum) ----------
  let carTimer = null;
  function carouselHTML(arr, srcName, catName) {
    if (!arr.length) return "";
    const slides = arr.map((a, n) => `<article class="car-slide" aria-label="${n + 1} sur ${arr.length}">
        <div class="car-meta"><span class="tag" data-cat="${a.category}">${esc(catName[a.category] || a.category)}</span><span class="src">${esc(srcName[a.source] || a.source)}</span><span class="car-time">${relTime(a.published)}</span></div>
        <h3><a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">${esc(a.title)}</a></h3>
        ${a.summary ? `<p>${esc(a.summary)}</p>` : ""}
      </article>`).join("");
    const dots = arr.length > 1 ? `<div class="car-dots">${arr.map((_, n) => `<button type="button" data-slide="${n}" aria-label="Actualité ${n + 1}" aria-current="${n === 0}"></button>`).join("")}</div>` : "";
    const nav = arr.length > 1 ? '<button type="button" class="car-nav prev" data-step="-1" aria-label="Actualité précédente">‹</button><button type="button" class="car-nav next" data-step="1" aria-label="Actualité suivante">›</button>' : "";
    return `<section class="carousel" aria-roledescription="carrousel" aria-label="Dernières actualités"><div class="car-track" id="car-track">${slides}</div>${nav}${dots}</section>`;
  }
  function initCarousel() {
    clearInterval(carTimer);
    const track = $("#car-track");
    if (!track) return;
    const n = track.children.length;
    const idx = () => Math.round(track.scrollLeft / track.clientWidth);
    const go = (i) => track.scrollTo({ left: ((i % n) + n) % n * track.clientWidth, behavior: "smooth" });
    const dots = track.parentElement.querySelectorAll(".car-dots button");
    track.addEventListener("scroll", () => { const k = idx(); dots.forEach((d, j) => d.setAttribute("aria-current", j === k)); }, { passive: true });
    track.parentElement.addEventListener("click", (e) => {
      const st = e.target.closest("[data-step]"), dt = e.target.closest("[data-slide]");
      if (st) go(idx() + Number(st.dataset.step)); else if (dt) go(Number(dt.dataset.slide));
    });
    if (n < 2 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let paused = false;
    ["pointerenter", "focusin", "touchstart"].forEach((ev) => track.parentElement.addEventListener(ev, () => (paused = true), { passive: true }));
    ["pointerleave", "focusout"].forEach((ev) => track.parentElement.addEventListener(ev, () => (paused = false)));
    carTimer = setInterval(() => { if (!paused && !document.hidden && document.body.contains(track)) go(idx() + 1); }, 7000);
  }

  // Résumé du jour : une ligne sobre (non lus · alertes en cours · failles exploitées de la semaine)
  function homeSummary(today) {
    const unread = today.filter((a) => !isRead(a)).length;
    const alertSet = alertSources();
    const alerts = state.data.articles.filter((a) => isAlert(a, alertSet)).length;
    const week = Date.now() - 7 * 864e5;
    const kev = collapseGroups(state.data.articles.filter((a) => new Date(a.published) >= week && isExploited(a))).length;
    const parts = [];
    if (today.length) parts.push(unread ? `<b>${unread}</b> non lu${unread > 1 ? "s" : ""}` : "tout est lu ✓");
    if (alerts) parts.push(`<button class="sum-alert" type="button" data-act="alerts"><b>${alerts}</b> alerte${alerts > 1 ? "s" : ""} CERT-FR en cours</button>`);
    if (kev) parts.push(`<span class="sum-kev"><b>${kev}</b> faille${kev > 1 ? "s" : ""} exploitée${kev > 1 ? "s" : ""} cette semaine</span>`);
    return parts.length ? `<p class="home-sum">${parts.join('<i aria-hidden="true">·</i>')}</p>` : "";
  }

  function renderHome(srcName, catName) {
    const { sources } = state.data;
    const hiddenInAll = new Set(sources.filter((x) => x.hide_in_all).map((x) => x.id));
    const today = collapseGroups(currentItems());
    let i = 0;
    const cards = (arr) => `<ul class="cell-list">${arr.map((a) => cellHTML(a, i++, srcName, catName)).join("")}</ul>`;
    const car = filters.alerts ? "" : carouselHTML(collapseGroups(visibleArticles().filter((a) => !hiddenInAll.has(a.source))).slice(0, 5), srcName, catName);
    if (today.length) {
      list.innerHTML = car + `<section class="group"><h2 class="home-title">${filters.alerts ? "Alertes en cours" : "Aujourd’hui"}<small>${today.length} article${today.length > 1 ? "s" : ""}</small></h2>${filters.alerts ? "" : homeSummary(today)}${cards(today)}</section>`;
      initCarousel();
      return;
    }
    const latest = collapseGroups(visibleArticles().filter((a) => !hiddenInAll.has(a.source))).slice(0, 10);
    list.innerHTML = car + `<div class="empty home-empty"><b>Rien de publié aujourd’hui pour l’instant</b>La collecte a lieu toutes les heures. En attendant, voici les derniers articles.</div>` + (filters.alerts ? "" : homeSummary([])) +
      (latest.length ? `<section class="group"><h2 class="home-title">Derniers articles</h2>${cards(latest)}</section>` : "");
    initCarousel();
  }

  function render() {
    const { categories, sources } = state.data;
    const catName = Object.fromEntries(categories.map((c) => [c.id, c.label]));
    const srcName = Object.fromEntries(sources.map((s) => [s.id, s.name]));
    const none = hidden.size >= state.data.sources.length;
    clearInterval(carTimer);
    if (state.cat === "all" && !state.query && !none) return renderHome(srcName, catName);

    const items = currentItems();
    const back = state.cat === "all" ? "" : '<button class="back-home" data-go="all" type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.5L12 4l9 7.5M5.5 10v9.5h13V10"/></svg>Accueil</button>';

    if (!items.length) {
      if (filters.alerts && !none) {
        list.innerHTML = `${back}<div class="empty"><b>Aucune alerte de sécurité en cours</b>Le CERT-FR n’a aucune alerte « en cours » pour le moment. Touchez le bouclier pour revenir à tous les articles.</div>`;
        return;
      }
      list.innerHTML = `${back}<div class="empty"><b>${none ? "Aucune source sélectionnée" : "Aucun article"}</b>${
        none ? "Ouvrez « Mes sources » (étoile en haut) pour en choisir." : state.query || filters.keywords.length || filters.alerts || filters.unread || filters.lang !== "all" || filters.period !== "all" ? "Essayez d’élargir la recherche ou les filtres." : "Rien dans cette catégorie pour l’instant."}</div>`;
      return;
    }
    const groups = new Map();
    collapseGroups(items).forEach((a) => { const k = dayLabel(a.published); (groups.get(k) || groups.set(k, []).get(k)).push(a); });

    let i = 0, html = back;
    for (const [label, arr] of groups) {
      html += `<section class="group"><h2 class="home-title${label === "Aujourd’hui" ? "" : " past"}">${esc(label)}<small>${arr.length} article${arr.length > 1 ? "s" : ""}</small></h2><ul class="cell-list">`;
      for (const a of arr) html += cellHTML(a, i++, srcName, catName);
      html += "</ul></section>";
    }
    list.innerHTML = html;
  }

  // Clic sur un titre ou un lien « Aussi chez » : article lu (mise à jour sur place, sans faire sauter la liste)
  function setCellRead(cell, on) {
    cell.dataset.ids.split(" ").forEach((id) => (on ? read.add(id) : read.delete(id)));
    saveRead();
    cell.classList.toggle("is-read", on);
    const b = cell.querySelector(".rd");
    b.setAttribute("aria-pressed", on);
    b.setAttribute("aria-label", on ? "Marquer comme non lu" : "Marquer comme lu");
    b.title = b.getAttribute("aria-label");
    refreshFiltersUI();
  }
  list.addEventListener("click", (e) => {
    const cell = e.target.closest(".cell"); if (!cell) return;
    if (e.target.closest(".rd")) {
      setCellRead(cell, !cell.classList.contains("is-read"));
      if (filters.unread) applyFilters();
    } else if (e.target.closest("h3 a, .also a")) setCellRead(cell, true);
  });
  list.addEventListener("auxclick", (e) => {
    const cell = e.target.closest(".cell");
    if (cell && e.target.closest("h3 a, .also a")) setCellRead(cell, true);
  });

  // ---------- Feuille « Mes sources » ----------
  const sheet = $("#sheet"), sheetList = $("#sheet-list"), badge = $("#sources-badge");
  function refreshSourcesUI() {
    const total = state.data.sources.length, on = total - [...hidden].filter((id) => state.data.sources.some((s) => s.id === id)).length;
    badge.hidden = on === total;
    badge.textContent = on;
    $("#sources-btn").classList.toggle("on", on !== total);
  }
  function renderSheet() {
    const counts = {};
    state.data.articles.forEach((a) => (counts[a.source] = (counts[a.source] || 0) + 1));
    const srcs = [...state.data.sources].sort((a, b) => a.name.localeCompare(b.name, "fr"));
    sheetList.innerHTML = srcs.map((s) => `<li>
      <label class="row"><span class="row-name">${esc(s.name)}<small>${counts[s.id] || 0} article${(counts[s.id] || 0) > 1 ? "s" : ""}</small></span>
        <input class="switch" type="checkbox" role="switch" data-id="${esc(s.id)}" ${hidden.has(s.id) ? "" : "checked"}></label></li>`).join("");
  }
  function applySources() {
    saveHidden();
    refreshSourcesUI();
    buildSegments();
    if (state.cat !== "all" && !segs.querySelector(`[data-cat="${state.cat}"]`)) {
      state.cat = "all";
      history.replaceState(null, "", location.pathname);
    }
    moveThumb(false);
    render();
  }
  $("#sources-btn").addEventListener("click", () => { renderSheet(); typeof sheet.showModal === "function" ? sheet.showModal() : sheet.setAttribute("open", ""); });
  $("#sheet-done").addEventListener("click", () => sheet.close());
  $("#sheet-all").addEventListener("click", () => { hidden.clear(); renderSheet(); applySources(); });
  sheet.addEventListener("click", (e) => { if (e.target === sheet) sheet.close(); }); // clic sur le fond
  sheetList.addEventListener("change", (e) => {
    const id = e.target.dataset.id;
    if (!id) return;
    e.target.checked ? hidden.delete(id) : hidden.add(id);
    applySources();
  });

  // ---------- Feuille « Filtres » ----------
  const fsheet = $("#fsheet"), badgeF = $("#filters-badge"), strip = $("#active-filters");
  const PERIOD_LABEL = { today: "Aujourd’hui", 7: "7 jours", 30: "30 jours" };
  const fmtDay = (v) => new Date(v + "T12:00:00").toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  function periodLabel() {
    if (filters.period === "custom") {
      if (filters.from && filters.to) return `${fmtDay(filters.from)} → ${fmtDay(filters.to)}`;
      if (filters.from) return `Depuis le ${fmtDay(filters.from)}`;
      if (filters.to) return `Jusqu’au ${fmtDay(filters.to)}`;
      return "";
    }
    return PERIOD_LABEL[filters.period] || "";
  }
  function refreshFiltersUI() {
    const label = periodLabel();
    const n = (label ? 1 : 0) + (filters.keywords.length ? 1 : 0) + (filters.lang !== "all" ? 1 : 0) + (filters.unread ? 1 : 0);
    badgeF.hidden = !n; badgeF.textContent = n;
    $("#filters-btn").classList.toggle("on", !!n);
    strip.hidden = !n;
    strip.innerHTML = n ? [
      label && `<span class="af">${esc(label)}</span>`,
      filters.lang !== "all" && `<span class="af">${filters.lang === "fr" ? "Français" : "Anglais"}</span>`,
      filters.unread && `<span class="af">Non lus</span>`,
      filters.alerts && `<span class="af af-kev">Alertes en cours</span>`,
      ...filters.keywords.map((k) => `<span class="af">${esc(k)}</span>`),
      filters.keywords.length > 1 ? `<span class="af-mode">${filters.mode === "all" ? "tous" : "au moins un"}</span>` : "",
      `<button type="button" class="af-clear" id="af-clear">Effacer</button>`,
    ].filter(Boolean).join("") : "";
  }
  function renderFilterSheet() {
    fsheet.querySelectorAll("#period-chips .chip").forEach((c) => c.setAttribute("aria-checked", c.dataset.period === filters.period));
    fsheet.querySelectorAll("#kw-mode .chip").forEach((c) => c.setAttribute("aria-checked", c.dataset.mode === filters.mode));
    syncKev();
    $("#f-unread").checked = !!filters.unread;
    fsheet.querySelectorAll("#lang-chips .chip").forEach((c) => c.setAttribute("aria-checked", c.dataset.lang === filters.lang));
    const nu = state.data.articles.filter((a) => !hidden.has(a.source) && !read.has(a.id)).length;
    $("#unread-count").textContent = nu ? `${nu} article${nu > 1 ? "s" : ""} non lu${nu > 1 ? "s" : ""}` : "Tout est lu";
    $("#kw-mode").hidden = filters.keywords.length < 2;
    $("#date-range").hidden = filters.period !== "custom";
    $("#date-from").value = filters.from; $("#date-to").value = filters.to;
    $("#kw-chips").innerHTML = filters.keywords.map((k, i) =>
      `<span class="chip kw" >${esc(k)}<button type="button" data-rm="${i}" aria-label="Retirer ${esc(k)}">×</button></span>`).join("");
  }
  function applyFilters() {
    saveFilters();
    refreshFiltersUI();
    buildSegments();
    if (state.cat !== "all" && !segs.querySelector(`[data-cat="${state.cat}"]`)) {
      state.cat = "all";
      history.replaceState(null, "", location.pathname);
    }
    moveThumb(false);
    render();
  }
  function addKeywords(raw) {
    raw.split(/[,;\n]/).map((k) => k.trim()).filter(Boolean).forEach((k) => {
      if (!filters.keywords.some((x) => norm(x) === norm(k))) filters.keywords.push(k);
    });
  }
  const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  $("#filters-btn").addEventListener("click", () => {
    $("#date-from").max = $("#date-to").max = todayStr();
    renderFilterSheet();
    typeof fsheet.showModal === "function" ? fsheet.showModal() : fsheet.setAttribute("open", "");
  });
  $("#fsheet-done").addEventListener("click", () => fsheet.close());
  fsheet.addEventListener("click", (e) => { if (e.target === fsheet) fsheet.close(); });
  $("#fsheet-reset").addEventListener("click", () => {
    Object.assign(filters, { period: "all", from: "", to: "", keywords: [], mode: "any", alerts: false, lang: "all", unread: false });
    renderFilterSheet(); applyFilters();
  });
  $("#period-chips").addEventListener("click", (e) => {
    const c = e.target.closest(".chip"); if (!c) return;
    filters.period = c.dataset.period;
    renderFilterSheet(); applyFilters();
  });
  $("#lang-chips").addEventListener("click", (e) => {
    const c = e.target.closest(".chip"); if (!c) return;
    filters.lang = c.dataset.lang; renderFilterSheet(); applyFilters();
  });
  $("#f-unread").addEventListener("change", (e) => { filters.unread = e.target.checked; applyFilters(); });
  $("#mark-all-read").addEventListener("click", () => {
    currentItems().forEach((a) => idsOf(a).forEach((id) => read.add(id)));
    // les articles regroupés derrière un autre sont aussi marqués
    collapseGroups(currentItems()).forEach((a) => idsOf(a).forEach((id) => read.add(id)));
    saveRead(); renderFilterSheet(); applyFilters(); fsheet.close();
  });
  function syncKev() { const b = $("#kev-btn"); b.classList.toggle("on", !!filters.alerts); b.setAttribute("aria-pressed", String(!!filters.alerts)); }
  $("#kev-btn").addEventListener("click", () => { filters.alerts = !filters.alerts; syncKev(); applyFilters(); });
  const hsheet = $("#hsheet");
  $("#help-btn").addEventListener("click", () => (typeof hsheet.showModal === "function" ? hsheet.showModal() : hsheet.setAttribute("open", "")));
  $("#hsheet-done").addEventListener("click", () => hsheet.close());
  hsheet.addEventListener("click", (e) => { if (e.target === hsheet) hsheet.close(); });
  $("#kw-mode").addEventListener("click", (e) => {
    const c = e.target.closest(".chip"); if (!c) return;
    filters.mode = c.dataset.mode; renderFilterSheet(); applyFilters();
  });
  ["#date-from", "#date-to"].forEach((id) => $(id).addEventListener("change", () => {
    filters.from = $("#date-from").value; filters.to = $("#date-to").value;
    if (filters.from && filters.to && filters.from > filters.to) [filters.from, filters.to] = [filters.to, filters.from];
    renderFilterSheet(); applyFilters();
  }));
  $("#kw-form").addEventListener("submit", (e) => {
    e.preventDefault();
    addKeywords($("#kw-input").value); $("#kw-input").value = "";
    renderFilterSheet(); applyFilters();
  });
  $("#kw-chips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-rm]"); if (!b) return;
    filters.keywords.splice(+b.dataset.rm, 1);
    renderFilterSheet(); applyFilters();
  });
  strip.addEventListener("click", (e) => {
    if (!e.target.closest("#af-clear")) return;
    Object.assign(filters, { period: "all", from: "", to: "", keywords: [], mode: "any", alerts: false, lang: "all", unread: false });
    applyFilters();
  });

  q.addEventListener("input", () => { state.query = q.value.trim(); render(); });
  // En-tête réduit au défilement. Pour ne jamais créer de boucle (la réduction change la hauteur de la page) :
  // - seuils différents pour réduire (80 px) et redéployer (8 px) ;
  // - on ne réduit que s'il reste assez de place pour défiler ensuite (sinon la page raccourcit, le défilement
  //   retombe à 0, l'en-tête se redéploie, etc.) ;
  // - l'ancrage de défilement du navigateur est désactivé dans la feuille de style (overflow-anchor).
  const COLLAPSE_ROOM = 260;
  function syncBar() {
    const on = bar.classList.contains("scrolled");
    if (!on && scrollY > 80 && document.documentElement.scrollHeight - innerHeight > COLLAPSE_ROOM) bar.classList.add("scrolled");
    else if (on && scrollY < 8) bar.classList.remove("scrolled");
  }
  addEventListener("scroll", syncBar, { passive: true });
  addEventListener("resize", syncBar);
  addEventListener("resize", () => moveThumb(false));

  // ---------- Chargement ----------
  const getJSON = (u) => fetch(u, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(u + " " + r.status); return r.json(); });
  getJSON("data/index.json")
    .then(async (idx) => {
      // un fichier JSON par catégorie, chargés en parallèle
      const parts = await Promise.all(idx.categories.filter((c) => c.count).map((c) => getJSON(`data/${c.id}.json`)));
      const articles = parts.flatMap((p) => p.articles).sort((a, b) => b.published.localeCompare(a.published));
      const cve = await getJSON("data/cve-meta.json").catch(() => ({}));
      return { ...idx, articles, cve };
    })
    .then((data) => {
      state.data = data;
      const hash = location.hash.slice(1);
      if (data.categories.some((c) => c.id === hash)) state.cat = hash;
      $("#ret").textContent = data.retention_days;
      const d = new Date(data.updated);
      $("#updated").textContent = "Dernière mise à jour : " +
        d.toLocaleDateString("fr-FR", { day: "numeric", month: "long" }) + " à " +
        d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
      getJSON("data/health.json").then((h) => {
        if (h.problems) $("#health-link").innerHTML = `État des sources <span class="health-dot" aria-label="${h.problems} source(s) à vérifier">${h.problems}</span>`;
      }).catch(() => {});
      const known = new Set(data.articles.map((a) => a.id));
      let pruned = false;
      read.forEach((id) => { if (!known.has(id)) { read.delete(id); pruned = true; } });
      if (pruned) saveRead();
      refreshSourcesUI();
      refreshFiltersUI();
      buildSegments();
      render();
    })
    .catch(() => {
      $("#updated").textContent = "Données indisponibles";
      list.innerHTML = '<div class="empty"><b>Impossible de charger les articles</b>Si vous ouvrez le fichier directement, utilisez un petit serveur local.</div>';
    });
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
