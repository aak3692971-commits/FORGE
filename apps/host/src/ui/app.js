(() => {
  "use strict";
  const app = document.getElementById("app");
  const desktop = document.getElementById("desktop-ui");
  const consoleUI = document.getElementById("console-ui");
  const overlay = document.getElementById("console-overlay");
  const overlayTitle = document.getElementById("console-panel-title");
  const overlayContent = document.getElementById("console-panel-content");
  const crumb = document.getElementById("crumb-current");
  const toast = document.getElementById("preview-toast");
  const pageNames = {
    dashboard: "Home", library: "Library", remoteplay: "Remote Play", performance: "Performance",
    streaming: "Streaming", networking: "Networking", controls: "Controls",
    settings: "Settings"
  };
  const ACCENTS = {
    red:    { name: "Forge Red",    stops: ["#9f1724", "#e53935", "#ff6b63", "#ffc0bc"], a: "#e53935", a2: "#ff6b63", a3: "#ffc0bc", glow: "rgba(229,57,53,.42)" },
    cyan:   { name: "Aurora cyan",  stops: ["#ed40eb", "#8b69ff", "#3aabff", "#27f4ff"], a: "#4ac8ff", a2: "#8b69ff", a3: "#27f4ff", glow: "rgba(74,200,255,.38)" },
    blue:   { name: "Electric blue", stops: ["#5b8cff", "#3a6bff", "#2d9bff", "#5ee7ff"], a: "#4b9dff", a2: "#547bff", a3: "#5ee7ff", glow: "rgba(75,157,255,.38)" },
    violet: { name: "Nebula violet", stops: ["#c84bff", "#9b5cff", "#6b7bff", "#4ad4ff"], a: "#ab8bff", a2: "#9b5cff", a3: "#c84bff", glow: "rgba(171,139,255,.4)" },
    amber:  { name: "FORGE Ember",  stops: ["#f05c2b", "#ff873d", "#ffb25f", "#ffe1a8"], a: "#ff873d", a2: "#ffc06a", a3: "#ffe1a8", glow: "rgba(255,135,61,.28)" },
    emerald:{ name: "Jade emerald", stops: ["#2ee6a6", "#1ec8b0", "#3ab8ff", "#7ef0d0"], a: "#2ee6a6", a2: "#1ec8b0", a3: "#3ab8ff", glow: "rgba(46,230,166,.38)" },
    rose:   { name: "Rose neon",    stops: ["#ff4d8d", "#ff6bb5", "#c77dff", "#ff9ec8"], a: "#ff4d8d", a2: "#ff6bb5", a3: "#c77dff", glow: "rgba(255,77,141,.4)" }
  };

  const settingsSections = window.FORGESettingsStore.schema;
  const qualityChoices = ["720p · 30 fps", "1080p · 60 fps", "1440p · 60 fps"];
  let toastTimer = null;
  let selectedQuality = 1;
  let selectedGame = null;
  let currentGames = [];
  let activeSettings = "Appearance";
  let activeDesktopSettings = "Appearance";
  let consoleArtworkLoopTimer = null;
  let hybridCarouselTimer = null;
  let hybridCarouselIndex = 0;
  let consoleGameCycleTimer = null;
  let consoleArtGeneration = 0;
  let currentConsoleArt = "";
  const homeDefaults = {
    hero: document.querySelector("[data-view='dashboard'] .featured-game")?.innerHTML || "",
    library: document.querySelector("[data-view='dashboard'] .concept-library-row")?.innerHTML || "",
    recent: document.querySelector("[data-view='dashboard'] .game-row")?.innerHTML || ""
  };


  function showToast(message = "Done") {
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 2200);
  }

  function showPage(page) {
    if (!pageNames[page]) return;
    document.querySelectorAll(".nav-item[data-page]").forEach(button => {
      const active = button.dataset.page === page;
      button.classList.toggle("active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    document.querySelectorAll(".page-view[data-view]").forEach(view => {
      view.classList.toggle("active", view.dataset.view === page);
    });
    crumb.textContent = pageNames[page];
    // The technical screens live under one "Advanced" section; open it when one of them is the current page.
    if (["streaming", "networking", "controls", "performance"].includes(page)) setAdvancedOpen(true);
    document.getElementById("desktop-content").scrollTop = 0;
    if (page !== "dashboard") stopHybridCarousel();
  }

  function setAdvancedOpen(open) {
    const group = document.getElementById("nav-advanced"), toggle = document.getElementById("nav-advanced-toggle");
    if (!group || !toggle) return;
    group.hidden = !open;
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    toggle.classList.toggle("open", open);
  }
  document.getElementById("nav-advanced-toggle")?.addEventListener("click", () => {
    const toggle = document.getElementById("nav-advanced-toggle");
    setAdvancedOpen(toggle.getAttribute("aria-expanded") !== "true");
  });


  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return "Unknown";
    const units = ["B", "KB", "MB", "GB"];
    let v = n, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
    return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
  }

  function gameTitle(game) { return game?.metadata?.title || game?.executableInfo?.detectedGameName || game?.executableInfo?.productName || game?.name || "Game"; }
  function gameDeveloper(game) { return game?.metadata?.developers?.[0] || game?.metadata?.publishers?.[0] || game?.executableInfo?.detectedDeveloper || game?.executableInfo?.companyName || "Windows game"; }
  function gameHero(game) { return game?.metadata?.hero?.url || game?.metadata?.cover?.url || ""; }
  // Landscape screenshots are the correct full-screen backdrop; portrait covers are the fallback.
  function gameBackdrop(game) {
    return game?.metadata?.hero?.url || (Array.isArray(game?.metadata?.screenshots) ? game.metadata.screenshots[0] : "") || gameCover(game);
  }
  function gameInitial(game) { return (String(game?.metadata?.title || game?.name || "?").trim().charAt(0) || "?").toUpperCase(); }
  function gameCover(game) { return game?.metadata?.cover?.url || game?.metadata?.hero?.url || ""; }
  function gameScreens(game, limit = 12) {
    const shots = Array.isArray(game?.metadata?.screenshots) ? game.metadata.screenshots : [];
    return [...new Set(shots.filter(Boolean))].slice(0, limit);
  }
  function gameVisualSequence(game, limit = 8) {
    return [...new Set([gameBackdrop(game), ...gameScreens(game, limit)].filter(Boolean))];
  }
  function executablePresentation(game) {
    const x = game?.executableInfo || {};
    const signature = String(x.signatureStatus || "").toLowerCase();
    const signed = signature === "valid" || signature.includes("valid");
    const version = x.productVersion || x.fileVersion || "";
    return {
      title: gameTitle(game),
      developer: gameDeveloper(game),
      version,
      signed,
      signatureLabel: x.signatureStatus ? (signed ? "Verified executable" : `Signature: ${x.signatureStatus}`) : "Executable inspected",
      originalFile: x.originalFilename || x.fileName || "",
      productName: x.productName || x.fileDescription || "",
      sha256: x.sha256 || ""
    };
  }
  function formatRelease(value) { if (!value) return "Release date unavailable"; const d = new Date(value); return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString(undefined,{year:"numeric",month:"long",day:"numeric"}); }
  function ratingHeadline(game) {
    const ratings = game?.metadata?.ratings || [];
    const preferred = ratings.find(r => r.kind === "players") || ratings.find(r => r.score != null) || ratings[0];
    // A rating can arrive with only a score (no display text); never show it as blank.
    return preferred ? ratingScoreText(preferred) : "";
  }

  function ratingRatio(rating) {
    const score = Number(rating?.score);
    const outOf = Number(rating?.outOf);
    if (!Number.isFinite(score) || !Number.isFinite(outOf) || outOf <= 0) return null;
    return Math.max(0, Math.min(1, score / outOf));
  }
  function ratingTone(rating) {
    const ratio = ratingRatio(rating);
    if (ratio == null) return "neutral";
    return ratio >= .75 ? "good" : ratio >= .5 ? "mid" : "bad";
  }
  function ratingSourceKey(source = "") {
    const q = String(source).toLowerCase();
    if (q.includes("steam")) return "steam";
    if (q.includes("ign")) return "ign";
    if (q.includes("epic")) return "epic";
    if (q.includes("metacritic")) return "metacritic";
    if (q.includes("igdb")) return "igdb";
    if (q.includes("rawg")) return "rawg";
    if (q.includes("moby")) return "mobygames";
    return "rating";
  }
  function reviewLogo(rating) {
    const key = ratingSourceKey(rating?.source);
    return `<img class="forge-review-source-logo" src="assets/review-sources/${key}.svg" alt="">`;
  }
  function requirementRows(value) {
    const raw = String(value || "").replace(/\s+/g, " ").trim();
    if (!raw) return [];
    const labels = ["OS","Processor","Memory","Graphics","DirectX","Network","Storage","Sound Card","Additional Notes"];
    const rx = new RegExp(`(?:^|\\s)(${labels.map(x=>x.replace(" ","\\s+")).join("|")})\\s*[:*]\\s*`, "ig");
    const matches = [...raw.matchAll(rx)];
    if (!matches.length) return [["Details", raw.replace(/^(Minimum|Recommended)\s*:\s*/i, "")]];
    const rows = [];
    const prefix = raw.slice(0, matches[0].index).replace(/^(Minimum|Recommended)\s*:\s*/i, "").trim();
    if (prefix) rows.push(["Details", prefix]);
    matches.forEach((m, i) => {
      const start = m.index + m[0].length;
      const end = i + 1 < matches.length ? matches[i+1].index : raw.length;
      const v = raw.slice(start, end).trim();
      if (v) rows.push([m[1].replace(/\s+/g," "), v]);
    });
    return rows;
  }
  function requirementCard(label, value) {
    const rows = requirementRows(value);
    return `<article class="panel glass forge-req-card"><small>${label}</small>${rows.length ? `<dl>${rows.map(([k,v])=>`<div><dt>${escapeHTML(k)}</dt><dd>${escapeHTML(v)}</dd></div>`).join("")}</dl>` : `<p>Requirements are not available for this title.</p>`}</article>`;
  }
  function formatLastPlayed(value) {
    if (!value) return "";
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString(undefined,{year:"numeric",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  }

  function formatPlaytime(seconds, mode = "compact") {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    if (!total) return mode === "label" ? "No playtime recorded" : "0m";
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    if (mode === "label") {
      if (hours && minutes) return `${hours}h ${minutes}m played`;
      if (hours) return `${hours}h played`;
      return `${Math.max(1, minutes)}m played`;
    }
    if (hours && minutes) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
    if (hours) return `${hours}h`;
    return `${Math.max(1, minutes)}m`;
  }
  function formatSessionClock(seconds) {
    const t = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(t / 3600);
    const minutes = Math.floor((t % 3600) / 60);
    const secs = t % 60;
    return `${hours ? `${hours}:` : ''}${String(minutes).padStart(2,'0')}:${String(secs).padStart(2,'0')}`;
  }
  function launchEntry(gameId){ return activeLaunches.get(gameId) || null; }
  function launchState(gameId){ return launchEntry(gameId)?.state || "play"; }
  function livePlaySeconds(game) {
    if (!game) return 0;
    const entry = launchEntry(game.id);
    if (!entry || entry.state !== "running" || !entry.startedAtMs) return Number(game.playTimeSeconds || 0);
    const elapsed = Math.max(0, Math.floor((Date.now() - entry.startedAtMs) / 1000));
    return Math.max(0, Number(entry.basePlayTimeSeconds ?? game.playTimeSeconds ?? 0) + elapsed);
  }
  function livePlaytimeLabel(game) {
    const entry = launchEntry(game?.id);
    if (entry?.state === 'running' && entry.startedAtMs) {
      const elapsed = Math.max(0, Math.floor((Date.now() - entry.startedAtMs) / 1000));
      return `Session ${formatSessionClock(elapsed)} · Total ${formatPlaytime(livePlaySeconds(game))}`;
    }
    return formatPlaytime(livePlaySeconds(game), 'label');
  }
  function activityLabel(game) {
    const state = launchState(game?.id);
    if (state === "launching") return launchEntry(game?.id)?.phase === 'pending' ? 'Launching… · Cancel available' : 'Starting the game…';
    if (state === "running") return "Running now";
    return game?.lastPlayedAt ? `Last played ${formatLastPlayed(game.lastPlayedAt)}` : "Not launched from FORGE yet";
  }
  function ratingsFor(game) {
    return (Array.isArray(game?.metadata?.ratings) ? game.metadata.ratings : []).filter(Boolean);
  }
  function orderedRatings(game) {
    const priority = { steam: 0, metacritic: 1, ign: 2, opencritic: 3, igdb: 4, rawg: 5, mobygames: 6, epic: 7, rating: 8 };
    return ratingsFor(game).slice().sort((a, b) => {
      const pa = priority[ratingSourceKey(a?.source)] ?? 99;
      const pb = priority[ratingSourceKey(b?.source)] ?? 99;
      return pa - pb || (ratingPercent(b) - ratingPercent(a)) || String(a?.source || '').localeCompare(String(b?.source || ''));
    });
  }
  function liveHeroRating(game) {
    const rating = orderedRatings(game)[0];
    if (!rating) return "No ratings yet";
    const text = ratingScoreText(rating);
    return text === "Unrated" ? "No ratings yet" : text;
  }
  function ratingPercent(rating) {
    const ratio = ratingRatio(rating);
    return ratio == null ? 0 : Math.round(ratio * 100);
  }
  function ratingScoreText(rating) {
    if (rating?.display) return String(rating.display);
    if (rating?.label) return String(rating.label);
    if (rating?.score != null && Number(rating?.outOf) > 0) return `${rating.score}/${rating.outOf}`;
    // A score with no scale (for example 0 or 87) is still a real score; only a missing score is "Unrated".
    if (rating?.score != null && rating.score !== "" && Number.isFinite(Number(rating.score))) return String(rating.score);
    return 'Unrated';
  }
  function compactReviewCount(value) {
    const count = Number(value);
    return Number.isFinite(count) && count > 0 ? `${new Intl.NumberFormat('en-US').format(count)} reviews` : '';
  }
  function buildRatingRows(game) {
    const ratings = orderedRatings(game);
    if (!ratings.length) return `<div class="hybrid-rating-empty">No verified public ratings found yet.<button type="button" class="outline-button compact rating-retry-button" data-refresh-ratings="${escapeHTML(game.id)}">Check ratings again</button></div>`;
    return ratings.slice(0, 8).map(rating => {
      const score = escapeHTML(ratingScoreText(rating));
      const context = escapeHTML([rating.context || ({ critic:'Critic score', players:'Player reviews', community:'Community rating' }[rating.kind] || 'Rating'), !/review|rating/i.test(String(rating.context||'')) ? compactReviewCount(rating.count) : ''].filter(Boolean).join(' · '));
      const pct = ratingPercent(rating);
      return `<article class="hybrid-rating-row ${escapeHTML(ratingTone(rating))}" aria-label="${escapeHTML(rating.source||'Rating')}: ${score}">
        <div class="hybrid-rating-source">${reviewLogo(rating)}</div>
        <div class="hybrid-rating-identity"><b>${escapeHTML(rating.source || 'Rating')}</b><small>${context}</small></div>
        <div class="hybrid-rating-value"><strong>${score}</strong><small class="hybrid-rating-meter-label">${pct}%</small><div class="hybrid-rating-track" aria-hidden="true"><i style="width:${pct}%"></i></div></div>
      </article>`;
    }).join('');
  }
  function buildHeroRatingCard(game) {
    const ratings = ratingsFor(game);
    if (!ratings.length) return '';
    return `<div class="hybrid-hero-ratings" aria-label="Review highlights">${ratings.slice(0,2).map(r=>`
      <div class="hybrid-hero-rating ${escapeHTML(ratingTone(r))}">
        ${reviewLogo(r)}<span><small>${escapeHTML(r.source||'Review')}</small><b>${escapeHTML(ratingScoreText(r))}</b></span>
      </div>`).join('')}</div>`;
  }
  function buildRatingsPanel(game) {
    const ratings = orderedRatings(game);
    const sources = ratings.map(r => `<span class="hybrid-rating-chip">${reviewLogo(r)}<b>${escapeHTML(r.source || 'Rating')}</b></span>`).join('');
    return `<section class="hybrid-content-card hybrid-ratings-card" aria-label="Game reviews">
      <header class="hybrid-rating-head"><div><span class="hybrid-section-label">REVIEWS</span><h2>Player & critic ratings</h2></div><span class="hybrid-rating-count">${ratings.length?`${ratings.length} live source${ratings.length===1?'':'s'}`:'Awaiting sources'}</span></header>
      ${sources ? `<div class="hybrid-rating-chip-row">${sources}</div>` : ''}
      <div class="hybrid-ratings-grid">${buildRatingRows(game)}</div>

    </section>`;
  }
  function applyUpdatedGame(updated, { rerender = false } = {}) {
    if (!updated?.id) return updated;
    const index = currentGames.findIndex(game => game.id === updated.id);
    if (index >= 0) currentGames[index] = { ...currentGames[index], ...updated, metadata: updated.metadata || currentGames[index].metadata };
    const next = index >= 0 ? currentGames[index] : updated;
    if (selectedGame?.id === updated.id) selectedGame = next;
    if (rerender) {
      renderHomeLibrary(currentGames);
      renderConsoleLibrary(currentGames);
      if (selectedGame?.id === updated.id && document.getElementById("page-game-details")?.classList.contains("active")) refreshLiveGameDetails();
    }
    return next;
  }
  function refreshLiveGameDetails() {
    if (!selectedGame) return;
    const page = document.getElementById("page-game-details");
    if (!page) return;
    const play = page.querySelectorAll("[data-live-playtime]");
    const activity = page.querySelectorAll("[data-live-activity]");
    const total = livePlaytimeLabel(selectedGame);
    play.forEach(node => node.textContent = total);
    activity.forEach(node => node.textContent = activityLabel(selectedGame));
  }
  const presentationAttempted = new Set();
  async function hydrateMissingGameFacts(game) {
    const api = window.forge;
    if (!api?.refreshGamePresentation || !game?.id || presentationAttempted.has(game.id)) return;
    const meta = game.metadata || {};
    if ((meta.logo?.url || meta.logo?.path) && ratingsFor(game).length) return;
    presentationAttempted.add(game.id);
    try {
      const result = await api.refreshGamePresentation(game.id);
      if (result?.status !== 'ready' || !result.game) return;
      const wasSelected = selectedGame?.id === game.id;
      const activeTab = currentHybridTab;
      applyUpdatedGame(result.game);
      if (wasSelected && document.getElementById('page-game-details')?.classList.contains('active')) {
        openGameDetails(game.id);
        hybridTab(activeTab);
      }
    } catch { /* Older imported games may not have a source for logos or ratings. */ }
  }
  document.addEventListener('click', async event => {
    const button = event.target.closest?.('[data-refresh-ratings]');
    if (!button) return;
    const id = button.dataset.refreshRatings;
    if (!id || !window.forge?.refreshGamePresentation) return;
    button.disabled = true;
    button.textContent = 'Checking sources…';
    try {
      const result = await window.forge.refreshGamePresentation(id, true);
      if (result?.game) {
        const wasSelected = selectedGame?.id === id;
        const activeTab = currentHybridTab;
        applyUpdatedGame(result.game);
        if (wasSelected && document.getElementById('page-game-details')?.classList.contains('active')) {
          openGameDetails(id);
          hybridTab(activeTab);
        }
      }
      button.disabled = false;
      if (result?.status === 'ready' && result.game && ratingsFor(result.game).length) { button.textContent = 'Check ratings again'; showToast('Public ratings refreshed.'); }
      else { button.textContent = 'Check ratings again'; showToast('No matching public ratings were found. No score was invented.'); }
    } catch (error) {
      button.disabled = false;
      button.textContent = 'Check ratings again';
      showToast(`Rating lookup failed: ${String(error?.message || 'Source unavailable').slice(0, 100)}`);
    }
  });

  function ensureGameDetailsPage() {
    let page = document.getElementById("page-game-details");
    if (page) return page;
    page = document.createElement("section");
    page.id = "page-game-details";
    page.className = "page-view forge-game-details-page";
    page.dataset.view = "game-details";
    document.getElementById("desktop-content")?.appendChild(page);
    return page;
  }

  const requirementsAttempted = new Set();
  async function hydrateGameRequirements(game) {
    if (!game || game.metadata?.requirements?.minimum || game.metadata?.requirements?.recommended) return;
    if (requirementsAttempted.has(game.id) || !window.forge?.refreshGameRequirements) return;
    requirementsAttempted.add(game.id);
    try {
      const result = await window.forge.refreshGameRequirements(game.id);
      if (result?.status !== 'ready' || !result.game?.metadata?.requirements) {
        for (const id of ['desktop-requirements-content', 'console-requirements-content']) {
          const node = document.getElementById(id);
          if (node && selectedGame?.id === game.id) node.innerHTML = '<p class="forge-req-unavailable">Requirements are not available from the game store for this title.</p>';
        }
        return;
      }
      game.metadata ||= {};
      game.metadata.requirements = result.game.metadata.requirements;
      const req = game.metadata.requirements;
      const contents = `${req.minimum ? requirementCard('MINIMUM',req.minimum) : ''}${req.recommended ? requirementCard('RECOMMENDED',req.recommended) : ''}`;
      const desktopReq = document.querySelector('#desktop-requirements-content');
      if (desktopReq && selectedGame?.id === game.id) desktopReq.innerHTML = contents;
      const consoleReq = document.querySelector('#console-requirements-content');
      if (consoleReq && selectedGame?.id === game.id) consoleReq.innerHTML = contents;
    } catch { /* Steam may be offline or this title may have no requirements. */ }
  }

  // Local, per-game presentation preferences. Never uploaded to ORBIT.
  const HYBRID_PREF_KEY = "forge-hybrid-art-v1";
  let hybridPrefs = {};
  try { hybridPrefs = JSON.parse(localStorage.getItem(HYBRID_PREF_KEY) || "{}"); } catch { hybridPrefs = {}; }
  let currentHybridTab = "overview";
  let galleryIndex = 0;
  const activeLaunches = new Map();

  function hybridSettings(game) {
    const saved = hybridPrefs[game.id] || {};
    return {
      source: typeof saved.source === "string" ? saved.source : "auto",
      x: Number.isFinite(+saved.x) ? Math.min(100,Math.max(0,+saved.x)) : 50,
      y: Number.isFinite(+saved.y) ? Math.min(100,Math.max(0,+saved.y)) : 42,
      shade: Number.isFinite(+saved.shade) ? Math.min(90,Math.max(10,+saved.shade)) : 57,
      fit: ["cover","contain","blur"].includes(saved.fit) ? saved.fit : "cover"
    };
  }
  function saveHybridSettings(game, prefs) {
    hybridPrefs[game.id] = prefs;
    try { localStorage.setItem(HYBRID_PREF_KEY, JSON.stringify(hybridPrefs)); } catch { /* storage may be unavailable in preview */ }
  }
  function hybridCandidates(game) {
    const meta=game.metadata || {};
    const sources=[];
    if (meta.hero?.url) sources.push({id:"hero",url:meta.hero.url,label:"Official background",landscape:true});
    (Array.isArray(meta.screenshots) ? meta.screenshots : []).forEach((url,i)=> {
      if (typeof url === "string" && url) sources.push({id:`shot-${i}`,url,label:`Screenshot ${i+1}`,landscape:true});
    });
    if (gameCover(game)) sources.push({id:"cover",url:gameCover(game),label:"Cover artwork",landscape:false});
    return sources;
  }
  function hybridSelectedImage(game,prefs=hybridSettings(game)) {
    const candidates=hybridCandidates(game);
    return candidates.find(c=>c.id===prefs.source) || candidates.find(c=>c.landscape) || candidates[0] || null;
  }
  function artBackground(el,url) {
    if (!el) return;
    el.style.backgroundImage = url ? `url("${String(url).replace(/"/g,"%22")}")` : "none";
  }
  function applyHybridArt(game) {
    const page = document.getElementById("page-game-details");
    if (!page || selectedGame?.id !== game.id) return;
    const pref=hybridSettings(game), choice=hybridSelectedImage(game,pref);
    const source=choice?.url || "";
    const pos=`${pref.x}% ${pref.y}%`;
    const blurred=Boolean(choice && (!choice.landscape || pref.fit==="blur"));
    const contained=pref.fit==="contain";
    page.style.setProperty("--hybrid-art-pos",pos);
    page.style.setProperty("--hybrid-art-dim", String(pref.shade/100));
    page.classList.toggle("hybrid-art-portrait",blurred);
    page.classList.toggle("hybrid-art-contain",contained);
    page.classList.toggle("hybrid-art-missing",!source);
    for (const el of page.querySelectorAll(".hybrid-art-layer")) artBackground(el,source);
    const img=page.querySelector(".hybrid-cover-fallback");
    if (img) {
      if (blurred && source) { img.src=source; img.hidden=false; }
      else { img.removeAttribute("src"); img.hidden=true; }
    }
    const preview=page.querySelector(".hybrid-preview-image");
    if (preview) artBackground(preview,source);
    const sourceLabel=page.querySelector("[data-art-status]");
    if (sourceLabel) sourceLabel.textContent = choice ? (blurred ? "Portrait-safe composition" : choice.label) : "No game artwork found";
    const shadeValue=page.querySelector("[data-art-shade-value]");
    if(shadeValue) shadeValue.textContent=`${pref.shade}%`;
    const chosenButton=page.querySelector(`[data-art-source="${pref.source}"]`);
    page.querySelectorAll("[data-art-source]").forEach(b=>b.classList.toggle("active", b===chosenButton));
    // Sample a few pixels to select a complementary accent. If image is not
    // origin-clean, retain the neutral FORGE art treatment rather than bypassing browser security.
    page.style.setProperty("--hybrid-art-accent", "#69cfff");
    if (!source) return;
    const sample=new Image();
    sample.onload=()=>{
      if (selectedGame?.id!==game.id || hybridSelectedImage(game)?.url!==source) return;
      // Do not stretch portrait assets across a widescreen hero, even if a
      // provider incorrectly labeled the image as a landscape screenshot.
      if (sample.naturalWidth / Math.max(1,sample.naturalHeight) < 1.3) {
        page.classList.add("hybrid-art-portrait");
        if(img) {img.src=source;img.hidden=false;}
        if(sourceLabel)sourceLabel.textContent="Portrait-safe composition";
      }
      try {
        const c=document.createElement("canvas"); c.width=16;c.height=16;
        const ctx=c.getContext("2d",{willReadFrequently:true}); if(!ctx) return;
        ctx.drawImage(sample,0,0,16,16);
        const pixels=ctx.getImageData(0,0,16,16).data;
        const bins=[];
        for(let i=0;i<pixels.length;i+=4){
          const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
          if (pixels[i+3]<220 || Math.max(r,g,b)-Math.min(r,g,b)<25) continue;
          if(Math.max(r,g,b)<70 || Math.min(r,g,b)>218) continue;
          bins.push([r,g,b]);
        }
        if(!bins.length) return;
        const rgb=[0,1,2].map(k=>Math.round(bins.reduce((sum,c)=>sum+c[k],0)/bins.length));
        const boost=rgb.map(x=>Math.min(235,Math.round(x*.62+95)));
        page.style.setProperty("--hybrid-art-accent",`rgb(${boost.join(",")})`);
      }catch{ /* cross-origin artwork is not sampled */ }
    };
    sample.onerror=()=>{
      if(selectedGame?.id!==game.id) return;
      const cover=gameCover(game);
      if (cover && cover!==source) {
        for(const el of page.querySelectorAll(".hybrid-art-layer"))artBackground(el,cover);
        if(img){img.src=cover;img.hidden=false;}
        page.classList.add("hybrid-art-portrait");
        if(sourceLabel) sourceLabel.textContent="Landscape unavailable — cover fallback";
      } else {
        page.classList.add("hybrid-art-missing");
        if(sourceLabel)sourceLabel.textContent="Artwork could not be loaded";
      }
    };
    sample.src=source;
  }

  function stopHybridCarousel() {
    if (hybridCarouselTimer) clearInterval(hybridCarouselTimer);
    hybridCarouselTimer = null;
  }
  function updateHybridCarousel(page, images, index = 0) {
    if (!page || !images.length) return;
    hybridCarouselIndex = ((index % images.length) + images.length) % images.length;
    const img = page.querySelector('[data-hybrid-carousel-image]');
    const count = page.querySelector('[data-hybrid-carousel-count]');
    if (img) img.src = images[hybridCarouselIndex];
    if (count) count.textContent = `${hybridCarouselIndex + 1} / ${images.length}`;
    page.querySelectorAll('[data-hybrid-carousel-jump]').forEach(button => button.classList.toggle('is-active', Number(button.dataset.hybridCarouselJump) === hybridCarouselIndex));
  }
  function startHybridCarousel(page, game) {
    stopHybridCarousel();
    const images = gameVisualSequence(game, 8);
    const carousel = page?.querySelector('[data-hybrid-carousel]');
    if (!page || !carousel || images.length < 2) return;
    updateHybridCarousel(page, images, 0);
    hybridCarouselTimer = setInterval(() => updateHybridCarousel(page, images, hybridCarouselIndex + 1), 3600);
  }
  function triggerUiSwapAnimation(node, cls = 'forge-swap-in') {
    if (!node) return;
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
  }
  function stopConsoleArtworkLoop() {
    if (consoleArtworkLoopTimer) clearInterval(consoleArtworkLoopTimer);
    consoleArtworkLoopTimer = null;
    consoleArtGeneration += 1;
  }
  function stopConsoleGameCycle() {
    if (consoleGameCycleTimer) clearInterval(consoleGameCycleTimer);
    consoleGameCycleTimer = null;
  }
  function startConsoleGameCycle(games) {
    stopConsoleGameCycle();
    if (uniqueUiGames(games || []).length < 2) return;
    consoleGameCycleTimer = setInterval(() => {
      if (document.hidden || !consoleUI?.classList.contains('active') || overlay?.classList.contains('open') || activeLaunches.size) return;
      const list = uniqueUiGames(currentGames);
      if (list.length < 2) return;
      const currentIndex = Math.max(0, list.findIndex(item => item.id === selectedGame?.id));
      selectedGame = list[(currentIndex + 1) % list.length];
      renderConsoleLibrary(currentGames);
    }, 10500);
  }
  function ensureConsoleArtLayers() {
    if (!consoleUI) return [];
    let layers = [...consoleUI.querySelectorAll(':scope > .forge-art-crossfade')];
    if (layers.length !== 2) {
      layers.forEach(layer => layer.remove());
      layers = [document.createElement('div'), document.createElement('div')];
      layers.forEach((layer, i) => {
        layer.className = `forge-art-crossfade forge-art-crossfade-${i}`;
        layer.setAttribute('aria-hidden', 'true');
        layer.style.opacity = '0';
        consoleUI.insertBefore(layer, consoleUI.firstElementChild);
      });
    }
    return layers;
  }
  function crossfadeConsoleArt(src, generation) {
    if (!src || !consoleUI) return;
    const layers = ensureConsoleArtLayers();
    if (layers.length !== 2 || src === currentConsoleArt) return;
    const image = new Image();
    image.onload = () => {
      if (generation !== consoleArtGeneration || !consoleUI) return;
      const front = layers.find(layer => layer.classList.contains('is-visible'));
      const back = layers.find(layer => layer !== front) || layers[0];
      back.style.backgroundImage = `url("${String(src).replace(/"/g, '%22')}")`;
      back.classList.add('is-visible');
      if (front && front !== back) front.classList.remove('is-visible');
      currentConsoleArt = src;
    };
    image.onerror = () => { /* Keep the previous good artwork. */ };
    image.src = src;
  }
  function startConsoleArtworkLoop(game, stage) {
    stopConsoleArtworkLoop();
    const generation = consoleArtGeneration;
    const images = gameVisualSequence(game, 8);
    if (!images.length) return;
    let index = 0;
    crossfadeConsoleArt(images[0], generation);
    if (images.length < 2) return;
    consoleArtworkLoopTimer = setInterval(() => {
      if (document.hidden || !consoleUI?.classList.contains('active') || overlay?.classList.contains('open')) return;
      index = (index + 1) % images.length;
      crossfadeConsoleArt(images[index], generation);
    }, 5900);
  }

  function hybridTab(id) {
    const page=document.getElementById("page-game-details");
    if(!page) return;
    if(!["overview","media","requirements","technical"].includes(id)) return;
    currentHybridTab=id;
    page.querySelectorAll("[data-hybrid-tab]").forEach(button=>{
      const active=button.dataset.hybridTab===id;
      button.setAttribute("aria-selected",String(active));
      button.tabIndex=active?0:-1;
    });
    page.querySelectorAll("[data-hybrid-panel]").forEach(panel=>panel.hidden=panel.dataset.hybridPanel!==id);
    if(id==="requirements" && selectedGame) void hydrateGameRequirements(selectedGame);
    if (id !== "media") stopHybridCarousel();
    else if (selectedGame) startHybridCarousel(page, selectedGame);
  }
  function hybridPanel(name,content){
    return `<section class="hybrid-tab-panel" data-hybrid-panel="${name}" id="hybrid-panel-${name}" role="tabpanel" aria-labelledby="hybrid-tab-${name}" ${name!==currentHybridTab?'hidden':''}>${content}</section>`;
  }
  function hybridPlayLabel(game){
    const state=launchState(game.id);
    return state==="launching"?(launchEntry(game.id)?.phase==='pending'?'Cancel':'Launching…'):state==="running"?"Running":"Play";
  }
  function syncHybridPlay(gameId){
    const game=currentGames.find(g=>g.id===gameId);
    if(!game) return;
    document.querySelectorAll(`[data-game-launch="${gameId}"]`).forEach(b=>{
      const state=launchState(gameId);
      b.classList.toggle("is-launching",state==="launching");
      b.classList.toggle("is-launched",state==="running");
      b.dataset.launchState = state;
      b.dataset.launchPhase = launchEntry(gameId)?.phase || '';
      b.disabled=state==='launching' && launchEntry(gameId)?.phase === 'dispatched';
      const label=b.querySelector(".hybrid-play-text, .console-play-text");
      if(label) label.textContent=hybridPlayLabel(game);
      b.setAttribute("aria-busy",String(state==="launching"));
    });
    if (selectedGame?.id === gameId) refreshLiveGameDetails();
  }

  function openGameDetails(gameId) {
    const game = currentGames.find(g=>g.id===gameId);
    if (!game) return;
    selectedGame=game;
    currentHybridTab="overview";
    const page=ensureGameDetailsPage();
    page.classList.add("hybrid-game-page");
    const meta=game.metadata||{}, art=hybridCandidates(game), pref=hybridSettings(game);
    const shots=Array.isArray(meta.screenshots)?meta.screenshots:[];
    const genres=Array.isArray(meta.genres)?meta.genres:[];
    const developer=gameDeveloper(game);
    const req=meta.requirements||{};
    const exeDetails=buildExecutableDetails(game.executableInfo||{});
    const description=meta.description||meta.shortDescription||"No description is available for this game yet.";
    const nowStatus=[art.some(i=>i.landscape)?"Landscape artwork ready":"No landscape artwork",meta.logo?.url?"Original title artwork available":"Typography fallback",meta.description?"Description ready":"Description unavailable",req.minimum||req.recommended?"PC requirements ready":"Requirements pending"].join(" · ");
    const playtime=livePlaytimeLabel(game);
    const lastPlayed=activityLabel(game);
    page.innerHTML=`
      <div class="hybrid-page-ambient hybrid-art-layer" aria-hidden="true"></div>
      <div class="hybrid-page-ambient-shade" aria-hidden="true"></div>
      <div class="hybrid-page-wrap">
        <div class="hybrid-breadcrumb"><button type="button" data-goto="library">← Library</button><span>/</span><span>${escapeHTML(gameTitle(game))}</span><span class="hybrid-breadcrumb-tag">WINDOWS GAME</span></div>
        <article class="hybrid-hero" aria-label="${escapeHTML(gameTitle(game))} details">
          <div class="hybrid-hero-art hybrid-art-layer"></div>
          <div class="hybrid-hero-overlay"></div>
          <img class="hybrid-cover-fallback" alt="" hidden>
          <div class="hybrid-hero-content">
            <span class="hybrid-eyebrow"><span class="hybrid-indicator"></span> IN YOUR LIBRARY</span>
            <div class="hybrid-game-title ${meta.logo?.url ? 'has-official-logo' : ''}">
              ${meta.logo?.url?`<img class="hybrid-title-logo" src="${escapeHTML(meta.logo.url)}" alt="" decoding="async" loading="eager">`:''}
              <h1>${escapeHTML(gameTitle(game))}</h1>
            </div>
            <p class="hybrid-subline">${escapeHTML(developer)}${meta.releaseDate?` <span>•</span> ${escapeHTML(formatRelease(meta.releaseDate))}`:""}${genres.length?` <span>•</span> ${escapeHTML(genres.slice(0,2).join(" · "))}`:""}</p>
            <div class="hybrid-hero-actions">
              <button class="hybrid-play" type="button" data-game-launch="${escapeHTML(game.id)}"><svg><use href="#i-play"/></svg><span class="hybrid-play-text">${hybridPlayLabel(game)}</span></button>
              <button class="hybrid-secondary hybrid-favorite" type="button" data-hybrid-favorite="${escapeHTML(game.id)}" aria-pressed="${Boolean(game.pinned)}">${game.pinned?"♥ Favorited":"♡ Favorite"}</button>
              <button class="hybrid-secondary hybrid-more" type="button" data-hybrid-more aria-expanded="false" aria-controls="hybrid-more-menu">••• <span>More</span></button>
              <div id="hybrid-more-menu" class="hybrid-more-menu" hidden><button type="button" data-hybrid-open-tech>Executable details</button><button type="button" data-remove-game="${escapeHTML(game.id)}">Remove from library</button></div>
            </div>
            <div class="hybrid-play-meta"><span data-live-activity>${escapeHTML(lastPlayed)}</span><span>•</span><span data-live-playtime>${escapeHTML(playtime)}</span></div>
          </div>
          ${buildHeroRatingCard(game)}
          <button class="hybrid-art-open" type="button" data-hybrid-art-toggle aria-expanded="false">⚙ Customize artwork</button>
        </article>
        <div class="hybrid-art-editor" id="hybrid-art-editor" hidden>
          <div class="hybrid-editor-main"><div class="hybrid-preview-image hybrid-art-layer" aria-label="Live artwork crop preview"></div><div class="hybrid-editor-hint">LIVE CROP PREVIEW</div></div>
          <div class="hybrid-editor-controls">
            <div class="hybrid-editor-header"><b>Artwork studio</b><span data-art-status>Checking artwork…</span></div>
            <div class="hybrid-art-source-grid"><button type="button" data-art-source="auto">Auto</button>${art.map(c=>`<button type="button" data-art-source="${escapeHTML(c.id)}">${escapeHTML(c.label)}</button>`).join("")}</div>
            <div class="hybrid-editor-row"><label for="hybrid-fit">Image fit</label><select id="hybrid-fit" data-art-fit><option value="cover" ${pref.fit==="cover"?"selected":""}>Fill (crop)</option><option value="contain" ${pref.fit==="contain"?"selected":""}>Fit entire image</option><option value="blur" ${pref.fit==="blur"?"selected":""}>Blurred surroundings</option></select></div>
            <label class="hybrid-range-label" for="hybrid-focal-x">Horizontal focal point <small>Left → Right</small></label><input id="hybrid-focal-x" data-art-x type="range" min="0" max="100" value="${pref.x}">
            <label class="hybrid-range-label" for="hybrid-focal-y">Vertical focal point <small>Top → Bottom</small></label><input id="hybrid-focal-y" data-art-y type="range" min="0" max="100" value="${pref.y}">
            <label class="hybrid-range-label" for="hybrid-shade">Background darkness <small data-art-shade-value>${pref.shade}%</small></label><input id="hybrid-shade" data-art-shade type="range" min="10" max="90" value="${pref.shade}">
            <button type="button" class="hybrid-reset-art" data-art-reset>Reset artwork</button>
          </div>
        </div>
        <div class="hybrid-details-nav" role="tablist" aria-label="Game information">
          ${["overview","media","requirements","technical"].map((name,i)=>`<button type="button" role="tab" id="hybrid-tab-${name}" data-hybrid-tab="${name}" aria-controls="hybrid-panel-${name}" aria-selected="${i===0}" tabindex="${i===0?0:-1}">${name[0].toUpperCase()+name.slice(1)}</button>`).join("")}
        </div>
        <div class="hybrid-details-body">
          ${hybridPanel("overview",`<div class="hybrid-overview-grid"><section class="hybrid-content-card hybrid-overview-copy"><span class="hybrid-section-label">OVERVIEW</span><h2>About ${escapeHTML(gameTitle(game))}</h2><p class="hybrid-description" id="hybrid-description">${escapeHTML(description)}</p><button class="hybrid-read-more" type="button" data-hybrid-read-more aria-expanded="false">Read more ↓</button></section><aside class="hybrid-facts"><div class="hybrid-content-card"><small>DEVELOPER</small><b>${escapeHTML(developer)}</b></div><div class="hybrid-content-card"><small>RELEASE</small><b data-detail-release>${escapeHTML(formatRelease(meta.releaseDate))}</b></div><div class="hybrid-content-card"><small>GENRES</small><b>${escapeHTML(genres.join(" · ")||"Not available")}</b></div><div class="hybrid-content-card"><small>YOUR ACTIVITY</small><b data-live-playtime>${escapeHTML(playtime)}</b><span data-live-activity>${escapeHTML(lastPlayed)}</span></div></aside></div>${buildRatingsPanel(game)}`)}
          ${hybridPanel("media",`<div class="hybrid-section-head"><div><span class="hybrid-section-label">MEDIA</span><h2>Screenshots & artwork</h2></div><span>${shots.length} images</span></div>${shots.length?`<div class="hybrid-media-carousel" data-hybrid-carousel><div class="hybrid-media-stage"><img data-hybrid-carousel-image src="${escapeHTML(shots[0])}" alt="${escapeHTML(gameTitle(game))} screenshot preview"><div class="hybrid-media-stage-shade"></div><div class="hybrid-media-stage-copy"><span>Auto-loop gallery</span><b>${escapeHTML(gameTitle(game))}</b><small data-hybrid-carousel-count>1 / ${shots.length}</small></div></div><div class="hybrid-media-strip">${shots.map((src,i)=>`<button type="button" data-hybrid-carousel-jump="${i}" aria-label="Show screenshot ${i+1}" class="${i===0?'is-active':''}"><img src="${escapeHTML(src)}" alt="${escapeHTML(gameTitle(game))} screenshot ${i+1}" loading="lazy"></button>`).join("")}</div></div><div class="hybrid-media-grid">${shots.map((src,i)=>`<button type="button" data-hybrid-shot="${i}" aria-label="Open screenshot ${i+1}"><img src="${escapeHTML(src)}" alt="${escapeHTML(gameTitle(game))} screenshot ${i+1}" loading="lazy"><span>Open</span></button>`).join("")}</div>`:`<div class="hybrid-empty-info">No screenshots have been downloaded for this game yet.</div>`}`)}
          ${hybridPanel("requirements",`<div class="hybrid-section-head"><div><span class="hybrid-section-label">PC SPECS</span><h2>System requirements</h2></div><span>Store-provided data when available</span></div><div id="desktop-requirements-content" class="hybrid-spec-grid">${req.minimum||req.recommended?`${req.minimum?requirementCard("MINIMUM",req.minimum):""}${req.recommended?requirementCard("RECOMMENDED",req.recommended):""}`:`<p class="forge-req-unavailable">Checking available Steam specifications…</p>`}</div>`)}
          ${hybridPanel("technical",`<div class="hybrid-section-head"><div><span class="hybrid-section-label">LOCAL FILE</span><h2>Executable & title data</h2></div></div><div class="hybrid-technical-grid"><div class="hybrid-content-card"><small>PROGRAM DETAILS</small>${exeDetails?`<div class="forge-exe-details">${exeDetails}</div>`:`<p>EXE information is not available for this imported title.</p>`}</div><div class="hybrid-content-card"><small>ARTWORK & QUALITY</small><p>${escapeHTML(nowStatus)}</p><div class="hybrid-quality-line"><span>Artwork sources</span><b>${art.length?`${art.length} source${art.length===1?'':'s'}`:"Missing"}</b></div><div class="hybrid-quality-line"><span>Official title art</span><b>${meta.logo?.url ? 'Available' : 'Readable fallback'}</b></div><div class="hybrid-quality-line"><span>Review sources</span><b>${ratingsFor(game).length || 'Not available'}</b></div><div class="hybrid-quality-line"><span>Signature</span><b>${escapeHTML(game.executableInfo?.signatureStatus||"Not checked")}</b></div><p class="hybrid-notice">Signature status helps identify the signer of the executable.</p></div></div>`)}
        </div>
      </div>
      <div class="hybrid-lightbox" id="hybrid-lightbox" role="dialog" aria-modal="true" aria-label="Screenshot viewer" hidden><button type="button" data-hybrid-gallery-close aria-label="Close screenshot">×</button><button type="button" data-hybrid-gallery-step="-1" aria-label="Previous screenshot">‹</button><img alt="Game screenshot"><button type="button" data-hybrid-gallery-step="1" aria-label="Next screenshot">›</button><span data-hybrid-gallery-count></span></div>`;
    const originalTitleArt = page.querySelector('.hybrid-title-logo');
    originalTitleArt?.addEventListener('error',()=>{
      originalTitleArt.hidden = true;
      page.querySelector('.hybrid-game-title')?.classList.remove('has-official-logo');
    },{once:true});
    document.querySelectorAll(".nav-item[data-page]").forEach(b=>b.classList.remove("active"));
    document.querySelectorAll(".page-view[data-view]").forEach(v=>v.classList.toggle("active",v===page));
    crumb.textContent="Game Details";
    document.getElementById("desktop-content").scrollTop=0;
    applyHybridArt(game);
    hybridTab("overview");
    startHybridCarousel(page, game);
    syncHybridPlay(game.id);
    const desc=page.querySelector(".hybrid-description");
    if(desc && desc.textContent.length<290) page.querySelector("[data-hybrid-read-more]")?.remove();
    void hydrateMissingGameFacts(game);
  }

  function openHybridGallery(index){
    const game=selectedGame, page=document.getElementById("page-game-details");
    if(!game||!page) return;
    const shots=Array.isArray(game.metadata?.screenshots)?game.metadata.screenshots:[];
    if(!shots.length) return;
    galleryIndex=(index+shots.length)%shots.length;
    const box=page.querySelector("#hybrid-lightbox");
    if(!box) return;
    box.hidden=false;
    box.querySelector("img").src=shots[galleryIndex];
    box.querySelector("[data-hybrid-gallery-count]").textContent=`${galleryIndex+1} / ${shots.length}`;
    box.querySelector("[data-hybrid-gallery-close]")?.focus();
  }
  function closeHybridGallery(){
    const box=document.querySelector("#hybrid-lightbox");
    if(box) box.hidden=true;
  }

  function homeStatusCard(icon, title, copy, action = "") {
    return `<article class="empty-games-panel glass" role="status"><span class="empty-games-icon"><svg><use href="#i-${icon}"/></svg></span><div class="empty-games-copy"><b>${escapeHTML(title)}</b><span>${escapeHTML(copy)}</span></div>${action}</article>`;
  }

  function renderHomeLibrary(games, state = "ready", message = "") {
    const heroCard = document.querySelector("[data-view='dashboard'] .featured-game");
    const homeRow = document.querySelector("[data-view='dashboard'] .concept-library-row");
    const recentRow = document.querySelector("[data-view='dashboard'] .game-row");
    const gameCount = document.querySelector("[data-view='dashboard'] .concept-library .sort-pill");
    if (gameCount) gameCount.textContent = state === "ready" ? `${games.length} GAME${games.length===1?"":"S"}  ⌄` : "LIBRARY UNAVAILABLE";
    if (heroCard) { heroCard.classList.remove("forge-live-hero"); if (heroCard.innerHTML !== homeDefaults.hero) heroCard.innerHTML = homeDefaults.hero; }
    if (state !== "ready") {
      const note = message || "Open the FORGE desktop app to load games stored on this PC.";
      const retry = `<button class="add-game-tile" type="button" data-library-retry><svg><use href="#i-refresh"/></svg><span>Try again</span></button>`;
      if (homeRow) { homeRow.classList.add("empty-game-row", "is-unavailable"); homeRow.innerHTML = homeStatusCard("library", "Library data unavailable", note, retry); }
      if (recentRow) { recentRow.classList.add("empty-game-row", "is-unavailable"); recentRow.innerHTML = homeStatusCard("activity", "Recent activity unavailable", "FORGE could not confirm your local play history. No activity is being assumed."); }
      return;
    }
    if (!games.length) {
      const add = `<button class="add-game-tile" type="button" data-preview-empty-add><svg><use href="#i-plus"/></svg><span>Add first game</span></button>`;
      if (homeRow) { homeRow.classList.add("empty-game-row"); homeRow.classList.remove("is-unavailable"); homeRow.innerHTML = homeStatusCard("library", "Your library is empty", "Add a Windows game to build your collection. Verified cover artwork will appear here.", add); }
      if (recentRow) { recentRow.classList.add("empty-game-row"); recentRow.classList.remove("is-unavailable"); recentRow.innerHTML = homeStatusCard("gamepad", "No play activity yet", "After you add a game and launch it from FORGE, its activity will appear here."); }
      return;
    }
    const card = g => `<button class="forge-home-game glass" type="button" data-game-open="${escapeHTML(g.id)}">${gameCover(g)?`<img src="${escapeHTML(gameCover(g))}" alt="${escapeHTML(gameTitle(g))} cover" loading="lazy">`:`<span class='forge-game-placeholder' aria-label="${escapeHTML(gameTitle(g))}">${escapeHTML(gameInitial(g))}</span>`}<span><b>${escapeHTML(gameTitle(g))}</b><small>${escapeHTML(gameDeveloper(g))}</small></span></button>`;
    if (homeRow) { homeRow.classList.remove("empty-game-row", "is-unavailable"); homeRow.innerHTML = games.slice(0,6).map(card).join(""); }
    if (recentRow) {
      const recent=[...games].filter(g=>Boolean(g.lastPlayedAt)).sort((a,b)=>Date.parse(b.lastPlayedAt)-Date.parse(a.lastPlayedAt));
      if (!recent.length) { recentRow.classList.add("empty-game-row"); recentRow.classList.remove("is-unavailable"); recentRow.innerHTML = homeStatusCard("activity", "No play history reported", "Launch a game from FORGE to start building your recent activity."); }
      else { recentRow.classList.remove("empty-game-row", "is-unavailable"); recentRow.innerHTML=recent.slice(0,5).map(g=>`<button class="forge-home-game glass" type="button" data-game-open="${escapeHTML(g.id)}">${gameCover(g)?`<img src="${escapeHTML(gameCover(g))}" alt="${escapeHTML(gameTitle(g))} cover" loading="lazy">`:`<span class='forge-game-placeholder'>${escapeHTML(gameInitial(g))}</span>`}<span><b>${escapeHTML(gameTitle(g))}</b><small>${escapeHTML(gameDeveloper(g))}</small><em>Last played ${escapeHTML(formatLastPlayed(g.lastPlayedAt))}</em></span></button>`).join(""); }
    }
  }

  function normalizedGameIdentity(game) {
    const title = String(gameTitle(game) || "").toLowerCase().replace(/[™®©]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
    const exe = String(game?.exePath || "").replace(/\\/g, "/").toLowerCase().trim();
    const hash = String(game?.executableInfo?.sha256 || "").toLowerCase().trim();
    return { title, exe, hash };
  }

  function uniqueUiGames(games) {
    const out = [];
    const exe = new Set(), hash = new Set(), title = new Set();
    for (const game of Array.isArray(games) ? games : []) {
      const id = normalizedGameIdentity(game);
      if ((id.exe && exe.has(id.exe)) || (id.hash && hash.has(id.hash)) || (id.title && title.has(id.title))) continue;
      if (id.exe) exe.add(id.exe); if (id.hash) hash.add(id.hash); if (id.title) title.add(id.title);
      out.push(game);
    }
    return out;
  }

  function setConsoleBackground(game) {
    const shell = document.getElementById("console-ui");
    const bg = shell?.querySelector(".console-bg");
    if (!shell || !bg) return;
    const hero = game ? (hybridSelectedImage(game)?.url || gameBackdrop(game)) : "";
    if (hero) {
      const heroUrl = `url("${String(hero).replace(/"/g, '%22')}")`;
      shell.style.setProperty("--console-wallpaper", heroUrl);
      shell.classList.add("console-has-game-bg");
      bg.style.setProperty("background-image", heroUrl, "important");
    } else {
      shell.style.removeProperty("--console-wallpaper");
      shell.classList.remove("console-has-game-bg");
      bg.style.removeProperty("background-image");
    }
  }

  function renderConsoleLibrary(games, state = "ready") {
    const stage = document.querySelector(".console-game-stage");
    const bottom = document.querySelector(".console-bottom-line span:first-child");
    if (!stage) return;
    const clean = uniqueUiGames(games);
    if (state === "unavailable") {
      stopConsoleArtworkLoop();
      stopConsoleGameCycle();
      currentConsoleArt = "";
      selectedGame = null;
      stage.classList.remove("forge-console-has-games", "forge-console-multiple", "forge-console-single");
      stage.innerHTML = `<article class="console-feature console-empty-feature forge-console-empty" aria-label="Library data unavailable"><div class="console-feature-bg"></div><div class="console-feature-shade"></div><div class="console-feature-content"><div class="console-feature-top"><span class="console-selected-badge"><i></i> LIBRARY STATUS</span></div><div class="console-feature-title"><div class="console-empty-pad"><svg><use href="#i-library"/></svg></div><h1 id="console-game-title">LIBRARY UNAVAILABLE</h1><div class="console-game-tagline">FORGE COULD NOT READ LOCAL GAME DATA</div></div><div class="console-feature-actions"><button class="console-play" type="button" data-library-retry><span class="button-icon"><svg><use href="#i-refresh"/></svg></span>Retry</button></div></div></article>`;
      setConsoleBackground(null);
      if (bottom) bottom.innerHTML = `<i></i> LIBRARY STATUS UNKNOWN <b>·</b> RETRY`;
      return;
    }
    stage.classList.toggle("forge-console-has-games", Boolean(clean.length));
    stage.classList.toggle("forge-console-multiple", clean.length > 1);
    stage.classList.toggle("forge-console-single", clean.length === 1);
    if (!clean.length) {
      stopConsoleArtworkLoop();
      stopConsoleGameCycle();
      currentConsoleArt = "";
      consoleUI?.querySelectorAll(":scope > .forge-art-crossfade").forEach(layer => layer.classList.remove("is-visible"));
      selectedGame = null;
      stage.innerHTML = `<article class="console-feature console-empty-feature forge-console-empty" aria-label="No game added"><div class="console-feature-bg"></div><div class="console-feature-shade"></div><div class="console-feature-content"><div class="console-feature-top"><span class="console-selected-badge"><i></i> LIBRARY</span></div><div class="console-feature-title"><div class="console-empty-pad"><svg><use href="#i-gamepad"/></svg></div><h1 id="console-game-title">NO GAME ADDED</h1><div class="console-game-tagline">ADD A WINDOWS GAME TO SEE IT HERE</div></div><div class="console-feature-actions"><button class="console-play" type="button" data-preview-empty-add><span class="button-icon"><svg><use href="#i-plus"/></svg></span>Add a Game</button></div></div></article>`;
      setConsoleBackground(null);
      if (bottom) bottom.innerHTML = `<i></i> LIBRARY EMPTY <b>·</b> READY`;
      return;
    }
    const selectedId = selectedGame?.id;
    const g = clean.find(x => x.id === selectedId) || clean[0];
    selectedGame = g;
    const hero = gameBackdrop(g);
    const identity = executablePresentation(g);
    const meta = g.metadata || {};
    const genres = Array.isArray(meta.genres) ? meta.genres.slice(0,2).join(" · ") : "";
    const release = meta.releaseDate ? formatRelease(meta.releaseDate) : "";
    const facts = []; // Console home is deliberately title + actions only.
    const currentKey = normalizedGameIdentity(g);
    const railGames = clean.filter(x => {
      if (x.id === g.id) return false;
      const k = normalizedGameIdentity(x);
      return !((k.exe && currentKey.exe && k.exe === currentKey.exe) || (k.hash && currentKey.hash && k.hash === currentKey.hash) || (k.title && currentKey.title && k.title === currentKey.title));
    });
    const rail = railGames.length > 0 ? `<div class="console-game-rail" aria-label="Other games in your library"><div class="console-rail-label"><svg><use href="#i-library"/></svg><span>More games</span></div><div class="console-rail-track">${railGames.map(x=>`<button type="button" class="console-cover" data-game="${escapeHTML(x.id)}" aria-label="Select ${escapeHTML(gameTitle(x))}">${gameCover(x)?`<img src="${escapeHTML(gameCover(x))}" alt="" loading="eager">`:"<span class='forge-game-placeholder'>${escapeHTML(gameInitial(x))}</span>"}<small>${escapeHTML(gameTitle(x))}</small></button>`).join("")}</div></div>` : "";
    stage.innerHTML = `<article class="console-feature forge-console-live" data-console-feature-id="${escapeHTML(g.id)}"><div class="console-feature-bg"></div><div class="console-feature-shade"></div><div class="console-feature-content"><div class="console-feature-top"><span class="console-selected-badge"><i></i> YOUR LIBRARY</span></div><div class="console-feature-title"><h1 id="console-game-title">${escapeHTML(identity.title)}</h1></div><div class="console-feature-actions"><button class="console-play" type="button" data-game-launch="${escapeHTML(g.id)}"><span class="button-icon"><svg><use href="#i-play"/></svg></span><span class="console-play-text">${hybridPlayLabel(g)}</span></button><button class="console-view" type="button" data-console-game-details="${escapeHTML(g.id)}"><span class="button-icon"><svg><use href="#i-library"/></svg></span>View Game</button></div></div></article>${rail}`;
    setConsoleBackground(g);
    const bg = stage.querySelector('.console-feature-bg');
    if (bg) {
      if (hero) {
        const heroUrl = `url("${String(hero).replace(/"/g,'%22')}")`;
        bg.style.setProperty('--console-hero', heroUrl);
        bg.style.setProperty("background-image", heroUrl, "important");
      } else {
        bg.style.removeProperty('--console-hero');
        bg.style.backgroundImage = '';
      }
      triggerUiSwapAnimation(stage.querySelector('.console-feature'), 'forge-swap-in');
      startConsoleArtworkLoop(g, stage);
    }
    if (bottom) bottom.innerHTML = `<i></i> LIBRARY READY`;
    syncHybridPlay(g.id);
  }

  function renderLibraryUnavailable(message) {
    const grid = document.querySelector("#page-library .library-grid");
    const count = document.querySelector("#page-library .tab-strip button:first-child span");
    if (count) count.textContent = "—";
    if (grid) {
      grid.classList.add("empty-library-grid", "is-unavailable");
      grid.innerHTML = `<article class="library-empty-state panel glass" role="status"><span class="empty-games-icon"><svg><use href="#i-library"/></svg></span><h2>Library data unavailable</h2><p>${escapeHTML(message || "FORGE could not read the local library. Your stored games have not been changed.")}</p><button class="primary-action" type="button" data-library-retry><svg><use href="#i-refresh"/></svg> Try again</button></article>`;
    }
    renderHomeLibrary([], "unavailable", message);
    renderConsoleLibrary([], "unavailable");
  }

  async function refreshLibraryScreen() {
    const api = window.forge;
    if (!api?.listGames) {
      renderLibraryUnavailable("Open the FORGE desktop app to load games stored on this PC.");
      return;
    }
    try {
      const games = await api.listGames();
      const rawGames = Array.isArray(games) ? games : [];
      currentGames = uniqueUiGames(rawGames);
      const grid = document.querySelector("#page-library .library-grid");
      const count = document.querySelector("#page-library .tab-strip button:first-child span");
      if (count) count.textContent = String(currentGames.length);
      if (grid) {
        grid.classList.remove("is-unavailable");
        if (currentGames.length) {
          grid.classList.remove("empty-library-grid");
          grid.innerHTML = currentGames.map(game => `<button type="button" class="forge-library-card panel glass" data-game-open="${escapeHTML(game.id)}">${gameCover(game)?`<img src="${escapeHTML(gameCover(game))}" alt="${escapeHTML(gameTitle(game))} cover" loading="lazy">`:`<div class="forge-game-placeholder" aria-label="${escapeHTML(gameTitle(game))}">${escapeHTML(gameInitial(game))}</div>`}<div class="forge-library-card-copy"><b>${escapeHTML(gameTitle(game))}</b><small>${escapeHTML(gameDeveloper(game))}</small><span>${escapeHTML(game.metadata?.releaseDate || "Release date not reported")}</span></div></button>`).join("");
        } else {
          grid.classList.add("empty-library-grid");
          grid.innerHTML = `<article class="library-empty-state panel glass" role="status"><span class="empty-games-icon"><svg><use href="#i-library"/></svg></span><h2>Your library is empty</h2><p>No verified games have been added to this FORGE library yet. Add a Windows executable to get started.</p><button class="primary-action" type="button" data-preview-empty-add><svg><use href="#i-plus"/></svg> Add a Game</button></article>`;
        }
      }
      renderHomeLibrary(currentGames);
      renderConsoleLibrary(currentGames);
    } catch {
      renderLibraryUnavailable("FORGE could not read the local library. Your stored games have not been changed.");
    }
  }

  function buildExecutableDetails(info = {}) {
    const rows = [
      ["Product", info.productName || info.fileDescription],
      ["Detected game", info.detectedGameName || info.productName || info.fileDescription],
      ["Developer / publisher", info.detectedDeveloper || info.companyName],
      ["Product version", info.productVersion],
      ["File version", info.fileVersion],
      ["Original file", info.originalFilename || info.fileName],
      ["Internal name", info.internalName],
      ["Language", info.language],
      ["File size", formatBytes(info.fileSize)],
      ["Digital signature", info.signatureStatus],
      ["Signer", info.signerSubject],
      ["Certificate issuer", info.signerIssuer],
      ["SHA-256", info.sha256]
    ].filter(([, value]) => value);
    return rows.map(([label, value]) => `<div class="forge-exe-row"><span>${escapeHTML(label)}</span><b title="${escapeHTML(value)}">${escapeHTML(value)}</b></div>`).join("");
  }

  let addGameFlowOpen = false;

  async function handleAddGame() {
    if (addGameFlowOpen) return;
    addGameFlowOpen = true;
    const api = window.forge;
    if (!api || typeof api.beginAddGame !== "function" || typeof api.orbitSearch !== "function" || typeof api.orbitChoose !== "function" || typeof api.orbitCommit !== "function") {
      showToast("Add Game is only available in the FORGE desktop app.");
      addGameFlowOpen = false;
      return;
    }

    let pendingId = null;
    let requestId = 0;
    let latestRequestId = -1;
    let allOptions = [];
    let removeProgress = null;
    let closed = false;

    const closeDialog = async (cancel = true) => {
      if (closed) return;
      closed = true;
      removeProgress?.();
      document.querySelector(".forge-add-overlay")?.remove();
      addGameFlowOpen = false;
      if (cancel && pendingId && api.orbitCancel) {
        try { await api.orbitCancel(pendingId); } catch { /* ignore cleanup errors */ }
      }
    };

    try {
      showToast("Select the game executable…");
      const begun = await api.beginAddGame();
      if (!begun || begun.status === "cancelled") { addGameFlowOpen = false; return; }
      if (begun.status === "exists") {
        showToast(begun?.game?.name ? `Already in library: ${begun.game.name}` : "That executable is already in your library.");
        addGameFlowOpen = false;
        return;
      }
      if (begun.status !== "ready" || !begun.pendingId) throw new Error("Could not start Add Game.");
      pendingId = begun.pendingId;

      const overlayEl = document.createElement("div");
      overlayEl.className = "forge-add-overlay";
      overlayEl.innerHTML = `
        <section class="forge-add-dialog glass" role="dialog" aria-modal="true" aria-label="Add Game">
          <header><div><span class="eyebrow-small">ADD TO LIBRARY</span><h2>Add Game</h2></div><button class="forge-add-close" type="button" aria-label="Close">×</button></header>
          <div class="forge-exe-summary">
            <div class="forge-exe-heading"><span>Selected game file</span><b>${escapeHTML(begun.exeFile || "game.exe")}</b></div>
            ${begun.executableInfo ? `<div class="forge-exe-quick"><span>${escapeHTML(begun.executableInfo.detectedGameName || begun.executableInfo.productName || begun.executableInfo.fileDescription || "Program detected")}</span><b>${escapeHTML(begun.executableInfo.signatureStatus || "Signature status unavailable")}</b></div><details><summary>View executable properties</summary><div class="forge-exe-details">${buildExecutableDetails(begun.executableInfo)}</div></details>` : ""}
          </div>
          <div class="forge-search-row">
            <input class="forge-game-name" type="text" maxlength="120" value="${escapeHTML(begun.suggestedName || "")}" placeholder="Game name" autocomplete="off" spellcheck="false">
            <button class="forge-search-button" type="button">Search</button>
          </div>
          <div class="forge-search-status">Game name suggested automatically. Edit it if needed, then Search.</div>
          <div class="forge-result-tabs" hidden><button class="active" type="button" data-tab="best">Best matches</button><button type="button" data-tab="all">All results</button></div>
          <div class="forge-results"></div>
          <button class="forge-view-all" type="button" hidden>View All</button>
          <section class="forge-artwork-review" hidden aria-live="polite"></section>
          <div class="forge-add-progress" hidden><div><b>Adding game…</b><span class="forge-progress-detail">Preparing details</span></div><div class="forge-progress-track"><i></i></div></div>
        </section>`;
      document.body.appendChild(overlayEl);

      const dialog = overlayEl.querySelector(".forge-add-dialog");
      const input = overlayEl.querySelector(".forge-game-name");
      const searchButton = overlayEl.querySelector(".forge-search-button");
      const status = overlayEl.querySelector(".forge-search-status");
      const results = overlayEl.querySelector(".forge-results");
      const viewAll = overlayEl.querySelector(".forge-view-all");
      const tabs = overlayEl.querySelector(".forge-result-tabs");
      const progress = overlayEl.querySelector(".forge-add-progress");
      const progressDetail = overlayEl.querySelector(".forge-progress-detail");
      const progressBar = overlayEl.querySelector(".forge-progress-track i");
      const artworkReview = overlayEl.querySelector(".forge-artwork-review");
      let selectedCoverIndex = null;
      let artworkLoaded = false;

      const renderArtworkReview = loaded => {
        const choices = Array.isArray(loaded.coverChoices) ? loaded.coverChoices : [];
        selectedCoverIndex = choices.length ? 0 : null;
        artworkLoaded = true;
        overlayEl.querySelector(".forge-search-row").hidden = true;
        status.hidden = true;
        tabs.hidden = true;
        results.hidden = true;
        viewAll.hidden = true;
        artworkReview.hidden = false;
        const choiceCards = choices.map(choice => `
          <button class="forge-artwork-option${choice.index === selectedCoverIndex ? " is-selected" : ""}" type="button" data-orbit-cover-option="${Number(choice.index)}" aria-pressed="${choice.index === selectedCoverIndex}">
            <span class="forge-artwork-option-image"><img src="${escapeHTML(choice.preview)}" alt="Artwork option ${Number(choice.index) + 1}" loading="lazy"></span>
            <span class="forge-artwork-option-copy"><b>${choice.index === 0 ? "Recommended" : `Option ${Number(choice.index) + 1}`}</b><small>${escapeHTML(choice.source || "Verified source")}${choice.width && choice.height ? ` · ${Number(choice.width)} × ${Number(choice.height)}` : ""}</small></span>
            <span class="forge-artwork-check" aria-hidden="true">✓</span>
          </button>`).join("");
        artworkReview.innerHTML = `
          <div class="forge-artwork-heading"><div><span class="eyebrow-small">PERSONALIZE YOUR LIBRARY</span><h3>Choose your cover artwork</h3><p>${escapeHTML(loaded.title || "Selected game")} · You can change this later in Game Details.</p></div><span class="forge-artwork-count">${choices.length ? `${choices.length} VERIFIED OPTION${choices.length === 1 ? "" : "S"}` : "NO COVER FOUND"}</span></div>
          ${choices.length ? `<div class="forge-artwork-grid">${choiceCards}</div><p class="forge-artwork-note">The recommended image is ranked by orientation and resolution. Only validated images from the selected game's metadata sources are shown.</p>` : `<div class="forge-artwork-empty"><span class="empty-games-icon"><svg><use href="#i-image"/></svg></span><div><b>No verified cover was found</b><small>You can still add the game. Its artwork can be adjusted later from Game Details.</small></div></div>`}
          <div class="forge-artwork-actions"><button class="forge-artwork-back" type="button" data-orbit-artwork-back>Back to matches</button><button class="forge-artwork-confirm" type="button" data-orbit-artwork-confirm>${choices.length ? "Add Game with this cover" : "Add Game without a cover"}</button></div>`;
      };

      const renderOptions = (showAll = false) => {
        const shown = showAll ? allOptions : allOptions.slice(0, 3);
        results.innerHTML = shown.map(option => `
          <button type="button" class="forge-game-result" data-option-index="${Number(option.index)}">
            ${option.thumbnail ? `<img src="${escapeHTML(option.thumbnail)}" alt="">` : `<span class="forge-result-placeholder">N</span>`}
            <span class="forge-result-copy"><b>${escapeHTML(option.title)}</b><small>${escapeHTML([option.provider, `${option.matchPercent}% match`].filter(Boolean).join(" · "))}</small></span>
            <span class="forge-result-select">Select</span>
          </button>`).join("");
        viewAll.hidden = showAll || allOptions.length <= 3;
        tabs.hidden = !showAll;
        if (showAll) tabs.querySelectorAll("button").forEach(btn => btn.classList.toggle("active", btn.dataset.tab === "all"));
      };

      const search = async () => {
        const query = input.value.trim();
        if (query.length < 2) { status.textContent = "Enter at least 2 characters."; input.focus(); return; }
        const current = ++requestId;
        searchButton.disabled = true;
        status.textContent = "Searching…";
        results.innerHTML = "";
        viewAll.hidden = true;
        tabs.hidden = true;
        const outcome = await api.orbitSearch(pendingId, query, current);
        if (current !== requestId || outcome?.status === "superseded") return;
        searchButton.disabled = false;
        if (outcome?.status !== "done") {
          status.textContent = outcome?.message || "Search failed. Try another name.";
          return;
        }
        latestRequestId = outcome.requestId;
        allOptions = Array.isArray(outcome.options) ? outcome.options : [];
        status.textContent = outcome.message || (allOptions.length ? `${allOptions.length} result${allOptions.length === 1 ? "" : "s"} found. Select the correct game.` : "No matching game found.");
        renderOptions(false);
      };

      searchButton.addEventListener("click", () => void search());
      input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); void search(); } });
      overlayEl.querySelector(".forge-add-close").addEventListener("click", () => void closeDialog(true));
      overlayEl.addEventListener("click", event => { if (event.target === overlayEl) void closeDialog(true); });
      viewAll.addEventListener("click", () => renderOptions(true));
      tabs.addEventListener("click", event => {
        const tab = event.target.closest("button[data-tab]");
        if (!tab) return;
        if (tab.dataset.tab === "best") { tabs.hidden = true; renderOptions(false); }
        else renderOptions(true);
      });

      removeProgress = api.onOrbitProgress?.(update => {
        if (!update || update.pendingId !== pendingId) return;
        const stageText = { details: "Downloading game details", cover: "Downloading artwork", logo: "Checking original title artwork", screenshots: "Downloading screenshots", saving: "Saving to Library" }[update.stage] || "Adding game";
        progressDetail.textContent = update.detail || stageText;
        const pct = { details: 20, cover: 46, logo: 60, screenshots: 76, saving: 90 }[update.stage] || 12;
        progressBar.style.width = `${pct}%`;
      });

      results.addEventListener("click", async event => {
        const row = event.target.closest(".forge-game-result[data-option-index]");
        if (!row || latestRequestId < 0) return;
        const index = Number(row.dataset.optionIndex);
        dialog.classList.add("is-loading");
        input.disabled = true; searchButton.disabled = true; results.style.display = "none"; viewAll.hidden = true; tabs.hidden = true;
        progress.hidden = false; progressBar.style.width = "10%"; status.textContent = "";
        progress.querySelector("b").textContent = "Preparing game details…";
        try {
          const selected = await api.orbitChoose(pendingId, latestRequestId, index);
          if (selected?.status !== "loaded") throw new Error(selected?.reasons?.[0] || "Could not load the selected game.");
          progress.hidden = true;
          dialog.classList.remove("is-loading");
          results.style.display = "grid";
          renderArtworkReview(selected);
        } catch (error) {
          dialog.classList.remove("is-loading"); input.disabled = false; searchButton.disabled = false; results.style.display = "grid"; progress.hidden = true;
          status.textContent = error?.message || "Could not load the selected game.";
          renderOptions(false);
        }
      });

      artworkReview.addEventListener("click", async event => {
        const option = event.target.closest("[data-orbit-cover-option]");
        if (option) {
          selectedCoverIndex = Number(option.dataset.orbitCoverOption);
          artworkReview.querySelectorAll("[data-orbit-cover-option]").forEach(card => {
            const selected = Number(card.dataset.orbitCoverOption) === selectedCoverIndex;
            card.classList.toggle("is-selected", selected);
            card.setAttribute("aria-pressed", String(selected));
          });
          return;
        }
        if (event.target.closest("[data-orbit-artwork-back]")) {
          artworkLoaded = false;
          artworkReview.hidden = true;
          overlayEl.querySelector(".forge-search-row").hidden = false;
          status.hidden = false;
          results.hidden = false;
          input.disabled = false; searchButton.disabled = false;
          results.style.display = "grid";
          renderOptions(false);
          status.textContent = "Choose a different match, or select this game's artwork.";
          return;
        }
        if (!event.target.closest("[data-orbit-artwork-confirm]") || !artworkLoaded) return;
        const confirm = artworkReview.querySelector("[data-orbit-artwork-confirm]");
        confirm.disabled = true;
        progress.hidden = false;
        progressBar.style.width = "90%";
        progressDetail.textContent = "Saving selected artwork and game details";
        artworkReview.hidden = true;
        try {
          const committed = await api.orbitCommit(pendingId, selectedCoverIndex);
          if (committed?.status !== "accepted") throw new Error(committed?.reasons?.[0] || "Could not add the selected game.");
          progressBar.style.width = "100%";
          progressDetail.textContent = "Added to Library";
          pendingId = null;
          await refreshLibraryScreen();
          showToast(`Added: ${committed.game?.metadata?.title || committed.game?.name || "game"}`);
          setTimeout(() => void closeDialog(false), 450);
        } catch (error) {
          progress.hidden = true;
          artworkReview.hidden = false;
          confirm.disabled = false;
          status.hidden = false;
          status.textContent = error?.message || "Could not save the game.";
        }
      });


      input.focus();
      input.select();
    } catch (err) {
      await closeDialog(true);
      showToast(err?.message || "Add Game failed.");
    }
  }

  function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  }

  function accentSwatchHTML(prefix = "desktop") {
    const current = window.FORGESettingsStore.get("accent") || "red";
    return `<div class="accent-choices" role="group" aria-label="Accent color">${["red","cyan","blue","violet","amber","emerald","rose"].map(key =>
      `<button type="button" class="accent-${key}${key === current ? " selected-accent" : ""}" data-setting-accent="${key}" aria-label="${ACCENTS[key].name}" aria-pressed="${key === current}" title="${ACCENTS[key].name}"><span class="sr-only">${ACCENTS[key].name}</span></button>`
    ).join("")}</div>`;
  }

  function settingControlMarkup(field, prefix) {
    const store = window.FORGESettingsStore;
    const value = store.get(field.key);
    const key = escapeHTML(field.key);
    const label = escapeHTML(field.label);
    const id = `setting-${prefix}-${key.replace(/[^a-z0-9_-]/gi, "-")}`;
    if (field.type === "accent") return accentSwatchHTML(prefix);
    if (field.type === "toggle") {
      const enabled = value === true;
      return `<button type="button" class="mock-toggle setting-toggle${prefix === "console" ? " console-setting-toggle" : ""}${enabled ? " enabled" : ""}" data-setting-key="${key}" role="switch" aria-checked="${enabled}" aria-label="${label}" title="${label}"></button>`;
    }
    if (field.type === "select") {
      const choices = field.options.map(option => `<option value="${escapeHTML(option.value)}"${String(option.value) === String(value) ? " selected" : ""}>${escapeHTML(option.label)}</option>`).join("");
      return `<select id="${id}" class="setting-select${prefix === "console" ? " console-setting-select" : ""}" data-setting-key="${key}" aria-label="${label}">${choices}</select>`;
    }
    if (field.type === "text") {
      return `<input id="${id}" class="setting-input" type="text" maxlength="${field.maxLength || 40}" data-setting-key="${key}" value="${escapeHTML(value)}" aria-label="${label}" autocomplete="off" spellcheck="false">`;
    }
    if (field.type === "range") {
      return `<div class="setting-range"><input id="${id}" type="range" min="${field.min}" max="${field.max}" step="${field.step}" value="${Number(value)}" data-setting-key="${key}" aria-label="${label}"><output for="${id}" data-range-output="${key}">${Number(value)} ${escapeHTML(field.unit || "")}</output></div>`;
    }
    if (field.type === "action") {
      return `<button type="button" class="setting-action-button" data-setting-action="${escapeHTML(field.action)}">${escapeHTML(field.actionLabel || "Open")}</button>`;
    }
    if (field.type === "info") {
      return `<span class="setting-value-badge">${escapeHTML(field.value || "Not available")}</span>`;
    }
    return "";
  }

  function rowMarkup(field, prefix = "console") {
    const key = escapeHTML(field.key || "info");
    const label = escapeHTML(field.label);
    const description = escapeHTML(field.description || "");
    const control = settingControlMarkup(field, prefix);
    const typeClass = field.type ? ` setting-type-${field.type}` : "";
    const nativeNote = field.native ? `<small class="setting-integration-note">Windows integration pending</small>` : "";
    return `<div class="console-setting-row setting-line settings-field${typeClass}" data-setting-row="${key}"><span class="setting-copy"><b>${label}</b><small>${description}</small>${nativeNote}</span><span class="setting-control">${control}</span></div>`;
  }

  function settingsToolsMarkup(prefix) {
    return `<div class="settings-tools" role="group" aria-label="Settings file and reset actions"><div class="settings-save-status" data-settings-status><span class="status-dot"></span><span>${escapeHTML(window.FORGESettingsStore.statusLabel())}</span></div><div class="settings-tool-actions"><button type="button" data-setting-action="export">Export JSON</button><button type="button" data-setting-action="import">Import JSON</button><button type="button" class="settings-reset-action" data-setting-action="reset">Reset defaults</button></div><input class="settings-import-file" type="file" accept="application/json,.json" aria-label="Import FORGE settings file" hidden></div>`;
  }

  function settingsRuntimeNote() {
    return `<p class="settings-runtime-note">Preferences save automatically. Accent color and reduced motion apply immediately; Windows startup, network, updater and streaming preferences are saved for their native services.</p>`;
  }

  function forgeAppearanceCard() {
    return `<section class="forge-appearance-card" aria-label="FORGE visual identity"><div class="forge-appearance-emblem"><svg class="forge-mark-svg" viewBox="0 0 160 160" aria-hidden="true"><use href="#i-forge-mark"></use></svg></div><div class="forge-appearance-copy"><span class="eyebrow-small">FORGE DESIGN SYSTEM</span><h4>Forged steel. Live accent.</h4><p>The desktop uses one focused graphite-and-steel visual system. Choose an accent below to recolor the live interface.</p><div class="forge-appearance-tags"><span>OBSIDIAN</span><span>BRUSHED STEEL</span><span>LIVE ACCENT</span></div></div></section>`;
  }

  function renderSettingsSection(section) {
    activeSettings = settingsSections[section] ? section : "Appearance";
    const data = settingsSections[activeSettings];
    overlayTitle.textContent = "Settings";
    const rows = data.rows.map(field => rowMarkup(field, "console")).join("");
    const statusCard = activeSettings === "Appearance" ? `<article class="settings-info-card"><div><span class="eyebrow-small">SETTINGS ENGINE</span><h4>Preferences are saved automatically</h4><p>Changes persist on this device in the FORGE Desktop workspace. Native Windows and streaming actions remain separate integrations.</p></div><div class="settings-info-meta"><span>STORAGE</span><b data-settings-storage>${escapeHTML(window.FORGESettingsStore.statusLabel())}</b><span>CONFIG VERSION</span><b>1 · Migratable</b></div></article>` : "";
    overlayContent.innerHTML = `<div class="console-settings-layout"><nav class="console-settings-nav" aria-label="Console settings">${Object.keys(settingsSections).map(name => `<button type="button" data-settings-tab="${escapeHTML(name)}" class="${name === activeSettings ? "active" : ""}" aria-current="${name === activeSettings ? "page" : "false"}"><svg aria-hidden="true"><use href="#${name === "Network" ? "i-network" : name === "Streaming" ? "i-stream" : name === "Updates" ? "i-download" : name === "Privacy & security" ? "i-shield" : name === "General" ? "i-sliders" : "i-monitor"}"/></svg>${escapeHTML(name)}</button>`).join("")}</nav><div class="console-settings-content"><span class="eyebrow-small">${escapeHTML(data.kicker)}</span><h3>${escapeHTML(data.title)}</h3><p>${escapeHTML(data.desc)}</p><div class="settings-fields">${rows}</div>${settingsRuntimeNote()}${settingsToolsMarkup("console")}${statusCard}</div></div>`;
  }

  function renderDesktopSettings(section) {
    activeDesktopSettings = settingsSections[section] ? section : "Appearance";
    const data = settingsSections[activeDesktopSettings];
    document.querySelectorAll(".settings-nav button").forEach(button => {
      button.classList.toggle("active", button.dataset.desktopSetting === activeDesktopSettings);
      if (button.dataset.desktopSetting === activeDesktopSettings) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    const target = document.querySelector(".settings-content");
    if (!target) return;
    const rows = data.rows.map(field => rowMarkup(field, "desktop")).join("");
    const statusCard = activeDesktopSettings === "Appearance" ? `<article class="panel glass setting-card settings-info-card"><div class="settings-info-main"><div class="panel-head"><div><span class="eyebrow-small">SETTINGS ENGINE</span><h3>Preferences & storage</h3></div><span class="tiny-tag">AUTOSAVE</span></div><p>Settings are validated, versioned and saved as you change them. Import/export makes your profile portable.</p><div class="connection-stats settings-system-stats"><div><span>APP PACKAGE</span><b>0.0.7 · FORGE Prototype</b></div><div><span>STORAGE</span><b data-settings-storage>${escapeHTML(window.FORGESettingsStore.statusLabel())}</b></div><div><span>NATIVE SERVICES</span><b>Host services</b></div></div></div></article>` : "";
    target.innerHTML = `${activeDesktopSettings === "Appearance" ? forgeAppearanceCard() : ""}<article class="panel glass setting-card"><div class="panel-head"><div><span class="eyebrow-small">${escapeHTML(data.kicker)}</span><h3>${escapeHTML(data.title)}</h3></div><span class="tiny-tag">${activeDesktopSettings === "Appearance" ? "LIVE PREFERENCES" : "AUTOSAVE"}</span></div><div class="settings-fields">${rows}</div>${settingsRuntimeNote()}</article>${statusCard}${settingsToolsMarkup("desktop")}`;
    refreshSettingsStatus();
  }

  function refreshSettingsStatus() {
    const store = window.FORGESettingsStore;
    document.querySelectorAll("[data-settings-status]").forEach(node => {
      const span = node.querySelector("span:last-child");
      if (span) span.textContent = store.statusLabel();
      node.classList.toggle("storage-warning", store.backend === "memory");
      node.title = store.lastError || "FORGE preferences save automatically.";
    });
    document.querySelectorAll("[data-settings-storage]").forEach(node => node.textContent = store.statusLabel());
  }

  function updateProfileName() {
    const name = window.FORGESettingsStore.get("profileName") || "Player One";
    const topName = document.querySelector(".top-user b");
    const avatar = document.querySelector(".top-avatar");
    if (topName) topName.textContent = name;
    if (avatar) avatar.textContent = (Array.from(name.trim())[0] || "N").toLocaleUpperCase();
  }

  function qualityIndexFromSettings() {
    const resolution = window.FORGESettingsStore.get("resolution");
    const frameRate = window.FORGESettingsStore.get("frameRate");
    const label = `${resolution} · ${frameRate} fps`;
    const exact = qualityChoices.indexOf(label);
    if (exact >= 0) return exact;
    const fallback = qualityChoices.findIndex(item => item.startsWith(`${resolution} ·`));
    return fallback >= 0 ? fallback : 1;
  }

  function updateQualityLabel() {
    selectedQuality = qualityIndexFromSettings();
    const label = document.getElementById("console-quality-label");
    if (label) label.textContent = qualityChoices[selectedQuality];
    document.querySelectorAll(".quality-option").forEach(option => {
      const title = option.querySelector("b")?.textContent.trim() || "";
      const resolution = title;
      const frameText = option.querySelector("small")?.textContent || "";
      const matchesFps = frameText.includes("30–60") ? window.FORGESettingsStore.get("frameRate") === "60" : frameText.includes(`${window.FORGESettingsStore.get("frameRate")} frames/sec`);
      option.classList.toggle("selected", resolution === window.FORGESettingsStore.get("resolution") && matchesFps);
    });
  }

  function applyForgeAppearance() {
    // FORGE uses one designed desktop appearance. Legacy theme values remain
    // readable in old config files, but are intentionally not exposed as a setting.
    document.documentElement.dataset.theme = "forge";
    document.documentElement.dataset.forgeSurface = "obsidian-steel";
  }

  function applyReducedMotion(enabled) {
    document.documentElement.classList.toggle("reduced-motion", enabled === true);
  }

  function applyStoredSettings() {
    const store = window.FORGESettingsStore;
    applyForgeAppearance();
    applyAccent(store.get("accent"), false);
    applyReducedMotion(store.get("reducedMotion"));
    updateProfileName();
    updateQualityLabel();
    applyControllerLayout();
    refreshSettingsStatus();
  }

  async function commitSetting(key, value, options = {}) {
    const store = window.FORGESettingsStore;
    const result = await store.set(key, value);
    // Keep the saved quality pair on one of the host's supported presets.
    if (key === "resolution") {
      await store.set("frameRate", value === "720p" ? "30" : "60");
    } else if (key === "frameRate") {
      const pairedResolution = String(value) === "30" ? "720p" : (store.get("resolution") === "720p" ? "1080p" : store.get("resolution"));
      if (pairedResolution !== store.get("resolution")) await store.set("resolution", pairedResolution);
    }
    applyStoredSettings();
    if (key === "profileName") {
      document.querySelectorAll('[data-setting-key="profileName"]').forEach(input => {
        if (document.activeElement !== input) input.value = store.get("profileName");
      });
    }
    if (options.render) {
      renderDesktopSettings(activeDesktopSettings);
      if (overlay && !overlay.hasAttribute("hidden")) renderSettingsSection(activeSettings);
    }
    if (options.silent) return result;
    if (!result.ok && result.backup) {
      showToast("App storage unavailable — a browser backup was saved");
    } else if (!result.ok || store.backend === "memory") {
      showToast("Storage unavailable — changes apply for this session only");
    } else if (key === "startWithWindows" || key === "minimizeToTray") {
      showToast("Preference saved; Windows shell integration is not connected yet");
    } else if (["connectionMode", "relayFallback", "pairingCodeLifetime", "resolution", "frameRate", "bitrateMbps", "encoder", "audioCapture", "adaptiveQuality", "requireDeviceApproval", "encryptSessions", "diagnosticLogging", "shareCrashReports", "updateChannel", "automaticUpdateChecks"].includes(key)) {
      showToast("Preference saved locally; its native service is not connected in this package");
    } else {
      showToast("Preference saved on this device");
    }
    return result;
  }

  function downloadSettings() {
    const payload = window.FORGESettingsStore.exportPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `forge-settings-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.style.display = "none";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("Settings exported as a JSON backup");
  }

  async function handleSettingsImport(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new Error("Settings file must be smaller than 1 MB.");
      const payload = JSON.parse(await file.text());
      if (!payload || payload.app !== "FORGE" || payload.schemaVersion !== 1 || !payload.settings || typeof payload.settings !== "object" || Array.isArray(payload.settings)) {
        throw new Error("This is not a supported FORGE settings backup.");
      }
      if (!confirm("Import these FORGE settings? Your current preferences will be replaced.")) return;
      const result = await window.FORGESettingsStore.replace(payload.settings);
      if (!result.ok && !result.backup && window.FORGESettingsStore.backend === "memory") throw new Error("Settings were loaded for this session but could not be saved.");
      applyStoredSettings();
      renderDesktopSettings(activeDesktopSettings);
      if (overlay && !overlay.hasAttribute("hidden")) renderSettingsSection(activeSettings);
      showToast(!result.ok && result.backup ? "Imported; browser backup saved because app storage failed" : "Settings imported and validated");
    } catch (error) {
      showToast(error && error.message ? error.message : "Could not import the settings file");
    } finally {
      input.value = "";
    }
  }

  async function handleSettingsAction(button) {
    const action = button.dataset.settingAction;
    if (action === "export") {
      downloadSettings();
    } else if (action === "import") {
      const input = button.closest(".settings-tools")?.querySelector(".settings-import-file");
      input?.click();
    } else if (action === "reset") {
      if (!confirm("Reset every FORGE preference to its default? This cannot be undone unless you exported a backup.")) return;
      const result = await window.FORGESettingsStore.reset();
      applyStoredSettings();
      renderDesktopSettings(activeDesktopSettings);
      if (overlay && !overlay.hasAttribute("hidden")) renderSettingsSection(activeSettings);
      showToast(result.ok ? "All settings reset to defaults" : result.backup ? "Defaults saved to browser backup; app storage unavailable" : "Defaults restored for this session; storage is unavailable");
    } else if (action === "check-updates") {
      openConsolePanel("updates");
    } else if (action === "export-diagnostics") {
      try {
        if (typeof window.forge?.exportDiagnostics !== "function") throw new Error("Diagnostics export is unavailable in this build.");
        const result = await window.forge.exportDiagnostics();
        showToast(result?.status === "saved" ? "Redacted diagnostics bundle saved locally" : result?.status === "cancelled" ? "Diagnostics export cancelled" : "Diagnostics export unavailable");
      } catch (error) {
        showToast(error?.message || "Could not export diagnostics");
      }
    }
  }

  function usableGameRatings(game) {
    return (Array.isArray(game?.metadata?.ratings) ? game.metadata.ratings : []).filter(r => {
      const display = String(r?.display || "").trim();
      const score = Number(r?.score), outOf = Number(r?.outOf);
      if (/^0(?:\.0+)?%?$/.test(display)) return false;
      if (Number.isFinite(score) && Number.isFinite(outOf) && outOf > 0 && score <= 0) return false;
      return Boolean(display || (Number.isFinite(score) && Number.isFinite(outOf) && outOf > 0));
    });
  }

  function openConsoleGameDetails(gameId) {
    const game = currentGames.find(g => g.id === gameId) || selectedGame;
    if (!game || !overlay || !overlayContent || !overlayTitle) return;
    selectedGame = game;
    const meta = game.metadata || {};
    const hero = gameBackdrop(game), cover = gameCover(game);
    const screenshots = Array.isArray(meta.screenshots) ? meta.screenshots.slice(0,6) : [];
    const genres = Array.isArray(meta.genres) ? meta.genres.slice(0,4) : [];
    const req = meta.requirements || {};
    const ratings = usableGameRatings(game);
    const ratingRows = ratings.length ? `<section class="console-detail-section"><span class="eyebrow-small">REVIEWS</span><div class="console-detail-reviews">${ratings.slice(0,6).map(r=>`<div class="forge-review-row ${ratingTone(r)}">${reviewLogo(r)}<span><b>${escapeHTML(r.source||"Rating")}</b><small>${escapeHTML(r.display||"")}</small><em><i style="width:${ratingPercent(r)}%"></i></em></span></div>`).join("")}</div></section>` : "";
    const reqMarkup = `<section class="console-detail-section console-detail-requirements"><span class="eyebrow-small">PC REQUIREMENTS</span><div class="console-detail-req-grid" id="console-requirements-content">${req.minimum || req.recommended ? `${req.minimum ? requirementCard("MINIMUM", req.minimum) : ""}${req.recommended ? requirementCard("RECOMMENDED", req.recommended) : ""}` : `<p class="forge-req-unavailable">Checking Steam requirements when available…</p>`}</div></section>`;
    overlay.removeAttribute("hidden"); overlay.setAttribute("aria-hidden","false"); overlay.classList.add("console-overlay-detail-page"); requestAnimationFrame(()=>overlay.classList.add("open"));
    overlayTitle.textContent = gameTitle(game);
    overlayContent.innerHTML = `<article class="console-full-game-detail">
      <div class="console-detail-hero"${hero ? ` style="--console-detail-hero:url('${escapeHTML(hero)}')"` : ""}><div class="console-detail-hero-image"></div><div class="console-detail-hero-shade"></div><div class="console-detail-hero-copy"><span class="eyebrow-small">YOUR LIBRARY · WINDOWS PC</span><h2>${escapeHTML(gameTitle(game))}</h2><div class="console-detail-meta"><span>${escapeHTML(gameDeveloper(game))}</span>${meta.releaseDate?`<span>${escapeHTML(formatRelease(meta.releaseDate))}</span>`:""}${genres.length?`<span>${escapeHTML(genres.join(" · "))}</span>`:""}</div><div class="console-detail-actions"><button class="console-action-button primary console-play" type="button" data-game-launch="${escapeHTML(game.id)}"><svg><use href="#i-play"/></svg><span class="console-play-text">${hybridPlayLabel(game)}</span></button><button class="console-action-button" type="button" data-console-close>Back</button></div></div>${cover?`<img class="console-detail-cover" src="${escapeHTML(cover)}" alt="">`:""}</div>
      <section class="console-detail-section console-detail-about"><span class="eyebrow-small">ABOUT THIS GAME</span><p>${escapeHTML(meta.description || meta.shortDescription || "Game information is not available yet.")}</p></section>
      ${ratingRows}
      ${screenshots.length?`<section class="console-detail-section"><span class="eyebrow-small">SCREENSHOTS</span><div class="console-detail-shots">${screenshots.map((src,i)=>`<img src="${escapeHTML(src)}" alt="${escapeHTML(gameTitle(game))} screenshot ${i+1}" loading="lazy">`).join("")}</div></section>`:""}
      ${reqMarkup}
    </article>`;
    overlay.style.setProperty("--console-detail-wallpaper", hero ? `url("${String(hero).replace(/"/g,"%22")}")` : "none");
    void hydrateGameRequirements(game);
  }

  // ---- Patch installer panel (Updates) ----
  let patchStaged = null;
  const patchApi = () => (typeof window.forge?.patch?.status === "function" ? window.forge.patch : null);

  function patchSignatureNote(preview) {
    if (preview.signature === "verified") return `<p class="patch-note ok"><b>Signature verified.</b> This patch was signed with your release key.</p>`;
    const why = preview.signature === "unverifiable"
      ? "It carries a signature, but no release public key is configured in this FORGE, so it cannot be checked."
      : "It is not signed.";
    return `<p class="patch-note warn"><b>Source not verified.</b> ${escapeHTML(why)} Contents are intact (every file matched its checksum), but only apply patches you got from someone you trust.</p><label class="patch-confirm"><input type="checkbox" data-patch-trust> I trust this patch</label>`;
  }

  async function renderPatchPanel(notice = "") {
    if (!overlayContent) return;
    overlayTitle.textContent = "Updates";
    const api = patchApi();
    if (!api) {
      overlayContent.innerHTML = `<div class="console-update-card"><div class="console-update-copy"><b>Patching is only available in the FORGE desktop app</b><small>Open FORGE from its installed shortcut (or START_FORGE.bat) to use patches.</small></div></div>`;
      return;
    }
    let status;
    try { status = await api.status(); } catch (error) { status = { available: false, reason: error?.message || "Patcher unavailable" }; }
    const last = await api.lastResult().catch(() => null);
    const banner = last
      ? `<p class="patch-note ${last.status === "applied" ? "ok" : "warn"}"><b>${last.status === "applied" ? "Update complete." : last.status === "rolled-back" ? "FORGE was restored." : "Patch problem."}</b> ${escapeHTML(last.message)}</p>`
      : (notice ? `<p class="patch-note">${escapeHTML(notice)}</p>` : "");
    const preview = patchStaged;
    const previewMarkup = preview ? `<div class="patch-preview">
        <b>Ready to install: version ${escapeHTML(preview.version)}</b>
        <small>${escapeHTML(preview.currentVersion)} → ${escapeHTML(preview.version)} · ${preview.fileCount} file(s) changed${preview.deleteCount ? `, ${preview.deleteCount} removed` : ""} · ${escapeHTML(formatBytes(preview.totalBytes))}</small>
        ${preview.notes ? `<p>${escapeHTML(preview.notes)}</p>` : ""}
        <details><summary>Files</summary><ul>${preview.files.map(f => `<li>${escapeHTML(f)}</li>`).join("")}</ul></details>
        ${patchSignatureNote(preview)}
        <p class="patch-note">FORGE will back up the files it changes, close, apply the patch, verify it, and reopen. If anything fails it restores the backup automatically.</p>
        <div class="patch-actions"><button class="console-action-button primary" type="button" data-patch-action="apply">Apply patch and restart</button><button class="console-action-button" type="button" data-patch-action="cancel">Cancel</button></div>
      </div>` : "";
    const rollback = status.canRollback ? `<div class="patch-rollback"><small>Last patch: ${escapeHTML(status.rollbackTo)} → ${escapeHTML(status.rollbackFrom)}</small><button class="console-action-button" type="button" data-patch-action="rollback">Roll back to ${escapeHTML(status.rollbackTo)}</button></div>` : "";
    const history = (status.history || []).length ? `<details class="patch-history"><summary>Patch history</summary><ul>${status.history.map(h => `<li>${escapeHTML(h.fromVersion)} → ${escapeHTML(h.toVersion)} · ${escapeHTML(new Date(h.appliedAt).toLocaleString())}${h.rolledBack ? " · rolled back" : ""}</li>`).join("")}</ul></details>` : "";
    overlayContent.innerHTML = `<div class="console-update-card"><span class="update-symbol"><svg><use href="#i-download"/></svg></span><div class="console-update-copy"><b>FORGE ${escapeHTML(status.version || "")}</b><small>${status.available ? "Choose a FORGE patch (.zip). It is fully verified before anything changes." : escapeHTML(status.reason || "Patching is unavailable.")}</small></div><button class="console-action-button primary" type="button" data-patch-action="choose" ${status.available ? "" : "disabled"}>Choose patch zip…</button></div>${banner}${previewMarkup}${rollback}${history}`;
  }

  document.addEventListener("click", async event => {
    const button = event.target.closest?.("[data-patch-action]");
    if (!button) return;
    const api = patchApi();
    if (!api) return;
    const action = button.dataset.patchAction;
    button.disabled = true;
    try {
      if (action === "choose") {
        const result = await api.choose();
        if (result.status === "ready") { patchStaged = result.preview; await renderPatchPanel(); }
        else { patchStaged = null; await renderPatchPanel(result.status === "cancelled" ? "" : (result.reason || "That patch cannot be used.")); }
      } else if (action === "cancel") {
        patchStaged = null; await renderPatchPanel();
      } else if (action === "apply" && patchStaged) {
        const trust = overlayContent.querySelector("[data-patch-trust]");
        const result = await api.apply(patchStaged.id, Boolean(trust?.checked));
        if (result.status === "started") overlayContent.innerHTML = `<div class="console-update-card"><div class="console-update-copy"><b>Installing ${escapeHTML(patchStaged.version)}…</b><small>FORGE is closing and will reopen by itself in a few seconds.</small></div></div>`;
        else { button.disabled = false; showToast(result.reason || "Could not start the patch"); }
      } else if (action === "rollback") {
        if (!confirm("Roll FORGE back to the version before the last patch? FORGE will restart.")) { button.disabled = false; return; }
        const result = await api.rollback();
        if (result.status === "started") overlayContent.innerHTML = `<div class="console-update-card"><div class="console-update-copy"><b>Rolling back…</b><small>FORGE is closing and will reopen by itself.</small></div></div>`;
        else { button.disabled = false; showToast(result.reason || "Could not roll back"); }
      }
    } catch (error) {
      button.disabled = false;
      showToast(error?.message || "Patch action failed");
    }
  });

  function openConsolePanel(kind) {
    if (!overlay) return;
    overlay.removeAttribute("hidden");
    overlay.setAttribute("aria-hidden", "false");
    overlay.classList.remove("console-overlay-detail-page");
    requestAnimationFrame(() => overlay.classList.add("open"));
    if (kind === "settings") {
      renderSettingsSection(activeSettings);
      return;
    }
    if (kind === "updates") {
      void renderPatchPanel();
      return;
    }
    if (kind === "quality") {
      overlayTitle.textContent = "Stream quality";
      overlayContent.innerHTML = `<div class="console-settings-content"><h3>Choose a picture profile</h3><p>Pick a quality preset for the visual preview. This does not change a real encoder.</p><div class="console-quality-options">${qualityChoices.map((label,index) => `<button type="button" class="${index === selectedQuality ? "active" : ""}" data-quality-choice="${index}"><b>${label.split(" · ")[0]}</b><small>${label.split(" · ")[1]} · preview</small></button>`).join("")}</div><p class="preview-note">Your choice is saved as the default stream profile. Saved as your default stream profile for when capture is connected.</p></div>`;
      return;
    }
    if (kind === "stream") {
      overlayTitle.textContent = "Remote play";
      overlayContent.innerHTML = `<div class="console-stream-card"><div class="console-stream-head"><i class="status-dot"></i><div><b>Host ready · no active stream</b><p>Connect a receiver to start a session. Pair a receiver when networking is enabled.</p></div></div><div class="console-stream-details"><div><small>HOST COMPUTER</small><b><span data-host-name>This PC</span></b></div><div><small>RECEIVER</small><b>Not connected</b></div><div><small>PAIRING PIN</small><b>Not generated</b></div></div><button class="console-action-button primary" type="button" data-demo-action="pair">Pairing unavailable</button><p class="preview-note">Pairing service is not implemented in this build. No PIN is generated.</p></div>`;
      return;
    }
    if (kind === "details") {
      if (!selectedGame) {
        overlayTitle.textContent = "Game details";
        overlayContent.innerHTML = `<div class="console-empty-panel"><h3>No game selected</h3><p>Your library is empty. Use Add a Game to choose a Windows executable.</p></div>`;
        return;
      }
      openConsoleGameDetails(selectedGame.id);
      return;
    }
    renderSettingsSection("Appearance");
  }

  function closeConsolePanel() {
    if (!overlay) return;
    overlay.classList.remove("open", "console-overlay-detail-page");
    overlay.style.removeProperty("--console-detail-wallpaper");
    overlay.setAttribute("aria-hidden", "true");
    overlay.setAttribute("hidden", "");
  }

  function selectConsoleGame(button) {
    const id = button.dataset.game;
    const game = currentGames.find(g => g.id === id);
    if (!game) return;
    selectedGame = game;
    stopConsoleGameCycle();
    renderConsoleLibrary(currentGames);
    requestAnimationFrame(() => document.querySelector('.console-feature .console-view')?.focus({preventScroll:true}));
  }

  function moveConsoleSelection(delta) {
    if (!currentGames.length) return;
    const index = Math.max(0, currentGames.findIndex(g=>g.id===selectedGame?.id));
    const next = currentGames[(index + delta + currentGames.length) % currentGames.length];
    selectedGame = next;
    stopConsoleGameCycle();
    renderConsoleLibrary(currentGames);
    requestAnimationFrame(() => document.querySelector('.console-feature .console-view')?.focus({preventScroll:true}));
  }

  async function launchGame(gameId) {
    const game = currentGames.find(g=>g.id===gameId);
    if (!game || !window.forge?.launchGame) { showToast("Game launch is unavailable."); return; }
    const existing = launchEntry(gameId);
    if (existing?.state === "launching") {
      if (existing.phase === 'pending' && existing.timer) {
        clearTimeout(existing.timer);
        activeLaunches.delete(gameId);
        syncHybridPlay(gameId);
        showToast(`Launch cancelled: ${gameTitle(game)}`);
      }
      return;
    }
    if (existing?.state === "running") { showToast(`${gameTitle(game)} is already running.`); return; }
    const entry = { state: "launching", phase: 'pending', requestedAtMs: Date.now(), startedAtMs: 0, basePlayTimeSeconds: Number(game.playTimeSeconds || 0), timer: null };
    activeLaunches.set(gameId, entry); syncHybridPlay(gameId);
    entry.timer = setTimeout(async () => {
      const latest = launchEntry(gameId);
      if (!latest || latest.state !== "launching") return;
      latest.timer = null;
      latest.phase = 'dispatched';
      syncHybridPlay(gameId);
      try {
        const updated = await window.forge.launchGame(gameId);
        const merged = updated ? applyUpdatedGame(updated, { rerender: true }) : game;
        activeLaunches.set(gameId, { state: "running", requestedAtMs: latest.requestedAtMs, startedAtMs: Date.now(), basePlayTimeSeconds: Number(merged?.playTimeSeconds || game.playTimeSeconds || 0), timer: null });
        syncHybridPlay(gameId);
        showToast(`${gameTitle(game)} launched`);
      } catch (e) {
        activeLaunches.delete(gameId);
        syncHybridPlay(gameId);
        showToast(e?.message || "Could not launch this game.");
      }
    }, 1200);
  }

  async function pollHybridLaunchStates() {
    if (!window.forge?.getGameProcessState) return;
    for (const [id,entry] of activeLaunches) {
      if (entry?.state!=="running") continue;
      try {
        const response=await window.forge.getGameProcessState(id);
        if (response?.state==="stopped") {
          activeLaunches.delete(id);
          // The host owns playtime accounting; refresh its durable record once it reports exit.
          await refreshLibraryScreen();
          syncHybridPlay(id);
        }
      } catch { /* do not incorrectly claim the game has exited */ }
    }
  }
  setInterval(() => {
    if (!activeLaunches.size) return;
    refreshLiveGameDetails();
    if (!document.hidden) void pollHybridLaunchStates();
  }, 3500);
  setInterval(() => { if (activeLaunches.size) refreshLiveGameDetails(); }, 1000);

  function updateQuality(step) {
    selectedQuality = (selectedQuality + step + qualityChoices.length) % qualityChoices.length;
    const [resolution, fps] = qualityChoices[selectedQuality].split(" · ");
    const frameRate = String(parseInt(fps, 10) || 60);
    Promise.all([commitSetting("resolution", resolution, { silent: true }), commitSetting("frameRate", frameRate, { silent: true })]).then(() => {
      const label = document.getElementById("console-quality-label");
      if (label) label.textContent = qualityChoices[selectedQuality];
      showToast(`Default quality saved: ${qualityChoices[selectedQuality]}`);
    });
  }

  document.addEventListener("click", event => {
    const emptyAddAction = event.target.closest("[data-preview-empty-add]");
    if (emptyAddAction) {
      void handleAddGame();
      return;
    }
    if (event.target.closest("[data-library-retry]")) {
      void refreshLibraryScreen();
      return;
    }
    const ht=event.target.closest("[data-hybrid-tab]");
    if(ht){hybridTab(ht.dataset.hybridTab);return;}
    const artToggle=event.target.closest("[data-hybrid-art-toggle]");
    if(artToggle){const editor=document.getElementById("hybrid-art-editor");if(editor){editor.hidden=!editor.hidden;artToggle.setAttribute("aria-expanded",String(!editor.hidden));}return;}
    const sourceButton=event.target.closest("[data-art-source]");
    if(sourceButton&&selectedGame){const pref=hybridSettings(selectedGame);pref.source=sourceButton.dataset.artSource;saveHybridSettings(selectedGame,pref);applyHybridArt(selectedGame);return;}
    const resetArt=event.target.closest("[data-art-reset]");
    if(resetArt&&selectedGame){delete hybridPrefs[selectedGame.id];saveHybridSettings(selectedGame,hybridSettings(selectedGame));openGameDetails(selectedGame.id);document.querySelector("[data-hybrid-art-toggle]")?.click();return;}
    const favorite=event.target.closest("[data-hybrid-favorite]");
    if(favorite){const id=favorite.dataset.hybridFavorite;const g=currentGames.find(x=>x.id===id);if(!g||!window.forge?.togglePin)return;favorite.disabled=true;Promise.resolve(window.forge.togglePin(id)).then(updated=>{if(!updated)throw Error("Favorite could not be saved");Object.assign(g,updated);favorite.textContent=g.pinned?"♥ Favorited":"♡ Favorite";favorite.setAttribute("aria-pressed",String(Boolean(g.pinned)));}).catch(e=>showToast(e?.message||"Favorite could not be saved")).finally(()=>favorite.disabled=false);return;}
    const more=event.target.closest("[data-hybrid-more]");
    if(more){const menu=document.getElementById("hybrid-more-menu");if(menu){menu.hidden=!menu.hidden;more.setAttribute("aria-expanded",String(!menu.hidden));}return;}
    const technical=event.target.closest("[data-hybrid-open-tech]");
    if(technical){hybridTab("technical");document.getElementById("hybrid-more-menu").hidden=true;document.getElementById("hybrid-tab-technical")?.focus();return;}
    const readMore=event.target.closest("[data-hybrid-read-more]");
    if(readMore){const p=document.getElementById("hybrid-description");if(p){const expanded=p.classList.toggle("expanded");readMore.textContent=expanded?"Show less ↑":"Read more ↓";readMore.setAttribute("aria-expanded",String(expanded));}return;}
    const carouselJump=event.target.closest("[data-hybrid-carousel-jump]");
    if(carouselJump){const page=document.getElementById("page-game-details");if(page&&selectedGame){updateHybridCarousel(page, gameVisualSequence(selectedGame, 8), Number(carouselJump.dataset.hybridCarouselJump));}return;}
    const shot=event.target.closest("[data-hybrid-shot]");
    if(shot){openHybridGallery(Number(shot.dataset.hybridShot));return;}
    const closeGallery=event.target.closest("[data-hybrid-gallery-close]");
    if(closeGallery){closeHybridGallery();return;}
    const galleryStep=event.target.closest("[data-hybrid-gallery-step]");
    if(galleryStep){openHybridGallery(galleryIndex+Number(galleryStep.dataset.hybridGalleryStep));return;}
    const launchButton = event.target.closest("[data-game-launch]");
    if (launchButton) {
      void launchGame(launchButton.dataset.gameLaunch);
      return;
    }
    const removeGame = event.target.closest("[data-remove-game]");
    if (removeGame) {
      const id = removeGame.dataset.removeGame;
      const game = currentGames.find(g => g.id === id);
      if (!game) return;
      if (!confirm(`Remove ${gameTitle(game)} from your FORGE library? The game files on disk will not be deleted.`)) return;
      const previousGames = currentGames.slice();
      currentGames = currentGames.filter(g => g.id !== id);
      selectedGame = null;
      renderHomeLibrary(currentGames);
      renderConsoleLibrary(currentGames);
      const grid = document.querySelector("#page-library .library-grid");
      const count = document.querySelector("#page-library .tab-strip button:first-child span");
      if (count) count.textContent = String(currentGames.length);
      if (grid) {
        if (currentGames.length) {
          grid.classList.remove("empty-library-grid");
          grid.innerHTML = currentGames.map(item => `<button type="button" class="forge-library-card panel glass" data-game-open="${escapeHTML(item.id)}">${gameCover(item)?`<img src="${escapeHTML(gameCover(item))}" alt="">`:`<div class="forge-game-placeholder">${escapeHTML(gameInitial(item))}</div>`}<div class="forge-library-card-copy"><b>${escapeHTML(gameTitle(item))}</b><small>${escapeHTML(gameDeveloper(item))}</small><span>${escapeHTML(item.metadata?.releaseDate || "Release date not reported")}</span></div></button>`).join("");
        } else {
          grid.classList.add("empty-library-grid");
          grid.innerHTML = `<article class="library-empty-state panel glass" role="status"><span class="empty-games-icon"><svg><use href="#i-library"/></svg></span><h2>Your library is empty</h2><p>No verified games have been added to this FORGE library yet. Add a Windows executable to get started.</p><button class="primary-action" type="button" data-preview-empty-add><svg><use href="#i-plus"/></svg> Add a Game</button></article>`;
        }
      }
      showPage("library");
      showToast("Game removed from library");
      Promise.resolve(window.forge?.removeGame?.(id)).then(async ok => {
        if (ok === false) throw new Error("Could not remove the game.");
        await refreshLibraryScreen();
      }).catch(error => {
        currentGames = previousGames;
        renderHomeLibrary(currentGames);
        renderConsoleLibrary(currentGames);
        void refreshLibraryScreen();
        showToast(error?.message || "Could not remove the game.");
      });
      return;
    }
    const gameOpen = event.target.closest("[data-game-open]");
    if (gameOpen) {
      event.preventDefault();
      event.stopPropagation();
      const targetGameId = gameOpen.dataset.gameOpen;
      if (targetGameId) {
        setTimeout(() => openGameDetails(targetGameId), 0);
      }
      return;
    }
    const pageButton = event.target.closest(".nav-item[data-page], [data-goto], .settings-shortcuts [data-page]");
    if (pageButton) {
      showPage(pageButton.dataset.page || pageButton.dataset.goto);
      if (pageButton.classList.contains("sidebar-anywhere")) showToast("Your games are ready to browse");
      return;
    }
    const pageAction = event.target.closest("[data-page]");
    if (pageAction && pageNames[pageAction.dataset.page]) {
      showPage(pageAction.dataset.page);
      return;
    }
    const settingsAction = event.target.closest("[data-setting-action]");
    if (settingsAction) {
      handleSettingsAction(settingsAction);
      return;
    }
    const settingSwitch = event.target.closest('button[data-setting-key][role="switch"]');
    if (settingSwitch) {
      const key = settingSwitch.dataset.settingKey;
      const enabled = settingSwitch.getAttribute("aria-checked") !== "true";
      settingSwitch.classList.toggle("enabled", enabled);
      settingSwitch.setAttribute("aria-checked", String(enabled));
      document.querySelectorAll(`[data-setting-key="${key}"][role="switch"]`).forEach(peer => {
        peer.classList.toggle("enabled", enabled);
        peer.setAttribute("aria-checked", String(enabled));
      });
      commitSetting(key, enabled);
      return;
    }
    const settingAccent = event.target.closest("[data-setting-accent]");
    if (settingAccent) {
      commitSetting("accent", settingAccent.dataset.settingAccent);
      return;
    }
    const settingsTab = event.target.closest("[data-settings-tab]");
    if (settingsTab) {
      renderSettingsSection(settingsTab.dataset.settingsTab);
      return;
    }
    const qualityChoice = event.target.closest("[data-quality-choice]");
    if (qualityChoice) {
      selectedQuality = Number(qualityChoice.dataset.qualityChoice);
      document.querySelectorAll("[data-quality-choice]").forEach(button => button.classList.toggle("active", button === qualityChoice));
      const [resolution, fps] = qualityChoices[selectedQuality].split(" · ");
      const frameRate = String(parseInt(fps, 10) || 60);
      Promise.all([commitSetting("resolution", resolution, { silent: true }), commitSetting("frameRate", frameRate, { silent: true })]).then(() => {
        const label = document.getElementById("console-quality-label");
        if (label) label.textContent = qualityChoices[selectedQuality];
        showToast(`Default quality saved: ${qualityChoices[selectedQuality]}`);
      });
      return;
    }
    const desktopSetting = event.target.closest("[data-desktop-setting]");
    if (desktopSetting) {
      renderDesktopSettings(desktopSetting.dataset.desktopSetting);
      return;
    }
    const demoAction = event.target.closest("[data-demo-action]");
    if (demoAction) {
      const messages = {update:"Update check is not configured yet.",pair:"Pairing will be available when Remote Play networking is enabled.",launch:"Game launch is not enabled yet (Phase 3)."};
      showToast(messages[demoAction.dataset.demoAction] || "Preview only");
      return;
    }
    const collapse = event.target.closest(".collapse-quick");
    if (collapse) {
      const quickCard = collapse.closest(".quick-card");
      const actions = quickCard?.querySelectorAll(".quick-action");
      const collapsed = quickCard?.classList.toggle("is-collapsed");
      actions?.forEach(action => action.hidden = Boolean(collapsed));
      collapse.textContent = collapsed ? "⌄" : "⌃";
      return;
    }
    const qualityOption = event.target.closest(".quality-option");
    if (qualityOption) {
      qualityOption.parentElement.querySelectorAll(".quality-option").forEach(item => item.classList.toggle("selected", item === qualityOption));
      const resolutionText = qualityOption.querySelector("b")?.textContent.trim() || "1080p";
      const resolution = resolutionText;
      const frameText = qualityOption.querySelector("small")?.textContent || "60 frames/sec";
      const fpsMatch = frameText.match(/(30|60|120)/);
      Promise.all([commitSetting("resolution", resolution, { silent: true }), commitSetting("frameRate", fpsMatch ? fpsMatch[1] : "60", { silent: true })]).then(() => showToast(`Default stream profile saved: ${resolution}`));
      return;
    }
    const layout = event.target.closest(".layout-choice");
    if (layout) {
      layout.parentElement.querySelectorAll(".layout-choice").forEach(item => item.classList.toggle("active", item === layout));
      showToast(`${layout.querySelector("b")?.textContent || "Layout"} selected`);
      return;
    }
    const settingTab = event.target.closest(".settings-nav button");
    if (settingTab) {
      renderDesktopSettings(settingTab.dataset.desktopSetting || settingTab.textContent.trim());
      return;
    }
    const goto = event.target.closest("[data-goto]");
    if (goto) {
      showPage(goto.dataset.goto);
      return;
    }
    const toastAction = event.target.closest("[data-toast]");
    if (toastAction) {
      showToast(toastAction.dataset.toast);
      return;
    }
    const previewAction = event.target.closest(".primary-action,.secondary-action,.outline-button,.tab-strip button,.filter-pill,.sort-pill,.library-card-info button,.range-tabs button,.accent-choices i,.window-controls button,.icon-button");
    if (previewAction) {
      if (previewAction.classList.contains("mock-toggle")) previewAction.classList.toggle("enabled");
      if (previewAction.matches(".accent-choices i")) {
        previewAction.parentElement.querySelectorAll("i").forEach(item => item.classList.toggle("selected-accent", item === previewAction));
      }
      if (previewAction.matches(".tab-strip button,.range-tabs button")) {
        previewAction.parentElement.querySelectorAll("button").forEach(item => item.classList.toggle("active", item === previewAction));
      }
      showToast("Preview control changed locally; nothing is saved.");
      event.preventDefault();
    }
  });

  document.addEventListener("input",event=>{
    const node=event.target;
    if(!node?.matches?.("[data-art-x],[data-art-y],[data-art-shade]")) return;
    if(!selectedGame) return;
    const pref=hybridSettings(selectedGame);
    if(node.hasAttribute("data-art-x")) pref.x=Number(node.value);
    if(node.hasAttribute("data-art-y")) pref.y=Number(node.value);
    if(node.hasAttribute("data-art-shade")) pref.shade=Number(node.value);
    saveHybridSettings(selectedGame,pref);applyHybridArt(selectedGame);
  });
  document.addEventListener("change",event=>{
    if(!event.target?.matches?.("[data-art-fit]")||!selectedGame)return;
    const pref=hybridSettings(selectedGame);pref.fit=event.target.value;
    saveHybridSettings(selectedGame,pref);applyHybridArt(selectedGame);
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && document.querySelector("#hybrid-lightbox:not([hidden])")) {closeHybridGallery();event.stopPropagation();return;}
    if (document.querySelector("#hybrid-lightbox:not([hidden])") && (event.key==="ArrowLeft"||event.key==="ArrowRight")) {event.preventDefault();openHybridGallery(galleryIndex+(event.key==="ArrowLeft"?-1:1));return;}
    const tabButton=event.target?.closest?.("[data-hybrid-tab]");
    if(tabButton && (event.key==="ArrowRight"||event.key==="ArrowLeft"||event.key==="Home"||event.key==="End")) {
      const tabs=[...document.querySelectorAll("[data-hybrid-tab]")];const idx=tabs.indexOf(tabButton);
      const next=event.key==="Home"?0:event.key==="End"?tabs.length-1:(idx+(event.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length;
      hybridTab(tabs[next].dataset.hybridTab);tabs[next].focus();event.preventDefault();return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      showToast("Quick find will search your library");
    }
  });

  document.querySelectorAll(".settings-nav button").forEach((button, index) => {
    button.dataset.desktopSetting = Object.keys(settingsSections)[index] || "Appearance";
  });

  /* ——— Accent color system: updates logo gradients + CSS variables ——— */
  function applyAccent(key, notify = true) {
    const p = ACCENTS[key] || ACCENTS.red;
    const root = document.documentElement;
    root.style.setProperty("--accent", p.a);
    root.style.setProperty("--accent-2", p.a2);
    root.style.setProperty("--accent-3", p.a3);
    root.style.setProperty("--accent-glow", p.glow);
    const rgb = p.a.match(/[a-f0-9]{2}/gi)?.map(part => parseInt(part, 16)).join(" ") || "229 57 53";
    root.style.setProperty("--accent-rgb", rgb);
    root.style.setProperty("--accent-soft", `color-mix(in srgb, ${p.a} 15%, transparent)`);
    root.style.setProperty("--accent-border", `color-mix(in srgb, ${p.a} 38%, transparent)`);
    root.style.setProperty("--accent-contrast", "#17110d");
    root.style.setProperty("--cyan", p.a);
    root.style.setProperty("--blue", p.a2);
    root.style.setProperty("--violet", p.a3);
    root.dataset.accent = key;

    ["logoGradientDesktop", "logoGradientConsole"].forEach(id => {
      const grad = document.getElementById(id);
      if (!grad) return;
      const stops = grad.querySelectorAll("stop");
      p.stops.forEach((c, i) => { if (stops[i]) stops[i].setAttribute("stop-color", c); });
    });

    const areaStops = document.querySelectorAll("#areaBlue stop");
    if (areaStops[0]) areaStops[0].setAttribute("stop-color", p.a);
    if (areaStops[1]) areaStops[1].setAttribute("stop-color", p.a);
    document.querySelectorAll(".line-chart path[stroke]").forEach(path => {
      path.setAttribute("stroke", p.a);
    });

    document.querySelectorAll(".accent-choices [data-setting-accent]").forEach(el => {
      const selected = el.dataset.settingAccent === key;
      el.classList.toggle("selected-accent", selected);
      el.setAttribute("aria-pressed", String(selected));
    });
    if (notify) showToast(`Accent → ${p.name}`);
  }

  document.addEventListener("change", event => {
    const input = event.target.closest("[data-setting-key]");
    if (input) {
      const field = Object.values(settingsSections).flatMap(section => section.rows).find(row => row.key === input.dataset.settingKey);
      if (!field) return;
      const value = field.type === "range" ? Number(input.value) : input.value;
      commitSetting(field.key, value);
      return;
    }
    const importInput = event.target.closest(".settings-import-file");
    if (importInput) handleSettingsImport(importInput);
  });

  document.addEventListener("input", event => {
    const range = event.target.closest('input[type="range"][data-setting-key]');
    if (range) {
      const output = document.querySelector(`[data-range-output="${range.dataset.settingKey}"]`);
      if (output) output.textContent = `${range.value} Mbps`;
    }
  });

  document.addEventListener("keydown", event => {
    const swatch = event.target.closest("[data-setting-accent]");
    if (swatch && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      commitSetting("accent", swatch.dataset.settingAccent);
    }
  });


  /* FORGE universal input preview + selective key mapper. */
  const controllerPreviewState = {
    padIndex: null,
    selectedControl: null,
    mappingState: null,
    captureKey: false,
    pressedControls: new Set(),
    raf: 0
  };
  controllerPreviewState.pointerPressed = new Set();
  controllerPreviewState.keyboardPressed = new Set();
  controllerPreviewState.draggingStick = null;
  controllerPreviewState.analog = { left: [0, 0], right: [0, 0] };

  const GAMEPAD_BUTTON_TO_CONTROL = ["A", "B", "X", "Y", "L1", "R1", "L2", "R2", "Select", "Start", "L3", "R3", "DpadUp", "DpadDown", "DpadLeft", "DpadRight"];

  function currentGamepads() {
    return typeof navigator.getGamepads === "function"
      ? Array.from(navigator.getGamepads() || []).filter(Boolean)
      : [];
  }

  function chooseDisplayedController() {
    const pad = currentGamepads()[0] || null;
    controllerPreviewState.padIndex = pad?.index ?? null;
    const title = document.getElementById("active-controller-title");
    const status = document.getElementById("active-controller-status");
    const liveName = document.getElementById("controller-live-name");
    const dot = document.getElementById("controller-live-dot");
    if (title) title.textContent = window.FORGESettingsStore?.get("controllerLayout") === "playstation" ? "PlayStation-style Gamepad" : "Xbox-style Gamepad";
    if (status) status.textContent = pad ? "CONNECTED" : "INTERACTIVE PREVIEW";
    if (liveName) liveName.textContent = pad
      ? `Gamepad connected · ${pad.buttons?.length || 0} inputs detected`
      : "No gamepad detected · Click the controls to preview input";
    if (dot) dot.classList.toggle("controller-connected", Boolean(pad));
    return pad;
  }

  // Read-only visual feedback: dragging here does not claim native game input output.
  function setHotspotPressed(control, pressed) {
    document.querySelectorAll(`.controller-hotspot[data-control="${CSS.escape(control)}"]`).forEach(button => {
      button.classList.toggle("is-pressed", pressed);
      button.setAttribute("aria-pressed", pressed ? "true" : "false");
    });
  }

  function paintAnalogStick(side, x, y) {
    const button = document.querySelector(`.controller-hotspot.${side}-stick`);
    if (!button) return;
    const deadzone = value => Math.abs(value) < 0.06 ? 0 : Math.max(-1, Math.min(1, value));
    const px = deadzone(Number(x) || 0), py = deadzone(Number(y) || 0);
    if (Math.abs(controllerPreviewState.analog[side][0] - px) < .008 && Math.abs(controllerPreviewState.analog[side][1] - py) < .008) return;
    const radius = button.getBoundingClientRect().width * .28;
    button.style.setProperty('--stick-shift-x', `${(px * radius).toFixed(2)}px`);
    button.style.setProperty('--stick-shift-y', `${(py * radius).toFixed(2)}px`);
    button.classList.toggle('stick-offset', Math.abs(px) > .06 || Math.abs(py) > .06);
    controllerPreviewState.analog[side] = [px, py];
  }

  window.addEventListener("resize", () => {
    for (const side of ["left", "right"]) {
      const [x,y] = controllerPreviewState.analog[side];
      controllerPreviewState.analog[side] = [NaN, NaN];
      paintAnalogStick(side, x, y);
    }
  });

  function paintAnalogReadout() {
    const out = document.getElementById('controller-axis-readout');
    if (!out) return;
    const [lx,ly] = controllerPreviewState.analog.left;
    const [rx,ry] = controllerPreviewState.analog.right;
    const next = `L ${lx.toFixed(2)}, ${ly.toFixed(2)}  ·  R ${rx.toFixed(2)}, ${ry.toFixed(2)}`;
    if (out.textContent !== next) out.textContent = next;
  }

  function pollControllerPreview() {
    const controlsVisible = document.querySelector('[data-view="controls"]')?.classList.contains('active');
    if (controlsVisible) {
      const pads = currentGamepads();
      let pad = controllerPreviewState.padIndex == null ? null : pads.find(p => p.index === controllerPreviewState.padIndex);
      if (!pad) pad = chooseDisplayedController();
      const nextPressed = new Set([...controllerPreviewState.pointerPressed, ...controllerPreviewState.keyboardPressed]);
      if (pad?.buttons) {
        pad.buttons.forEach((button, index) => {
          if (button?.pressed || Number(button?.value || 0) > 0.45) {
            const control = GAMEPAD_BUTTON_TO_CONTROL[index];
            if (control) nextPressed.add(control);
          }
        });
      }
      for (const control of controllerPreviewState.pressedControls) if (!nextPressed.has(control)) setHotspotPressed(control, false);
      for (const control of nextPressed) if (!controllerPreviewState.pressedControls.has(control)) setHotspotPressed(control, true);
      controllerPreviewState.pressedControls = nextPressed;
      for (const [side, offset] of [['left',0], ['right',2]]) {
        if (controllerPreviewState.draggingStick?.side === side) continue;
        paintAnalogStick(side, pad?.axes?.[offset] ?? 0, pad?.axes?.[offset + 1] ?? 0);
      }
      paintAnalogReadout();
    }
    controllerPreviewState.raf = requestAnimationFrame(pollControllerPreview);
  }

  // Sticks are pointer-captured for reliable mouse, pen and multi-touch dragging.
  // Press animation is preview-only; actual native controller routing is separate.
  function updateDraggedStick(button, clientX, clientY) {
    const rect = button.getBoundingClientRect();
    const x = clientX - (rect.left + rect.width / 2);
    const y = clientY - (rect.top + rect.height / 2);
    const max = Math.max(12, rect.width * .37);
    const distance = Math.hypot(x, y);
    const scale = distance > max ? max / distance : 1;
    paintAnalogStick(button.classList.contains('left-stick') ? 'left' : 'right', x * scale / max, y * scale / max);
    paintAnalogReadout();
  }

  document.addEventListener('pointerdown', event => {
    const button = event.target.closest?.('.controller-hotspot');
    if (!button || event.button > 0) return;
    const control = button.dataset.control;
    controllerPreviewState.pointerPressed.add(control);
    setHotspotPressed(control, true);
    button.setPointerCapture?.(event.pointerId);
    if (button.classList.contains('stick')) {
      controllerPreviewState.draggingStick = { side: button.classList.contains('left-stick') ? 'left' : 'right', pointerId: event.pointerId };
      button.classList.add('is-dragging');
      selectControllerControl(control);
      updateDraggedStick(button, event.clientX, event.clientY);
    }
  });
  document.addEventListener('pointermove', event => {
    const drag = controllerPreviewState.draggingStick;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const button = document.querySelector(`.controller-hotspot.${drag.side}-stick`);
    if (button) updateDraggedStick(button, event.clientX, event.clientY);
  });
  function releaseControllerPointer(event) {
    const button = event.target.closest?.('.controller-hotspot');
    if (button) {
      controllerPreviewState.pointerPressed.delete(button.dataset.control);
      if (!controllerPreviewState.keyboardPressed.has(button.dataset.control)) setHotspotPressed(button.dataset.control, false);
    }
    const drag = controllerPreviewState.draggingStick;
    if (drag && drag.pointerId === event.pointerId) {
      controllerPreviewState.draggingStick = null;
      const stick = document.querySelector(`.controller-hotspot.${drag.side}-stick`);
      stick?.classList.remove('is-dragging');
      paintAnalogStick(drag.side, 0, 0);
      paintAnalogReadout();
    }
  }
  document.addEventListener('pointerup', releaseControllerPointer);
  document.addEventListener('pointercancel', releaseControllerPointer);
  window.addEventListener('blur', () => {
    controllerPreviewState.pointerPressed.clear();
    controllerPreviewState.keyboardPressed.clear();
    controllerPreviewState.draggingStick = null;
    document.querySelectorAll('.controller-hotspot').forEach(b => b.classList.remove('is-pressed', 'is-dragging'));
    paintAnalogStick('left', 0, 0); paintAnalogStick('right', 0, 0);
  });

  function prettyKey(code = "") {
    return String(code).replace(/^Key/, "").replace(/^Digit/, "").replace("Arrow", "Arrow ").replace("Control", "Ctrl ").replace("Shift", "Shift ");
  }

  async function loadControllerMappings() {
    if (!window.forge?.getKeyMap) {
      renderControllerMappings();
      const status = document.getElementById("mapping-save-status");
      if (status) status.textContent = "Open in FORGE on Windows to save key mappings.";
      return;
    }
    try {
      controllerPreviewState.mappingState = await window.forge.getKeyMap();
      renderControllerMappings();
    } catch (error) {
      const status = document.getElementById("mapping-save-status");
      if (status) status.textContent = "Could not load mappings.";
    }
  }

  function currentMappingProfile() {
    const state = controllerPreviewState.mappingState;
    if (!state?.profiles?.length) return null;
    return state.profiles.find(p => p.id === "keymap_forge_custom") || state.profiles.find(p => p.id === state.activeProfileId) || state.profiles[0] || null;
  }

  function controllerLayoutMode() {
    return window.FORGESettingsStore?.get("controllerLayout") === "playstation" ? "playstation" : "xbox";
  }

  function controllerControlLabel(control) {
    if (controllerLayoutMode() !== "playstation") return control;
    const labels = { A: "×", B: "○", X: "□", Y: "△", Start: "OPTIONS", Select: "SHARE" };
    return labels[control] || control;
  }

  function applyControllerLayout() {
    const mode = controllerLayoutMode();
    document.querySelectorAll("[data-controller-layout]").forEach(button => {
      const active = button.dataset.controllerLayout === mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    document.querySelectorAll(".controller-hotspot[data-control]").forEach(button => {
      const control = button.dataset.control;
      const label = controllerControlLabel(control);
      if (button.classList.contains("face") || button.classList.contains("center") || button.classList.contains("shoulder") || button.classList.contains("trigger")) {
        button.textContent = label;
        button.dataset.label = label;
      }
      const longName = mode === "playstation" ? ({ A: "Cross", B: "Circle", X: "Square", Y: "Triangle", Start: "Options", Select: "Share" }[control] || control) : ({ A: "A button", B: "B button", X: "X button", Y: "Y button", Start: "Start", Select: "Select" }[control] || control);
      button.setAttribute("aria-label", longName);
    });
    if (document.getElementById("active-controller-title")) {
      document.getElementById("active-controller-title").textContent = mode === "playstation" ? "PlayStation-style Gamepad" : "Xbox-style Gamepad";
    }
    renderControllerMappings();
    if (controllerPreviewState.selectedControl) selectControllerControl(controllerPreviewState.selectedControl);
  }

  function renderControllerMappings() {
    const list = document.getElementById("mapping-list");
    if (!list) return;
    const state = controllerPreviewState.mappingState;
    const fallback = state?.mode === "controller" && state?.effectiveMode === "keyboard" && !state?.virtualGamepadAvailable;
    const title = document.getElementById("mapping-direction-title");
    const badge = document.getElementById("mapping-mode-badge");
    const instruction = document.querySelector(".mapping-instruction");
    const status = document.getElementById("mapping-save-status");
    if (title) title.textContent = fallback ? "Controller → keyboard (fallback)" : state?.mode === "keyboard" ? "Controller → keyboard" : state?.mode === "off" ? "Mapping disabled" : "Keyboard → controller";
    if (badge) badge.textContent = fallback ? "KEYBOARD FALLBACK" : (state?.mode || "controller").toUpperCase();
    if (instruction) instruction.textContent = fallback
      ? "No supported virtual gamepad driver is installed. Phone controls are mapped to PC keyboard keys until a driver is available."
      : state?.mode === "off"
        ? "Input mapping is disabled. Choose a mapping mode to send phone controls to PC keyboard or a virtual controller."
        : state?.mode === "keyboard"
          ? "Choose a controller input, then assign the PC keyboard key it should press."
          : "Select an input, choose the capture box, then press the keyboard key you want to assign.";
    if (status && !status.dataset.userMessage) status.textContent = fallback
      ? "Virtual gamepad not installed — keyboard fallback active."
      : "Mappings load automatically.";
    const profile = currentMappingProfile();
    const rows = (profile?.bindings || []).filter(b => !b.axisDir);
    const important = ["A","B","X","Y","L1","R1","L2","R2","L3","R3","Start","Select","DpadUp","DpadDown","DpadLeft","DpadRight"];
    const map = new Map(rows.map(b => [b.control, b.key]));
    list.innerHTML = important.map(control => `<button type="button" class="mapping-chip" data-map-control="${escapeHTML(control)}"><span>${escapeHTML(controllerControlLabel(control))}</span><kbd>${escapeHTML(prettyKey(map.get(control) || "—"))}</kbd></button>`).join("");
    document.querySelectorAll(".controller-hotspot").forEach(button => {
      const key = map.get(button.dataset.control || "");
      button.classList.toggle("is-mapped", Boolean(key));
      button.title = key ? `${button.ariaLabel || button.dataset.control} → ${prettyKey(key)}` : (button.ariaLabel || button.dataset.control || "");
    });
  }

  function selectControllerControl(control) {
    controllerPreviewState.selectedControl = control;
    controllerPreviewState.captureKey = false;
    document.querySelectorAll(".controller-hotspot").forEach(button => button.classList.toggle("is-selected", button.dataset.control === control));
    const box = document.getElementById("mapping-target-box");
    const clear = document.getElementById("mapping-clear-button");
    const profile = currentMappingProfile();
    const existing = profile?.bindings?.find(b => b.control === control && !b.axisDir)?.key;
    if (box) {
      box.disabled = !window.forge?.saveKeyMapProfile;
      box.querySelector(".mapping-target-control").textContent = controllerControlLabel(control);
      box.querySelector("strong").textContent = !window.forge?.saveKeyMapProfile ? "Mapping available in Windows app" : existing ? prettyKey(existing) : "Click here, then press a keyboard key";
      box.querySelector("small").textContent = !window.forge?.saveKeyMapProfile ? "Connect to the native host to edit and save bindings." : existing ? `Currently mapped to ${prettyKey(existing)}. Click to change it.` : "The next keyboard key you press will be assigned.";
    }
    if (clear) clear.disabled = !existing;
  }

  async function saveControllerBinding(control, key) {
    if (!window.forge?.saveKeyMapProfile) return;
    const state = controllerPreviewState.mappingState || await window.forge.getKeyMap();
    const base = state.profiles.find(p => p.id === "keymap_forge_custom") || state.profiles.find(p => p.id === state.activeProfileId) || state.profiles[0];
    const bindings = (base?.bindings || []).filter(b => !(b.control === control && !b.axisDir));
    if (key) bindings.push({ control, key });
    const profile = {
      id: "keymap_forge_custom",
      name: "FORGE Custom",
      description: "Controller bindings created from the FORGE Controls screen",
      genre: "custom",
      version: 1,
      bindings
    };
    let next = await window.forge.saveKeyMapProfile(profile);
    next = await window.forge.setKeyMapActive(profile.id);
    next = await window.forge.setKeyMapMode("controller");
    controllerPreviewState.mappingState = next;
    renderControllerMappings();
    selectControllerControl(control);
    const status = document.getElementById("mapping-save-status");
    if (status) { status.dataset.userMessage = "true"; status.textContent = next?.mode === "controller" && next?.effectiveMode === "keyboard" ? `Saved. Keyboard fallback active until a virtual gamepad driver is installed.` : key ? `${control} mapped to ${prettyKey(key)}.` : `${control} binding cleared.`; }
  }

  document.addEventListener("click", event => {
    const layoutButton = event.target.closest?.("[data-controller-layout]");
    if (layoutButton) {
      void commitSetting("controllerLayout", layoutButton.dataset.controllerLayout, { silent: true }).then(() => { applyControllerLayout(); showToast(`${layoutButton.dataset.controllerLayout === "playstation" ? "PlayStation" : "Xbox"} layout selected`); });
      return;
    }
    const hotspot = event.target.closest?.(".controller-hotspot");
    if (hotspot) {
      event.preventDefault();
      selectControllerControl(hotspot.dataset.control || "");
      return;
    }
    const mappingChip = event.target.closest?.(".mapping-chip[data-map-control]");
    if (mappingChip) {
      event.preventDefault();
      selectControllerControl(mappingChip.dataset.mapControl || "");
      return;
    }
    if (event.target.closest?.("#mapping-target-box")) {
      if (!controllerPreviewState.selectedControl) return;
      controllerPreviewState.captureKey = true;
      const box = document.getElementById("mapping-target-box");
      box?.classList.add("is-listening");
      const strong = box?.querySelector("strong");
      if (strong) strong.textContent = "Press a keyboard key…";
      event.preventDefault();
      return;
    }
    if (event.target.closest?.("#mapping-clear-button")) {
      if (controllerPreviewState.selectedControl) void saveControllerBinding(controllerPreviewState.selectedControl, null);
      event.preventDefault();
    }
  });

  document.addEventListener("keydown", event => {
    if (controllerPreviewState.captureKey && controllerPreviewState.selectedControl) {
      if (["Shift","Control","Alt","Meta"].includes(event.key)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      controllerPreviewState.captureKey = false;
      document.getElementById("mapping-target-box")?.classList.remove("is-listening");
      if (event.key === "Escape") {
        selectControllerControl(controllerPreviewState.selectedControl);
        return;
      }
      void saveControllerBinding(controllerPreviewState.selectedControl, event.code || event.key);
      return;
    }
    const controlsVisible = document.querySelector('[data-view="controls"]')?.classList.contains('active');
    if (!controlsVisible || event.repeat) return;
    const profile = currentMappingProfile();
    const hit = profile?.bindings?.find(b => !b.axisDir && b.key === (event.code || event.key));
    if (hit) {
      controllerPreviewState.keyboardPressed.add(hit.control);
      setHotspotPressed(hit.control, true);
      if (window.forge?.sendPreviewMappedKey) {
        void window.forge.sendPreviewMappedKey(event.code || event.key, "down").then(result => {
          if (result && !result.ok) {
            const status = document.getElementById("mapping-save-status");
            if (status) status.textContent = result.reason || "Virtual controller output unavailable.";
          }
        }).catch(() => {});
      }
    }
  }, true);
  document.addEventListener("keyup", event => {
    const controlsVisible = document.querySelector('[data-view="controls"]')?.classList.contains('active');
    if (!controlsVisible) return;
    const profile = currentMappingProfile();
    const hit = profile?.bindings?.find(b => !b.axisDir && b.key === (event.code || event.key));
    if (hit) {
      controllerPreviewState.keyboardPressed.delete(hit.control);
      if (!controllerPreviewState.pressedControls.has(hit.control) && !controllerPreviewState.pointerPressed.has(hit.control)) setHotspotPressed(hit.control, false);
      if (window.forge?.sendPreviewMappedKey) void window.forge.sendPreviewMappedKey(event.code || event.key, "up").catch(() => {});
    }
  }, true);

  document.addEventListener('keydown', event => {
    const stick = event.target.closest?.('.controller-hotspot.stick');
    if (!stick || !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const side = stick.classList.contains('left-stick') ? 'left' : 'right';
    const [x, y] = controllerPreviewState.analog[side];
    paintAnalogStick(side, event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : x, event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : y);
    paintAnalogReadout();
  });
  document.addEventListener('keyup', event => {
    const stick = event.target.closest?.('.controller-hotspot.stick');
    if (stick && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)) {
      paintAnalogStick(stick.classList.contains('left-stick') ? 'left' : 'right', 0, 0);
    }
  });
  window.addEventListener("gamepadconnected", () => { chooseDisplayedController(); });
  window.addEventListener("gamepaddisconnected", () => { chooseDisplayedController(); });
  chooseDisplayedController();
  void loadControllerMappings();
  if (!controllerPreviewState.raf) controllerPreviewState.raf = requestAnimationFrame(pollControllerPreview);


  /* CPU/RAM readings come from the native host; GPU/RTT remain explicitly unavailable. */
  const loadSamples = [];
  function recordLoadSample(cpu, ram) {
    loadSamples.push({ t: Date.now(), cpu, ram });
    if (loadSamples.length > 86) loadSamples.shift();
    const spark = document.getElementById("cpu-spark");
    if (spark) spark.replaceChildren(...loadSamples.slice(-12).map(s => { const i = document.createElement("i"); i.style.height = `${Math.max(4, s.cpu)}%`; return i; }));
    const line = key => loadSamples.map((s, n) => `${n ? "L" : "M"}${(n / Math.max(1, loadSamples.length - 1) * 700).toFixed(1)} ${(208 - s[key] * 2.04).toFixed(1)}`).join(" ");
    if (loadSamples.length < 2) return;
    document.getElementById("load-empty")?.setAttribute("hidden", "");
    document.getElementById("load-cpu-line")?.setAttribute("d", line("cpu"));
    document.getElementById("load-ram-line")?.setAttribute("d", line("ram"));
    document.getElementById("load-cpu-area")?.setAttribute("d", `${line("cpu")} V210 H0Z`);
    const t0 = document.getElementById("load-t0");
    if (t0) t0.textContent = `${Math.max(1, Math.round((Date.now() - loadSamples[0].t) / 1000))}s ago`;
  }
  async function refreshHostMetrics() {
    if (typeof window.forge?.getSystemStats !== "function") return;
    try {
      const stats = await window.forge.getSystemStats();
      const valid = value => Number.isFinite(value) && value >= 0;
      if (!stats || !valid(stats.cpuPercent) || !valid(stats.ramPercent)) return;
      const cpu = Math.min(100, Math.round(stats.cpuPercent));
      const ram = Math.min(100, Math.round(stats.ramPercent));
      const assign = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = value; };
      if (typeof stats.hostName === "string" && stats.hostName.trim()) document.querySelectorAll("[data-host-name]").forEach(el => { el.textContent = stats.hostName; });
      assign("sidebar-cpu", `${cpu}%`);
      assign("sidebar-ram", `${ram}%`);
      for (const [id, value] of [["sidebar-cpu-bar", cpu], ["sidebar-ram-bar", ram], ["ram-usage-meter", ram]]) {
        const el = document.getElementById(id);
        if (el) el.style.width = `${value}%`;
      }
      const cpuEl = document.getElementById("usageCpu");
      if (cpuEl) cpuEl.innerHTML = `${cpu}<small>%</small>`; // numeric, bounded host measurement only
      const ramEl = document.getElementById("usageRam");
      if (ramEl) ramEl.innerHTML = `${ram}<small>%</small>`;
      recordLoadSample(cpu, ram);
      if (valid(stats.gpuPercent) && stats.gpuPercent <= 100) {
        const gpu = Math.round(stats.gpuPercent);
        const gpuEl = document.getElementById("usageGpu");
        if (gpuEl) gpuEl.innerHTML = `${gpu}<small>%</small>`;
        assign("gpu-detail", stats.gpuMemoryUsedMb == null ? "GPU utilization reported" : `${Math.round(stats.gpuMemoryUsedMb)} MB graphics memory used`);
        assign("gpu-source-note", stats.gpuSource === "nvidia-smi" ? "Source: NVIDIA system utility" : "Source not identified");
        assign("hw-gpu-model", "NVIDIA GPU · model not queried");
        assign("hw-gpu-usage", `${gpu}%`);
      } else {
        const gpuEl = document.getElementById("usageGpu");
        if (gpuEl) gpuEl.innerHTML = `—<small>%</small>`;
        assign("gpu-detail", "GPU monitoring not reported");
        assign("gpu-source-note", stats.gpuVendorSupport === "amd-unsupported" ? "AMD telemetry is not supported by this prototype." : stats.gpuVendorSupport === "intel-unsupported" ? "Intel telemetry is not supported by this prototype." : "Live utilization currently supports NVIDIA only.");
        assign("hw-gpu-model", "Not reported by this host");
        assign("hw-gpu-usage", "—");
      }
      if (valid(stats.rttMs)) {
        const rttEl = document.getElementById("usageRtt");
        if (rttEl) rttEl.innerHTML = `${Math.round(stats.rttMs)}<small> ms</small>`;
        assign("rtt-detail", stats.sessionState === "connected" ? "Measured from active WebRTC session" : "Last reported WebRTC measurement");
      } else {
        const rttEl = document.getElementById("usageRtt");
        if (rttEl) rttEl.innerHTML = `—<small> ms</small>`;
        assign("rtt-detail", "No active measured receiver latency");
      }
      if (valid(stats.receiverJitterMs)) {
        const jitterEl = document.getElementById("usageJitter");
        if (jitterEl) jitterEl.innerHTML = `${stats.receiverJitterMs.toFixed(1)}<small> ms</small>`;
        assign("jitter-detail", "Receiver-reported inbound video jitter");
      } else {
        const jitterEl = document.getElementById("usageJitter");
        if (jitterEl) jitterEl.innerHTML = `—<small> ms</small>`;
        assign("jitter-detail", "Not reported by receiver");
      }
      if (valid(stats.receiverPacketLossPercent) && stats.receiverPacketLossPercent <= 100) {
        const lossEl = document.getElementById("usagePacketLoss");
        if (lossEl) lossEl.innerHTML = `${stats.receiverPacketLossPercent.toFixed(2)}<small>%</small>`;
        assign("packet-loss-detail", `${Number(stats.receiverPacketsLost || 0).toLocaleString()} lost · ${Number(stats.receiverPacketsReceived || 0).toLocaleString()} received`);
      } else {
        const lossEl = document.getElementById("usagePacketLoss");
        if (lossEl) lossEl.innerHTML = `—<small>%</small>`;
        assign("packet-loss-detail", "Not reported by receiver");
      }
      const sessionLabels = { idle: "Waiting for a receiver", negotiating: "Receiver connecting…", connected: "Session connected", closed: "Session ended", failed: "Session failed" };
      const sessionState = typeof stats.sessionState === "string" && sessionLabels[stats.sessionState] ? stats.sessionState : "idle";
      assign("hero-session-text", sessionLabels[sessionState]);
      const heroDot = document.getElementById("hero-session-dot");
      if (heroDot) heroDot.dataset.state = sessionState;
      const liveCard = document.getElementById("remote-session-live");
      if (liveCard) {
        liveCard.hidden = !(sessionState === "negotiating" || sessionState === "connected");
        assign("live-state", sessionLabels[sessionState]);
        const pathText = stats.connectionPath === "direct" ? `Direct${stats.candidateTransport ? ` · ${String(stats.candidateTransport).toUpperCase()}` : ""}` : stats.connectionPath === "relay" ? "Relay (TURN)" : "Not reported";
        assign("live-path", pathText);
        let videoText = sessionState === "connected" ? "Measuring…" : "—";
        if (valid(stats.videoBitrateKbps)) {
          const rate = stats.videoBitrateKbps >= 1000 ? `${(stats.videoBitrateKbps / 1000).toFixed(1)} Mbps` : `${Math.round(stats.videoBitrateKbps)} kbps`;
          videoText = valid(stats.videoFps) ? `${rate} · ${Math.round(stats.videoFps)} fps` : rate;
        }
        assign("live-video", videoText);
        assign("live-rtt", valid(stats.rttMs) ? `${Math.round(stats.rttMs)} ms` : "Not reported");
      }
      assign("hw-cpu-model", stats.cpuModel || "Processor");
      if (Number.isFinite(stats.cpuThreads) && stats.cpuThreads > 0) assign("hw-cpu-threads", `${stats.cpuThreads} threads`);
      if (valid(stats.ramTotalGb)) assign("hw-ram-total", `${stats.ramTotalGb.toFixed(0)} GB`);
      assign("cpu-detail", valid(stats.cpuGhz) ? `Processor · ${stats.cpuGhz.toFixed(1)} GHz reported` : "Processor activity");
      if (valid(stats.ramUsedGb) && valid(stats.ramTotalGb)) {
        assign("ram-detail", `${stats.ramUsedGb.toFixed(1)} GB used of ${stats.ramTotalGb.toFixed(1)} GB`);
        assign("ram-used-detail", `Used: ${stats.ramUsedGb.toFixed(1)} GB`);
        assign("ram-free-detail", `Available: ${Math.max(0, stats.ramTotalGb - stats.ramUsedGb).toFixed(1)} GB`);
      }
    } catch { /* Electron not available or host shutting down; keep unavailable placeholders. */ }
  }
  void refreshHostMetrics();

  /* Pairing: a real one-time code from the host's signaling service (nothing is simulated). */
  let pairTimer = null;
  let pairSeenOpen = false;
  function renderPairingInfo(info) {
    const pin = document.getElementById("pair-pin"), state = document.getElementById("pair-state"), meta = document.getElementById("pair-meta");
    clearInterval(pairTimer);
    pairSeenOpen = false;
    if (!info) {
      if (pin) pin.textContent = "Not generated";
      if (state) state.textContent = "READY";
      if (meta) { meta.hidden = true; meta.replaceChildren(); }
      return;
    }
    const tick = () => {
      const left = Math.round((info.expiresAt - Date.now()) / 1000);
      if (left <= 0) { renderPairingInfo(null); return; }
      if (pin) pin.textContent = `${info.pin.slice(0, 3)} ${info.pin.slice(3)}`;
      if (state) state.textContent = `EXPIRES IN ${left}s`;
    };
    tick();
    pairTimer = setInterval(tick, 1000);
    if (meta) {
      meta.hidden = false; meta.replaceChildren();
      const place = info.addresses.length ? `${info.addresses.join(", ")} : ${info.port}` : "No local network address found";
      for (const [label, value] of [["Address", place], ["Certificate fingerprint", info.fingerprint256], ["Pairing link", info.uri]]) {
        const row = document.createElement("div"), key = document.createElement("b"), val = document.createElement("span");
        key.textContent = `${label}: `; val.textContent = value; row.append(key, val);
        if (label === "Pairing link" && typeof value === "string" && value.startsWith("forge://pair?")) {
          const copy = document.createElement("button"); copy.type = "button"; copy.className = "outline-button compact"; copy.textContent = "Copy link";
          copy.addEventListener("click", async () => {
            try { await navigator.clipboard.writeText(value); showToast("Pairing link copied. Paste it into FORGE Receiver."); }
            catch {
              const range = document.createRange(); range.selectNodeContents(val);
              const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
              showToast("Pairing link selected. Copy it and paste it into FORGE Receiver.");
            }
          });
          row.append(copy);
        }
        meta.append(row);
      }
      if (info.awayStatus && typeof info.awayStatus.message === "string") {
        const row = document.createElement("div"), key = document.createElement("b"), val = document.createElement("span");
        key.textContent = "Away from home: "; val.textContent = info.awayStatus.message; row.append(key, val); meta.append(row);
      }
      if (typeof qrcode === "function" && typeof info.uri === "string" && info.uri.startsWith("forge://pair?")) {
        try {
          const qr = qrcode(0, "M"); qr.addData(info.uri); qr.make();
          const figure = document.createElement("figure"); figure.className = "pair-qr";
          const img = document.createElement("img");
          img.src = qr.createDataURL(6, 12); img.width = 220; img.height = 220;
          img.alt = "QR code containing the FORGE pairing link. Scan it with FORGE Receiver on your phone.";
          const cap = document.createElement("figcaption"); cap.textContent = "Scan with FORGE Receiver on your phone";
          figure.append(img, cap); meta.prepend(figure);
        } catch { /* link is still available as text */ }
      }
    }
  }
  async function openPairingFlow() {
    if (typeof window.forge?.openPairing !== "function") { showToast("Pairing needs the FORGE desktop app."); return; }
    const button = document.getElementById("pair-open-button");
    if (button) button.disabled = true;
    try {
      const result = await window.forge.openPairing();
      if (!result?.ok || !result.info) throw new Error(result?.error || 'The pairing service did not return a pairing code.');
      showPage("remoteplay"); renderPairingInfo(result.info);
    } catch (error) {
      showToast(`Pairing failed: ${String(error?.message || "Check the network and try again.").slice(0, 220)}`);
    }
    finally { if (button) button.disabled = false; }
  }
  /* Start / stop streaming from the PC screen. Labels follow the real host state; nothing here is simulated. */
  const streamButton = document.getElementById("stream-start-button");
  const streamLabel = document.getElementById("stream-start-label");
  const streamNote = document.getElementById("stream-start-note");
  let streamBusy = false;
  function setStreamButton(label, note, disabled) {
    if (streamLabel) streamLabel.textContent = label;
    if (streamNote) streamNote.textContent = note;
    if (streamButton) streamButton.disabled = Boolean(disabled);
  }
  async function refreshStreamButton() {
    if (!streamButton || streamBusy || typeof window.forge?.pairingStatus !== "function") return;
    try {
      const s = await window.forge.pairingStatus();
      // A code works once: take it off the screen as soon as a phone has used it.
      if (s.pairingOpen) pairSeenOpen = true;
      else if (pairSeenOpen) renderPairingInfo(null);
      streamButton.dataset.mode = "start";
      if (s.sessionState === "connected" || s.sessionState === "negotiating") {
        streamButton.dataset.mode = "stop";
        setStreamButton("Stop streaming", s.sessionState === "connected" ? "Streaming to your phone." : "Phone is connecting…", false);
      } else if (s.running && s.pairedCount > 0) {
        setStreamButton("Ready for your phone", s.phoneOnline ? "Phone is online. Tap Play on your phone." : "Waiting for your phone to come online.", true);
      } else if (s.pairedCount > 0) {
        setStreamButton("Start streaming", "Makes this PC ready. Then tap Play on your phone.", false);
      } else {
        setStreamButton("Start streaming", "Pair a phone first (use Generate pairing code).", false);
      }
    } catch { /* host not ready yet; keep the last label */ }
  }
  streamButton?.addEventListener("click", async () => {
    if (streamBusy) return;
    streamBusy = true; streamButton.disabled = true;
    try {
      if (streamButton.dataset.mode === "stop") {
        const result = await window.forge.stopStreaming();
        if (!result?.ok) showToast(`Could not stop the stream: ${String(result?.error || "unknown error").slice(0, 160)}`);
        else showToast("Stream stopped.");
      } else {
        const result = await window.forge.startStreaming();
        if (result?.ok) showToast("PC is ready. Tap Play on your phone.");
        else if (result?.error === "no_paired_device") showToast("Pair a phone first. Use Generate pairing code.");
        else showToast(`Could not start: ${String(result?.error || "unknown error").slice(0, 160)}`);
      }
    } catch (error) {
      showToast(`Could not start: ${String(error?.message || "Check the network and try again.").slice(0, 160)}`);
    } finally { streamBusy = false; void refreshStreamButton(); }
  });
  void refreshStreamButton();
  if (typeof window.forge?.pairingStatus === "function") setInterval(() => void refreshStreamButton(), 2000);

  async function refreshDevices() {
    if (typeof window.forge?.listDevices !== "function") return;
    const box = document.getElementById("trusted-devices"), count = document.getElementById("trusted-count");
    if (!box) return;
    try {
      const devices = await window.forge.listDevices();
      if (!Array.isArray(devices)) return;
      if (count) count.textContent = `${devices.length} PAIRED`;
      if (!devices.length) {
        if (!box.querySelector(".empty-state")) {
          const empty = document.createElement("div"), title = document.createElement("b"), note = document.createElement("p"), pair = document.createElement("button");
          empty.className = "empty-state"; title.textContent = "No devices paired yet"; note.textContent = "Phones you pair appear here.";
          pair.type = "button"; pair.className = "outline-button compact"; pair.dataset.pairOpen = ""; pair.textContent = "Pair device";
          empty.append(title, note, pair); box.replaceChildren(empty);
        }
        return;
      }
      box.replaceChildren();
      for (const device of devices) {
        const row = document.createElement("div"), text = document.createElement("span"), name = document.createElement("b"), when = document.createElement("small"), revoke = document.createElement("button");
        row.className = "trusted-device";
        name.textContent = String(device.name).slice(0, 64);
        when.textContent = `Paired ${new Date(device.pairedAt).toLocaleDateString()}`;
        text.append(name, when);
        revoke.type = "button"; revoke.className = "outline-button compact"; revoke.textContent = "Revoke"; revoke.dataset.revokeDevice = device.deviceId;
        row.append(text, revoke); box.append(row);
      }
    } catch { /* host not ready; keep the last list */ }
  }
  async function submitEnginePin() {
    const input = document.getElementById("engine-pin");
    const pin = (input?.value || "").trim();
    if (!/^\d{4}$/.test(pin)) { showToast("Type the 4 digits shown on your phone."); return; }
    if (typeof window.forge?.engine?.pin !== "function") { showToast("Pairing needs the FORGE desktop app."); return; }
    try {
      const result = await window.forge.engine.pin(pin, "Phone");
      if (result?.ok) { showToast("Phone paired."); if (input) input.value = ""; } else showToast(result?.error || "That code was not accepted. Check the digits and try again.");
    } catch { showToast("Could not reach the player service on this PC."); }
  }
  async function refreshEngineState() {
    const tag = document.getElementById("engine-state");
    if (!tag || typeof window.forge?.engine?.status !== "function") return;
    try {
      const info = await window.forge.engine.status();
      tag.textContent = info.state === "running" ? "READY" : info.state === "external" ? "READY (OWN)" : info.state === "missing" ? "NOT INSTALLED" : "STARTING";
    } catch { tag.textContent = "UNAVAILABLE"; }
  }
  document.addEventListener("click", event => {
    const open = event.target.closest?.("[data-pair-open]");
    if (open) { void openPairingFlow(); return; }
    const enginePin = event.target.closest?.("[data-engine-pin]");
    if (enginePin) { void submitEnginePin(); return; }
    const revoke = event.target.closest?.("[data-revoke-device]");
    if (revoke) {
      if (revoke.dataset.confirm !== "1") { revoke.dataset.confirm = "1"; revoke.textContent = "Confirm revoke"; return; }
      void window.forge.revokeDevice(revoke.dataset.revokeDevice).then(() => refreshDevices()).catch(() => showToast("Could not revoke that device."));
    }
  });
  void refreshDevices();
  void refreshEngineState();
  if (typeof window.forge?.listDevices === "function") setInterval(() => void refreshDevices(), 4000);
  if (typeof window.forge?.getSystemStats === "function") setInterval(() => void refreshHostMetrics(), 3500);

  /* Initialize settings UI, then apply any settings loaded from durable storage. */

  document.querySelectorAll(".settings-nav button").forEach((button, index) => {
    button.dataset.desktopSetting = Object.keys(settingsSections)[index] || "Appearance";
  });
  renderDesktopSettings("Appearance");
  applyStoredSettings();
  window.FORGESettingsStore.subscribe(() => refreshSettingsStatus());
  window.FORGESettingsStore.ready.then(() => {
    applyStoredSettings();
    renderDesktopSettings(activeDesktopSettings);
  }).catch(() => {
    applyStoredSettings();
    showToast("Settings loaded with defaults; storage may be unavailable");
  });
  void refreshLibraryScreen();
})();
