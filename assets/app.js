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
  const visibleArticles = () => state.data.articles.filter((a) => !hidden.has(a.source));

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
    const cats = [{ id: "all", label: "Tout" }, ...state.data.categories.filter((c) => counts[c.id])];
    segs.innerHTML = '<span class="thumb"></span>' + cats.map((c) =>
      `<button class="seg" role="tab" data-cat="${c.id}" aria-selected="${c.id === state.cat}">${esc(c.label)}</button>`).join("");
    moveThumb(false);
  }
  function moveThumb(animate = true) {
    const thumb = segs.querySelector(".thumb"), sel = segs.querySelector('[aria-selected="true"]');
    if (!thumb || !sel) return;
    if (!animate) thumb.style.transition = "none";
    thumb.style.width = sel.offsetWidth + "px";
    thumb.style.transform = `translateX(${sel.offsetLeft - 2}px)`;
    if (!animate) { thumb.offsetWidth; thumb.style.transition = ""; }
    sel.scrollIntoView({ inline: "center", block: "nearest", behavior: animate ? "smooth" : "auto" });
  }
  segs.addEventListener("click", (e) => {
    const b = e.target.closest(".seg");
    if (!b || b.dataset.cat === state.cat) return;
    segs.querySelectorAll(".seg").forEach((s) => s.setAttribute("aria-selected", s === b));
    state.cat = b.dataset.cat;
    history.replaceState(null, "", state.cat === "all" ? location.pathname : "#" + state.cat);
    moveThumb();
    render();
  });

  // ---------- Rendu ----------
  const chevron = '<svg class="chev" viewBox="0 0 8 13"><path d="M1.5 1.5l5 5-5 5"/></svg>';
  function render() {
    const { categories, sources } = state.data;
    const articles = visibleArticles();
    const catName = Object.fromEntries(categories.map((c) => [c.id, c.label]));
    const srcName = Object.fromEntries(sources.map((s) => [s.id, s.name]));
    const terms = norm(state.query).split(/\s+/).filter(Boolean);

    // Sources marquées « hide_in_all » : absentes de l'onglet « Tout », visibles dans leur catégorie
    const hiddenInAll = new Set(sources.filter((s) => s.hide_in_all).map((s) => s.id));
    const items = articles.filter((a) =>
      (state.cat === "all" ? !hiddenInAll.has(a.source) : a.category === state.cat) &&
      terms.every((t) => norm(`${a.title} ${a.summary} ${a.author} ${srcName[a.source] || ""}`).includes(t)));

    if (!items.length) {
      const none = hidden.size >= state.data.sources.length;
      list.innerHTML = `<div class="empty"><b>${none ? "Aucune source sélectionnée" : "Aucun article"}</b>${
        none ? "Ouvrez « Mes sources » (étoile en haut) pour en choisir." : state.query ? "Essayez un autre mot-clé." : "Rien dans cette catégorie pour l’instant."}</div>`;
      return;
    }
    const groups = new Map();
    items.forEach((a) => { const k = dayLabel(a.published); (groups.get(k) || groups.set(k, []).get(k)).push(a); });

    let i = 0, html = "";
    for (const [label, arr] of groups) {
      html += `<section class="group"><h2 class="group-title">${esc(label)}</h2><ul class="cell-list">`;
      for (const a of arr) {
        html += `<li class="cell" style="--i:${Math.min(i++, 14)}">
          <div class="meta"><span class="tag" data-cat="${a.category}">${esc(catName[a.category] || a.category)}</span><span class="src">${esc(srcName[a.source] || a.source)}</span></div>
          <h3><a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">${highlight(a.title, state.query)}</a></h3>
          ${a.summary ? `<p>${highlight(a.summary, state.query)}</p>` : ""}
          <div class="by">${a.author ? `<span class="auth">${esc(a.author)}</span> · ` : ""}${relTime(a.published)}</div>${chevron}
        </li>`;
      }
      html += "</ul></section>";
    }
    list.innerHTML = html;
  }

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
      segs.querySelector('[data-cat="all"]').setAttribute("aria-selected", "true");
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

  q.addEventListener("input", () => { state.query = q.value.trim(); render(); });
  addEventListener("scroll", () => bar.classList.toggle("scrolled", scrollY > 8), { passive: true });
  addEventListener("resize", () => moveThumb(false));

  // ---------- Chargement ----------
  const getJSON = (u) => fetch(u, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(u + " " + r.status); return r.json(); });
  getJSON("data/index.json")
    .then(async (idx) => {
      // un fichier JSON par catégorie, chargés en parallèle
      const parts = await Promise.all(idx.categories.filter((c) => c.count).map((c) => getJSON(`data/${c.id}.json`)));
      const articles = parts.flatMap((p) => p.articles).sort((a, b) => b.published.localeCompare(a.published));
      return { ...idx, articles };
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
      refreshSourcesUI();
      buildSegments();
      render();
    })
    .catch(() => {
      $("#updated").textContent = "Données indisponibles";
      list.innerHTML = '<div class="empty"><b>Impossible de charger les articles</b>Si vous ouvrez le fichier directement, utilisez un petit serveur local.</div>';
    });
})();
