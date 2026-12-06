/* Camping Classics: games, guides and camp tools (share, calendar, sun & moon, recipes, settings).
   Everything here runs on the device. Nothing is sent anywhere except a city search for Sun & moon. */
(function () {
  "use strict";

  const phone = matchMedia("(max-width: 900px)");
  const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = id => document.getElementById(id);

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([key, value]) => {
      if (value === null || value === undefined || value === false) return;
      if (key === "text") node.textContent = value;
      else if (key === "class") node.className = value;
      else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else node.setAttribute(key, value === true ? "" : value);
    });
    (children || []).forEach(child => { if (child) node.append(child); });
    return node;
  }
  function svg(markup, size) {
    const wrap = document.createElement("span");
    wrap.className = "ico";
    wrap.setAttribute("aria-hidden", "true");
    const s = size || 18;
    // Static, trusted markup only.
    wrap.innerHTML = `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${markup}</svg>`;
    return wrap;
  }
  function store(key, fallback) {
    try { const value = JSON.parse(localStorage.getItem(key)); return value === null ? fallback : value; }
    catch { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  }
  function pad(n) { return String(n).padStart(2, "0"); }
  function isoToday(offsetDays) {
    const d = new Date();
    d.setDate(d.getDate() + (offsetDays || 0));
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function parseISO(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return null;
    const [y, m, d] = value.split("-").map(Number);
    const date = new Date(y, m - 1, d);
    return Number.isFinite(date.getTime()) ? date : null;
  }
  function addDays(date, n) { const d = new Date(date); d.setDate(d.getDate() + n); return d; }
  function iso(date) { return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; }
  const fmtDay = date => date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const fmtTime = date => date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  // Analytics: records that a feature was used, never what someone typed.
  function track(name, params) {
    if (typeof window.gtag === "function") window.gtag("event", name, params || {});
  }
  function trip() {
    try { return (window.CampApp && window.CampApp.currentTrip()) || {}; } catch { return {}; }
  }

  /* ================= Sheets ================= */
  let lastOpener = null;
  function openSheet(dialog, opener) {
    if (!dialog || dialog.open) return;
    document.querySelectorAll("dialog.sheet[open]").forEach(other => closeSheet(other, true));
    lastOpener = opener || document.activeElement;
    dialog.classList.remove("is-closing");
    dialog.showModal();
    document.body.classList.add("sheet-open");
    const body = dialog.querySelector(".sheet-body");
    if (body) body.scrollTop = 0;
  }
  function closeSheet(dialog, instant) {
    if (!dialog || !dialog.open) return;
    const finish = () => {
      dialog.classList.remove("is-closing");
      dialog.style.removeProperty("transform");
      if (dialog.open) dialog.close();
    };
    if (instant || reduceMotion()) { finish(); return; }
    dialog.classList.add("is-closing");
    setTimeout(finish, 200);
  }
  document.querySelectorAll("dialog.sheet").forEach(dialog => {
    dialog.addEventListener("cancel", event => { event.preventDefault(); closeSheet(dialog); });
    dialog.addEventListener("close", () => {
      if (!document.querySelector("dialog.sheet[open]")) document.body.classList.remove("sheet-open");
      if (lastOpener && document.contains(lastOpener) && !document.querySelector("dialog.sheet[open]")) {
        try { lastOpener.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
      }
    });
    dialog.addEventListener("click", event => { if (event.target === dialog) closeSheet(dialog); });
    dialog.querySelectorAll("[data-sheet-close]").forEach(button => button.addEventListener("click", () => closeSheet(dialog)));

    // Pull the handle down to dismiss, like iOS
    const head = dialog.querySelector(".sheet-head");
    let startY = null, dy = 0;
    head.addEventListener("pointerdown", event => {
      if (!phone.matches || event.target.closest("button")) return;
      startY = event.clientY; dy = 0;
      head.setPointerCapture(event.pointerId);
      dialog.classList.add("is-dragging");
    });
    head.addEventListener("pointermove", event => {
      if (startY === null) return;
      dy = Math.max(0, event.clientY - startY);
      dialog.style.transform = `translateY(${dy}px)`;
    });
    const end = () => {
      if (startY === null) return;
      startY = null;
      dialog.classList.remove("is-dragging");
      if (dy > 110) closeSheet(dialog);
      else dialog.style.removeProperty("transform");
    };
    head.addEventListener("pointerup", end);
    head.addEventListener("pointercancel", end);
  });

  function goTo(id) {
    if (window.AppShell && window.AppShell.isPhone()) window.AppShell.go(id);
    else document.getElementById(id)?.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "start" });
  }

  /* ================= Games ================= */
  const GAME_META = {
    "Mafia": { time: 30, tags: ["Big group", "Night"] },
    "UNO": { time: 20, tags: ["Kids"] },
    "Telephone": { time: 10, tags: ["Kids", "Big group", "No gear"] },
    "Imposter": { time: 15, tags: ["Big group", "Night"] },
    "Among Us — Camp Edition": { time: 30, tags: ["Big group", "Kids"] },
    "Charades": { time: 20, tags: ["Kids", "Big group", "No gear"] },
    "Camp Olympics": { time: 45, tags: ["Kids", "Big group"] },
    "Two Truths and a Lie": { time: 15, tags: ["Night", "No gear"] },
    "Story Chain": { time: 15, tags: ["Kids", "Night", "No gear"] },
    "Would You Rather?": { time: 10, tags: ["Kids", "Night", "No gear"] },
    "20 Questions": { time: 10, tags: ["Kids", "No gear"] },
    "Campground Scavenger Hunt": { time: 30, tags: ["Kids"] },
    "Flashlight Tag": { time: 20, tags: ["Night", "Kids"] },
    "Categories": { time: 10, tags: ["Kids", "No gear"] },
    "Guess the Sound": { time: 10, tags: ["Kids", "Night"] }
  };
  const GAME_FILTERS = ["All", "Kids", "Big group", "Night", "No gear"];
  const MY_GAMES_KEY = "camping-classics-my-games";
  const gamesSection = $("games");
  const builtInGames = [...document.querySelectorAll("#gameGrid > .browse-card")].map(card => {
    const name = card.querySelector("h3").textContent.trim();
    const facts = [...card.querySelectorAll(".browse-facts dd")].map(dd => dd.textContent.trim());
    const meta = GAME_META[name] || { time: 15, tags: [] };
    return {
      id: "built-" + name, name,
      icon: card.querySelector(".browse-icon")?.textContent.trim() || "🎲",
      summary: card.querySelector(".browse-summary")?.textContent.trim() || "",
      players: (facts[0] || "").replace(/\s*(people|players)$/i, ""),
      bring: facts[1] || "",
      time: meta.time, tags: meta.tags,
      body: card.querySelector(".browse-details-body"),
      custom: false
    };
  });
  function cleanGame(raw) {
    if (!raw || typeof raw !== "object") return null;
    const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");
    const name = text(raw.name, 60);
    if (!name) return null;
    return {
      id: text(raw.id, 40) || "mine-" + Date.now(),
      name,
      icon: ["🎲", "🃏", "🎯", "🌙", "🏃", "🧩", "🎵", "🔦"].includes(raw.icon) ? raw.icon : "🎲",
      players: text(raw.players, 20),
      bring: text(raw.bring, 80),
      time: [5, 10, 15, 20, 30, 45, 60].includes(Number(raw.time)) ? Number(raw.time) : 15,
      steps: (Array.isArray(raw.steps) ? raw.steps : []).map(step => text(step, 300)).filter(Boolean).slice(0, 20),
      tags: (Array.isArray(raw.tags) ? raw.tags : []).filter(tag => GAME_FILTERS.includes(tag) && tag !== "All"),
      custom: true
    };
  }
  let myGames = (store(MY_GAMES_KEY, []) || []).map(cleanGame).filter(Boolean).slice(0, 50);
  let gameFilter = "All";
  let currentGameId = null;

  const gamesApp = el("div", { class: "games-app", id: "gamesApp" });
  const chipRow = el("div", { class: "chip-scroller", role: "group", "aria-label": "Filter games" });
  const gameGrid = el("ul", { class: "game-grid", "aria-label": "Games" });
  const gamesCount = el("p", { class: "games-count", "aria-live": "polite" });
  const mineHeading = el("h3", { class: "games-mine-title", text: "Your games" });
  const surpriseButton = el("button", { type: "button", class: "games-surprise", onclick: surprise },
    [el("span", { "aria-hidden": "true", text: "🎲" }), el("span", { text: "Surprise me" })]);
  const addButton = el("button", { type: "button", class: "games-add", onclick: () => openGameForm(null, addButton) },
    [svg('<path d="M12 5v14M5 12h14"/>', 16), el("span", { text: "Add a game" })]);
  gamesApp.append(
    el("div", { class: "games-toolbar" }, [surpriseButton, addButton]),
    chipRow, mineHeading, gamesCount, gameGrid
  );
  gamesSection?.querySelector(".section-heading")?.after(gamesApp);

  function allGames() { return builtInGames.concat(myGames); }
  function filteredGames() {
    return allGames().filter(game => {
      if (gameFilter === "All") return true;
      if (gameFilter === "Yours") return game.custom;
      return game.tags.includes(gameFilter);
    });
  }
  function renderChips() {
    chipRow.replaceChildren();
    const filters = myGames.length ? GAME_FILTERS.concat("Yours") : GAME_FILTERS;
    if (!filters.includes(gameFilter)) gameFilter = "All";
    filters.forEach(filter => {
      chipRow.append(el("button", {
        type: "button", class: "chip", "aria-pressed": String(filter === gameFilter), text: filter,
        onclick: () => { gameFilter = filter; renderGames(); track("game_filter", { filter }); }
      }));
    });
  }
  function gameMetaText(game) {
    const bits = [];
    if (game.players) bits.push(/\d/.test(game.players) && !/player|people/i.test(game.players) ? game.players + " players" : game.players);
    bits.push(game.time + " min");
    return bits.join(" · ");
  }
  function renderGames() {
    renderChips();
    gamesApp.classList.toggle("has-mine", myGames.length > 0);
    const list = filteredGames();
    gameGrid.replaceChildren(...list.map(game => el("li", {}, [
      el("button", {
        type: "button", class: "game-tile" + (game.custom ? " is-custom" : ""), "data-game": game.id,
        onclick: event => openGame(game.id, event.currentTarget)
      }, [
        el("span", { class: "game-emoji", "aria-hidden": "true", text: game.icon }),
        el("strong", { class: "game-name", text: game.name }),
        el("span", { class: "game-meta", text: gameMetaText(game) }),
        game.custom ? el("span", { class: "game-badge", text: "Yours" })
          : (game.tags[0] ? el("span", { class: "game-tag", text: game.tags.slice(0, 2).join(" · ") }) : null)
      ])
    ])));
    gamesCount.textContent = gameFilter === "All" ? `${list.length} games` : `${list.length} ${list.length === 1 ? "game" : "games"} · ${gameFilter}`;
  }

  function openGame(id, opener) {
    const game = allGames().find(item => item.id === id);
    if (!game) return;
    currentGameId = id;
    track("game_open", { game_name: game.custom ? "(your game)" : game.name, custom_game: game.custom });
    const content = $("gameSheetContent");
    $("gameSheetTitle").textContent = game.name;
    const facts = el("dl", { class: "detail-facts" }, [
      game.players ? el("div", {}, [el("dt", { text: "Players" }), el("dd", { text: game.players })]) : null,
      el("div", {}, [el("dt", { text: "Time" }), el("dd", { text: `About ${game.time} min` })]),
      game.bring ? el("div", {}, [el("dt", { text: "Bring" }), el("dd", { text: game.bring })]) : null
    ]);
    let how;
    if (game.custom) {
      how = el("div", { class: "detail-steps" }, [
        el("h4", { text: "How to play" }),
        game.steps.length ? el("ol", {}, game.steps.map(step => el("li", { text: step })))
          : el("p", { class: "set-note", text: "No steps yet. Tap Edit to add some." })
      ]);
    } else {
      how = game.body ? game.body.cloneNode(true) : el("div");
      how.className = "detail-steps";
    }
    const actions = el("div", { class: "tool-actions is-stacked" }, [
      el("button", { type: "button", class: "btn primary", onclick: () => pickAnother() },
        [el("span", { "aria-hidden": "true", text: "🎲 " }), el("span", { text: "Pick another" })])
    ]);
    if (game.custom) {
      const remove = el("button", { type: "button", class: "btn secondary is-quiet-danger", text: "Delete game" });
      remove.addEventListener("click", () => {
        if (remove.dataset.armed !== "1") {
          remove.dataset.armed = "1";
          remove.textContent = "Tap again to delete";
          setTimeout(() => { if (remove.isConnected) { remove.dataset.armed = ""; remove.textContent = "Delete game"; } }, 3500);
          return;
        }
        myGames = myGames.filter(item => item.id !== game.id);
        track("game_delete");
        save(MY_GAMES_KEY, myGames);
        renderGames();
        closeSheet($("gameSheet"));
        toast(`Deleted “${game.name}”.`);
      });
      actions.append(el("div", { class: "tool-actions-row" }, [
        el("button", { type: "button", class: "btn secondary", text: "Edit", onclick: () => openGameForm(game) }),
        remove
      ]));
    }
    const tags = game.tags.length ? el("p", { class: "detail-tags" }, game.tags.map(tag => el("span", { text: tag }))) : null;
    content.replaceChildren(
      el("div", { class: "detail-hero" }, [
        el("span", { class: "detail-emoji", "aria-hidden": "true", text: game.icon }),
        el("div", {}, [
          el("h3", { text: game.name }),
          game.summary ? el("p", { text: game.summary }) : null,
          tags
        ])
      ]),
      facts, how, actions
    );
    const dialog = $("gameSheet");
    if (dialog.open) {
      dialog.querySelector(".sheet-body").scrollTop = 0;
      if (!reduceMotion()) content.animate([{ opacity: 0, transform: "translateX(14px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
    } else {
      openSheet(dialog, opener);
    }
  }
  function randomGame(exclude) {
    const pool = filteredGames().filter(game => game.id !== exclude);
    const list = pool.length ? pool : allGames().filter(game => game.id !== exclude);
    return list[Math.floor(Math.random() * list.length)];
  }
  function pickAnother() {
    const next = randomGame(currentGameId);
    if (next) openGame(next.id);
  }
  // A quick shuffle across the cards before the pick opens
  function surprise() {
    const pick = randomGame(null);
    track("game_surprise", { filter: gameFilter });
    if (!pick) return;
    const tiles = [...gameGrid.querySelectorAll(".game-tile")];
    if (reduceMotion() || tiles.length < 3) { openGame(pick.id, surpriseButton); return; }
    surpriseButton.disabled = true;
    let hops = 0;
    const total = 7;
    const timer = setInterval(() => {
      tiles.forEach(tile => tile.classList.remove("is-lit"));
      const tile = hops < total - 1
        ? tiles[Math.floor(Math.random() * tiles.length)]
        : gameGrid.querySelector(`[data-game="${CSS.escape(pick.id)}"]`);
      tile?.classList.add("is-lit");
      hops += 1;
      if (hops >= total) {
        clearInterval(timer);
        setTimeout(() => {
          tiles.forEach(t => t.classList.remove("is-lit"));
          surpriseButton.disabled = false;
          openGame(pick.id, surpriseButton);
        }, 260);
      }
    }, 95);
  }

  /* Add or edit your own game */
  const gameForm = $("addGameForm");
  let editingId = null;
  function openGameForm(game, opener) {
    editingId = game ? game.id : null;
    gameForm.reset();
    $("addGameSheetTitle").textContent = game ? "Edit game" : "Add a game";
    $("addGameSave").textContent = game ? "Save changes" : "Save game";
    $("addGameStatus").textContent = "";
    if (game) {
      $("gameName").value = game.name;
      $("gamePlayers").value = game.players;
      $("gameTime").value = String(game.time);
      $("gameBring").value = game.bring;
      $("gameSteps").value = game.steps.join("\n");
      gameForm.querySelectorAll('input[name="gameIcon"]').forEach(input => { input.checked = input.value === game.icon; });
      gameForm.querySelectorAll('input[name="gameTag"]').forEach(input => { input.checked = game.tags.includes(input.value); });
    }
    openSheet($("addGameSheet"), opener);
    if (!phone.matches) setTimeout(() => $("gameName").focus(), 50);
  }
  gameForm?.addEventListener("submit", event => {
    event.preventDefault();
    const name = $("gameName").value.trim();
    if (!name) {
      $("addGameStatus").textContent = "Give your game a name.";
      $("gameName").focus();
      return;
    }
    if (!editingId && myGames.length >= 50) {
      $("addGameStatus").textContent = "You can keep up to 50 games. Delete one to add another.";
      return;
    }
    const game = cleanGame({
      id: editingId || "mine-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name,
      icon: gameForm.querySelector('input[name="gameIcon"]:checked')?.value,
      players: $("gamePlayers").value,
      time: $("gameTime").value,
      bring: $("gameBring").value,
      steps: $("gameSteps").value.split(/\n+/),
      tags: [...gameForm.querySelectorAll('input[name="gameTag"]:checked')].map(input => input.value)
    });
    if (editingId) myGames = myGames.map(item => (item.id === editingId ? game : item));
    else myGames.push(game);
    if (!save(MY_GAMES_KEY, myGames)) {
      $("addGameStatus").textContent = "This browser isn’t letting the app save. Check that private browsing is off.";
      return;
    }
    track(editingId ? "game_edit" : "game_add", { steps: game.steps.length });
    gameFilter = editingId ? gameFilter : "Yours";
    renderGames();
    closeSheet($("addGameSheet"), true);
    openGame(game.id);
    toast(editingId ? "Game updated." : `Added “${game.name}” to your games.`);
  });

  /* ================= Guides ================= */
  const READ_KEY = "camping-classics-guides-read";
  const guidesSection = $("guides");
  const guides = [...document.querySelectorAll("#guideGrid > .browse-card")].map(card => ({
    title: card.querySelector("h3").textContent.trim(),
    icon: card.querySelector(".browse-icon")?.textContent.trim() || "📘",
    summary: card.querySelector(".browse-summary")?.textContent.trim() || "",
    body: card.querySelector(".browse-details-body")
  }));
  let readGuides = new Set((store(READ_KEY, []) || []).filter(title => guides.some(g => g.title === title)));
  const guideApp = el("div", { class: "guide-app" });
  const guideProgress = el("div", { class: "guide-progress" });
  const guideRows = el("ul", { class: "guide-rows", "aria-label": "Guides" });
  guideApp.append(guideProgress, guideRows);
  guidesSection?.querySelector(".section-heading")?.after(guideApp);

  function renderGuides() {
    const done = guides.filter(g => readGuides.has(g.title)).length;
    const bar = el("span", { class: "guide-bar" }, [el("span", { class: "guide-bar-fill" })]);
    bar.firstChild.style.width = `${guides.length ? (done / guides.length) * 100 : 0}%`;
    guideProgress.replaceChildren(
      el("p", {}, [el("strong", { text: `${done} of ${guides.length} read` }),
        el("span", { text: done === guides.length ? "You’re ready for your first trip." : "Short reads for your first trip." })]),
      bar
    );
    guideRows.replaceChildren(...guides.map((guide, index) => {
      const read = readGuides.has(guide.title);
      return el("li", {}, [el("button", {
        type: "button", class: "guide-row" + (read ? " is-read" : ""),
        "aria-label": `${guide.title}${read ? ", read" : ""}`,
        onclick: event => openGuide(index, event.currentTarget)
      }, [
        el("span", { class: "guide-icon", "aria-hidden": "true", text: guide.icon }),
        el("span", { class: "guide-text" }, [el("strong", { text: guide.title }), el("small", { text: guide.summary })]),
        read ? svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 18) : null,
        svg('<path d="M9 5l7 7-7 7"/>', 16)
      ])]);
    }));
    guideRows.querySelectorAll(".guide-row").forEach(row => {
      const icons = row.querySelectorAll(".ico");
      if (icons.length === 2) icons[0].classList.add("guide-check");
      icons[icons.length - 1].classList.add("guide-chev");
    });
    const detail = $("moreGuidesRead");
    if (detail) detail.textContent = `${done} of ${guides.length}`;
  }
  function openGuide(index, opener) {
    const guide = guides[index];
    if (!guide) return;
    track("guide_open", { guide_title: guide.title, guide_number: index + 1 });
    readGuides.add(guide.title);
    save(READ_KEY, [...readGuides]);
    renderGuides();
    $("guideSheetTitle").textContent = guide.title;
    const body = guide.body ? guide.body.cloneNode(true) : el("div");
    body.className = "detail-steps";
    const next = guides[index + 1];
    const allRead = readGuides.size === guides.length;
    const footer = next
      ? el("button", { type: "button", class: "guide-next", onclick: () => openGuide(index + 1) }, [
          el("span", {}, [el("small", { text: "Next guide" }), el("strong", { text: next.title })]),
          el("span", { class: "guide-next-icon", "aria-hidden": "true", text: next.icon }),
          svg('<path d="M9 5l7 7-7 7"/>', 18)
        ])
      : el("div", { class: "guide-finish" }, [
          el("p", { text: allRead ? "That’s every guide. Have a great trip." : "That’s the last guide." }),
          el("button", { type: "button", class: "btn primary", text: "Done", onclick: () => closeSheet($("guideSheet")) })
        ]);
    $("guideSheetContent").replaceChildren(
      el("div", { class: "detail-hero" }, [
        el("span", { class: "detail-emoji", "aria-hidden": "true", text: guide.icon }),
        el("div", {}, [
          el("p", { class: "detail-kicker", text: `Guide ${index + 1} of ${guides.length}` }),
          el("h3", { text: guide.title }),
          el("p", { text: guide.summary })
        ])
      ]),
      body, footer
    );
    const dialog = $("guideSheet");
    if (dialog.open) {
      dialog.querySelector(".sheet-body").scrollTop = 0;
      if (!reduceMotion()) $("guideSheetContent").animate([{ opacity: 0, transform: "translateX(16px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
    } else {
      openSheet(dialog, opener);
    }
  }

  /* ================= Toast ================= */
  let toastNode = null, toastTimer = null;
  function toast(message, action) {
    if (!toastNode) {
      toastNode = el("div", { class: "tool-toast", role: "status", "aria-live": "polite" });
      document.body.append(toastNode);
    }
    toastNode.replaceChildren(el("span", { text: message }));
    if (action) {
      toastNode.append(el("button", { type: "button", text: action.label, onclick: () => { hideToast(); action.run(); } }));
    }
    toastNode.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, action ? 5200 : 3200);
  }
  function hideToast() { toastNode?.classList.remove("is-visible"); }

  /* ================= Settings ================= */
  const settingsSheet = $("settingsSheet");
  function syncSettings() {
    const pref = window.CampTheme ? window.CampTheme.get() : "light";
    settingsSheet.querySelectorAll('input[name="appearance"]').forEach(input => { input.checked = input.value === pref; });
    let units = "mi";
    try { units = localStorage.getItem("camping-classics-units") === "km" ? "km" : "mi"; } catch (_) { /* default */ }
    settingsSheet.querySelectorAll('input[name="units"]').forEach(input => { input.checked = input.value === units; });
    $("appearanceAutoName").textContent = phone.matches ? "Match my phone" : "Match my computer";
  }
  settingsSheet?.addEventListener("change", event => {
    if (event.target.name === "appearance" && window.CampTheme) {
      window.CampTheme.set(event.target.value);
      track("theme_change", { theme: event.target.value });
    }
    if (event.target.name === "units") {
      try { localStorage.setItem("camping-classics-units", event.target.value); } catch (_) { /* session only */ }
      document.dispatchEvent(new CustomEvent("camp-units"));
      track("units_change", { units: event.target.value });
    }
  });
  document.addEventListener("camp-theme", syncSettings);

  /* ================= Share my trip plan ================= */
  const shareFields = ["shareWhere", "shareStart", "shareEnd", "shareTime", "sharePeople", "shareNotes"];
  let shareTripName = "";
  function shareMessage() {
    const where = $("shareWhere").value.trim();
    const start = parseISO($("shareStart").value);
    const end = parseISO($("shareEnd").value);
    const timeValue = $("shareTime").value;
    const people = Number($("sharePeople").value) || 0;
    const notes = $("shareNotes").value.trim();
    let back = end ? fmtDay(end) : "";
    if (timeValue && /^\d{2}:\d{2}$/.test(timeValue)) {
      const [h, m] = timeValue.split(":").map(Number);
      const t = new Date(2000, 0, 1, h, m);
      back = back ? `${back} by ${fmtTime(t)}` : `by ${fmtTime(t)}`;
    }
    const lines = [shareTripName ? `My camping trip plan: ${shareTripName}` : "My camping trip plan"];
    if (where) lines.push(`Where: ${where}`);
    if (start) lines.push(`Leaving: ${fmtDay(start)}`);
    if (back) lines.push(`Back: ${back}`);
    if (people) lines.push(`Group: ${people === 1 ? "Just me" : people + " people"}`);
    if (notes) lines.push(`Notes: ${notes}`);
    lines.push("", "If you haven’t heard from me by then, please check in.");
    return lines.join("\n");
  }
  function updateShare() {
    const text = shareMessage();
    $("sharePreview").textContent = text;
    $("shareText").href = "sms:?&body=" + encodeURIComponent(text);
    $("shareEmail").href = "mailto:?subject=" + encodeURIComponent(shareTripName ? `Trip plan: ${shareTripName}` : "My camping trip plan") + "&body=" + encodeURIComponent(text);
    $("shareStatus").textContent = "";
  }
  function prepareShare() {
    const t = trip();
    shareTripName = (t.tripName || "").trim();
    if (!$("shareStart").value) $("shareStart").value = t.startDate || "";
    if (!$("shareEnd").value) $("shareEnd").value = t.endDate || "";
    if (!$("sharePeople").value) $("sharePeople").value = t.campers || "";
    $("shareNative").hidden = !navigator.share;
    updateShare();
  }
  shareFields.forEach(id => $(id)?.addEventListener("input", updateShare));
  $("shareNative")?.addEventListener("click", async () => {
    try { await navigator.share({ title: "My camping trip plan", text: shareMessage() }); track("share_plan", { method: "share_sheet" }); }
    catch (error) { if (error && error.name !== "AbortError") $("shareStatus").textContent = "Sharing didn’t open. Try Text, Email or Copy."; }
  });
  $("shareText")?.addEventListener("click", () => track("share_plan", { method: "text" }));
  $("shareEmail")?.addEventListener("click", () => track("share_plan", { method: "email" }));
  $("shareCopy")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(shareMessage());
      track("share_plan", { method: "copy" });
      $("shareStatus").textContent = "Copied. Paste it into any message.";
    } catch (_) {
      $("shareStatus").textContent = "Couldn’t copy here. Select the message above and copy it.";
    }
  });

  /* ================= Add trip to calendar ================= */
  function icsEscape(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  }
  function icsFold(line) {
    const out = [];
    let rest = line;
    while (rest.length > 60) { out.push(rest.slice(0, 60)); rest = " " + rest.slice(60); }
    out.push(rest);
    return out.join("\r\n");
  }
  const ymd = date => `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
  function calendarValues() {
    const start = parseISO($("calStart").value);
    let end = parseISO($("calEnd").value) || start;
    if (!start) return { error: "Pick the first day of your trip." };
    if (end < start) return { error: "The last day needs to be on or after the first day." };
    if ((end - start) / 86400000 > 60) end = addDays(start, 60);
    const title = $("calTitle").value.trim() || "Camping trip";
    const where = $("calWhere").value.trim();
    const t = trip();
    const notes = [];
    if (t.total) notes.push(`Packing list: ${t.packed} of ${t.total} packed`);
    notes.push("Open your packing list: https://camping-classics.pages.dev/#checklist");
    return { start, end, title, where, details: notes.join("\n") };
  }
  function updateGoogleLink() {
    const v = calendarValues();
    const link = $("calGoogle");
    if (v.error) { link.href = "https://calendar.google.com/"; return; }
    const params = new URLSearchParams({
      action: "TEMPLATE", text: v.title, dates: `${ymd(v.start)}/${ymd(addDays(v.end, 1))}`, details: v.details
    });
    if (v.where) params.set("location", v.where);
    link.href = "https://calendar.google.com/calendar/render?" + params.toString();
  }
  function prepareCalendar() {
    const t = trip();
    $("calTitle").value = $("calTitle").value || (t.tripName ? t.tripName : "Camping trip");
    if (!$("calStart").value) $("calStart").value = t.startDate || "";
    if (!$("calEnd").value) $("calEnd").value = t.endDate || t.startDate || "";
    $("calStatus").textContent = "";
    updateGoogleLink();
  }
  ["calTitle", "calStart", "calEnd", "calWhere"].forEach(id => ["input", "change"].forEach(type => $(id)?.addEventListener(type, () => { $("calStatus").textContent = ""; updateGoogleLink(); })));
  $("calGoogle")?.addEventListener("click", event => {
    updateGoogleLink();
    const v = calendarValues();
    if (v.error) { event.preventDefault(); $("calStatus").textContent = v.error; $("calStatus").classList.add("is-error"); return; }
    track("calendar_add", { calendar: "google", trip_days: Math.round((v.end - v.start) / 86400000) + 1 });
  });
  $("calendarForm")?.addEventListener("submit", event => {
    event.preventDefault();
    const status = $("calStatus");
    const v = calendarValues();
    status.classList.toggle("is-error", Boolean(v.error));
    if (v.error) { status.textContent = v.error; return; }
    const reminder = Number($("calReminder").value);
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    const uid = `${ymd(v.start)}-${Math.random().toString(36).slice(2, 10)}@camping-classics.pages.dev`;
    const lines = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Camping Classics//Trip//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
      "BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(v.start)}`, `DTEND;VALUE=DATE:${ymd(addDays(v.end, 1))}`,
      `SUMMARY:${icsEscape(v.title)}`,
      v.where ? `LOCATION:${icsEscape(v.where)}` : null,
      `DESCRIPTION:${icsEscape(v.details)}`,
      "TRANSP:TRANSPARENT"
    ];
    if (reminder) {
      // All-day events start at midnight; 6 hours earlier is 6 PM the evening before.
      const trigger = reminder === 1 ? "-PT6H" : `-P${reminder - 1}DT6H`;
      lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsEscape("Time to pack for " + v.title)}`, `TRIGGER:${trigger}`, "END:VALARM");
    }
    lines.push("END:VEVENT", "END:VCALENDAR");
    const text = lines.filter(Boolean).map(icsFold).join("\r\n") + "\r\n";
    const url = URL.createObjectURL(new Blob([text], { type: "text/calendar;charset=utf-8" }));
    const slug = v.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "camping-trip";
    const a = el("a", { href: url, download: slug + ".ics" });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    status.textContent = "Calendar file ready. Open it to add the trip.";
    track("calendar_add", { calendar: "ics", reminder_days: reminder, trip_days: Math.round((v.end - v.start) / 86400000) + 1 });
  });

  /* ================= Sun & moon ================= */
  const RAD = Math.PI / 180;
  function sunTimes(date, lat, lon) {
    const J = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), 12) / 86400000 + 2440587.5;
    const n = Math.round(J - 2451545.0 + 0.0008);
    const Js = n - lon / 360;
    const M = ((357.5291 + 0.98560028 * Js) % 360 + 360) % 360;
    const C = 1.9148 * Math.sin(M * RAD) + 0.02 * Math.sin(2 * M * RAD) + 0.0003 * Math.sin(3 * M * RAD);
    const L = (M + C + 180 + 102.9372) % 360;
    const Jt = 2451545.0 + Js + 0.0053 * Math.sin(M * RAD) - 0.0069 * Math.sin(2 * L * RAD);
    const sinD = Math.sin(L * RAD) * Math.sin(23.4397 * RAD);
    const cosD = Math.cos(Math.asin(sinD));
    const cosW = (Math.sin(-0.833 * RAD) - Math.sin(lat * RAD) * sinD) / (Math.cos(lat * RAD) * cosD);
    if (cosW > 1) return { polar: "night" };
    if (cosW < -1) return { polar: "day" };
    const w = Math.acos(cosW) / RAD;
    const toDate = j => new Date((j - 2440587.5) * 86400000);
    return { rise: toDate(Jt - w / 360), set: toDate(Jt + w / 360) };
  }
  const SYNODIC = 29.530588853;
  function moonOn(date) {
    const night = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 22);
    const jd = night.getTime() / 86400000 + 2440587.5;
    const age = (((jd - 2451550.1) % SYNODIC) + SYNODIC) % SYNODIC;
    const phase = age / SYNODIC;
    const lit = (1 - Math.cos(2 * Math.PI * phase)) / 2;
    const names = [[0.0339, "New moon"], [0.216, "Waxing crescent"], [0.284, "First quarter"], [0.466, "Waxing gibbous"],
      [0.534, "Full moon"], [0.716, "Waning gibbous"], [0.784, "Last quarter"], [0.966, "Waning crescent"], [1.01, "New moon"]];
    return { phase, lit, name: names.find(([limit]) => phase < limit)[1] };
  }
  function moonIcon(phase, size) {
    const r = 10, c = 12;
    const lit = (1 - Math.cos(2 * Math.PI * phase)) / 2;
    const waxing = phase < 0.5;
    const rx = Math.abs(Math.cos(2 * Math.PI * phase)) * r;
    const gibbous = lit > 0.5;
    const outer = waxing ? 1 : 0;
    const inner = waxing ? (gibbous ? 1 : 0) : (gibbous ? 0 : 1);
    const ns = "http://www.w3.org/2000/svg";
    const s = document.createElementNS(ns, "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("width", size || 28);
    s.setAttribute("height", size || 28);
    s.setAttribute("aria-hidden", "true");
    s.setAttribute("class", "moon-icon");
    const disc = document.createElementNS(ns, "circle");
    disc.setAttribute("cx", c); disc.setAttribute("cy", c); disc.setAttribute("r", r);
    disc.setAttribute("class", "moon-dark");
    s.append(disc);
    if (lit > 0.02) {
      const path = document.createElementNS(ns, "path");
      path.setAttribute("class", "moon-lit");
      if (lit > 0.98) {
        path.setAttribute("d", `M${c},${c - r}A${r},${r} 0 1 1 ${c},${c + r}A${r},${r} 0 1 1 ${c},${c - r}z`);
      } else {
        path.setAttribute("d", `M${c},${c - r}A${r},${r} 0 0 ${outer} ${c},${c + r}A${rx.toFixed(2)},${r} 0 0 ${inner} ${c},${c - r}z`);
      }
      s.append(path);
    }
    return s;
  }
  let skyPlace = null;
  function prepareSky() {
    const t = trip();
    if (!$("skyStart").value) $("skyStart").value = t.startDate || isoToday(0);
    if (!$("skyEnd").value) $("skyEnd").value = t.endDate || (t.startDate ? t.startDate : isoToday(2));
    if (skyPlace) renderSky();
  }
  function skyStatus(text, error) {
    $("skyStatus").textContent = text;
    $("skyStatus").classList.toggle("is-error", Boolean(error));
  }
  function renderSky() {
    const box = $("skyResults");
    if (!skyPlace) return;
    let start = parseISO($("skyStart").value) || parseISO(isoToday(0));
    let end = parseISO($("skyEnd").value) || start;
    if (end < start) end = start;
    const nights = Math.min(10, Math.round((end - start) / 86400000) + 1);
    const days = Array.from({ length: nights }, (_, i) => addDays(start, i));
    const rows = days.map(day => ({ day, sun: sunTimes(day, skyPlace.lat, skyPlace.lon), moon: moonOn(day) }));
    const best = rows.length > 1 ? rows.reduce((a, b) => (b.moon.lit < a.moon.lit ? b : a)) : null;
    const list = el("ol", { class: "sky-days" }, rows.map(row => el("li", { class: "sky-day" + (best && row === best ? " is-best" : "") }, [
      el("div", { class: "sky-date" }, [
        el("strong", { text: row.day.toLocaleDateString(undefined, { weekday: "short" }) }),
        el("span", { text: row.day.toLocaleDateString(undefined, { month: "short", day: "numeric" }) })
      ]),
      el("div", { class: "sky-sun" }, row.sun.polar
        ? [el("span", { text: row.sun.polar === "day" ? "Sun up all day" : "Sun stays down" })]
        : [
            el("span", { class: "sky-rise" }, [svg('<path d="M12 3v6M8.5 6.5L12 3l3.5 3.5M4 18a8 8 0 0 1 16 0M2 21h20"/>', 16), el("span", { text: fmtTime(row.sun.rise) })]),
            el("span", { class: "sky-set" }, [svg('<path d="M12 9V3M8.5 5.5L12 9l3.5-3.5M4 18a8 8 0 0 1 16 0M2 21h20"/>', 16), el("span", { text: fmtTime(row.sun.set) })])
          ]),
      el("div", { class: "sky-moon" }, [
        moonIcon(row.moon.phase, 26),
        el("span", {}, [el("strong", { text: row.moon.name }), el("small", { text: `${Math.round(row.moon.lit * 100)}% lit` })])
      ])
    ])));
    const parts = [
      el("div", { class: "sky-head" }, [
        el("strong", { text: skyPlace.label }),
        el("span", { text: `Times are in your ${phone.matches ? "phone" : "computer"}’s time zone.` })
      ])
    ];
    if (best) {
      const label = best.day.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
      parts.push(el("p", { class: "sky-best" }, [
        el("span", { "aria-hidden": "true", text: "✦" }),
        el("span", {}, [el("strong", { text: "Best night for stars: " }), document.createTextNode(`${label}, when the moon is ${Math.round(best.moon.lit * 100)}% lit.`)])
      ]));
    }
    parts.push(list);
    box.replaceChildren(...parts);
    box.hidden = false;
  }
  $("skyLocate")?.addEventListener("click", () => {
    if (!navigator.geolocation) { skyStatus("This browser can’t share your location. Search for a city instead.", true); return; }
    skyStatus("Finding you…");
    navigator.geolocation.getCurrentPosition(position => {
      skyPlace = { lat: position.coords.latitude, lon: position.coords.longitude, label: "Near your location" };
      track("sky_lookup", { source: "my_location" });
      skyStatus("");
      renderSky();
    }, () => skyStatus("Location is off for this site. Search for a city or ZIP code instead.", true),
    { enableHighAccuracy: false, timeout: 12000, maximumAge: 600000 });
  });
  $("skyForm")?.addEventListener("submit", async event => {
    event.preventDefault();
    const query = $("skyPlace").value.trim();
    if (!query) { if (skyPlace) renderSky(); else skyStatus("Use your location or type a city or ZIP code.", true); return; }
    if (!window.CampApp || !window.CampApp.geocode) return;
    skyStatus("Looking that up…");
    try {
      const place = await window.CampApp.geocode(query);
      if (!Number.isFinite(place.lat) || !Number.isFinite(place.lon)) throw new Error("We couldn’t find that place.");
      skyPlace = { lat: place.lat, lon: place.lon, label: "Near " + String(place.label || query).split(",").slice(0, 2).join(",") };
      track("sky_lookup", { source: "search" });
      skyStatus("");
      renderSky();
    } catch (error) {
      skyStatus(error && error.message ? error.message : "We couldn’t find that place. Try a ZIP code.", true);
    }
  });
  ["skyStart", "skyEnd"].forEach(id => $(id)?.addEventListener("change", renderSky));

  /* ================= Campfire recipes ================= */
  const RECIPES = [
    { id: "smores", icon: "🍫", name: "Classic s’mores", time: 5, serves: "Each person", blurb: "Toasted marshmallow and chocolate between graham crackers.",
      ingredients: ["Graham crackers", "Marshmallows", "Chocolate bars", "Roasting sticks"],
      steps: ["Break a graham cracker in half and put a piece of chocolate on one half.", "Toast a marshmallow over hot coals, turning it slowly until golden.", "Slide it onto the chocolate, top with the other cracker, and press gently."],
      tip: "Toast over glowing coals rather than flames for an even golden marshmallow. Let it cool a moment before biting." },
    { id: "foil", icon: "🥔", name: "Foil-packet dinner", time: 35, serves: "4", blurb: "Meat and vegetables steamed in foil right on the coals.",
      ingredients: ["Heavy-duty foil", "Smoked sausage or chicken", "Potatoes", "Carrots", "Onion", "Butter or olive oil", "Salt and pepper"],
      steps: ["Cut potatoes, carrots and onion into small, even pieces so they cook at the same speed.", "Lay out a large sheet of foil for each person. Add vegetables, sliced meat, a little butter, salt and pepper.", "Fold the foil into a sealed packet, then wrap in a second sheet.", "Cook on hot coals for 20 to 30 minutes, turning once with tongs.", "Open carefully, away from your face, and check that the meat is cooked through and the potatoes are tender."],
      tip: "Use oven mitts and tongs, as steam escapes fast when you open the packet. Chicken is done at 165°F (74°C)." },
    { id: "banana", icon: "🍌", name: "Banana boats", time: 10, serves: "Each person", blurb: "A warm, gooey dessert baked in the banana peel.",
      ingredients: ["Bananas", "Chocolate chips", "Mini marshmallows", "Heavy-duty foil"],
      steps: ["Leave the peel on and slice each banana lengthwise, without cutting through the bottom.", "Open the slit and fill with chocolate chips and mini marshmallows.", "Wrap in foil and set near the coals for 5 to 8 minutes, until melted.", "Unwrap and eat with a spoon."],
      tip: "Great for kids to build themselves. Grown-ups can handle the coals." },
    { id: "tacos", icon: "🌮", name: "Walking tacos", time: 15, serves: "4", blurb: "Taco fillings served right in a bag of chips. No plates needed.",
      ingredients: ["Single-serve bags of corn chips", "Ground beef or canned beans", "Taco seasoning", "Shredded cheese", "Salsa", "Shredded lettuce", "Sour cream"],
      steps: ["Cook the beef in a skillet until browned, or warm the beans. Stir in taco seasoning.", "Crush the chips gently in their bags and open the tops.", "Spoon in the filling, then add cheese, salsa, lettuce and sour cream.", "Eat straight from the bag with a fork."],
      tip: "Keep cold toppings in the cooler until you’re ready to eat." },
    { id: "pizza", icon: "🍕", name: "Pie-iron pizza pockets", time: 15, serves: "4", blurb: "Crispy toasted sandwiches filled with pizza toppings.",
      ingredients: ["Pie iron", "Sliced bread", "Butter", "Pizza sauce", "Shredded mozzarella", "Pepperoni"],
      steps: ["Butter one side of two slices of bread.", "Place one slice butter-side down in the pie iron. Add sauce, cheese and pepperoni.", "Top with the second slice, butter-side up, and close the iron.", "Hold over the coals for 3 to 4 minutes per side, checking until golden."],
      tip: "The iron gets very hot. Set it down on a rock or the grate, never on the ground near people." },
    { id: "corn", icon: "🌽", name: "Corn on the cob", time: 25, serves: "4", blurb: "Sweet corn roasted in its husk.",
      ingredients: ["Corn in the husk", "Butter", "Salt"],
      steps: ["Soak the corn, husks on, in water for 10 minutes.", "Lay the corn on the grate over medium coals.", "Cook for 15 to 20 minutes, turning every few minutes.", "Let it cool slightly, peel back the husk, and add butter and salt."],
      tip: "Soaking keeps the husks from burning and steams the corn inside." },
    { id: "hash", icon: "🍳", name: "Skillet breakfast hash", time: 25, serves: "4", blurb: "Potatoes, eggs and sausage in one pan.",
      ingredients: ["Cast-iron skillet", "Frozen hash browns", "Breakfast sausage or bacon", "Eggs", "Bell pepper", "Shredded cheese", "Cooking oil"],
      steps: ["Heat the skillet on the grate and cook the sausage or bacon. Move it to one side.", "Add a little oil and the hash browns. Cook, flipping now and then, until crispy.", "Stir in diced pepper, then make small wells and crack in the eggs.", "Cover with foil and cook until the eggs are set. Top with cheese."],
      tip: "Cook eggs until the whites are firm. Keep raw eggs and meat cold until you cook them." },
    { id: "popcorn", icon: "🍿", name: "Campfire popcorn", time: 10, serves: "2–4", blurb: "Popcorn popped in a foil pouch over the fire.",
      ingredients: ["Popcorn kernels", "Cooking oil", "Heavy-duty foil", "Salt", "Long-handled tongs"],
      steps: ["Place 3 tablespoons of kernels and 1 tablespoon of oil in the middle of a large foil square.", "Fold into a loose, roomy pouch, sealing the edges tightly so it can puff up.", "Hold over hot coals with tongs, shaking often, until the popping slows.", "Open carefully and season with salt."],
      tip: "Leave plenty of room in the pouch. The popcorn needs space to expand." },
    { id: "cocoa", icon: "☕", name: "Hot cocoa", time: 10, serves: "4", blurb: "A cozy mug before bed.",
      ingredients: ["Hot cocoa mix", "Water or milk", "Camp pot", "Mugs", "Mini marshmallows"],
      steps: ["Heat water or milk in a pot until steaming, not boiling.", "Stir in cocoa mix following the package.", "Pour into mugs and top with marshmallows."],
      tip: "Milk can stay in the cooler until you need it. Shelf-stable milk boxes work well too." }
  ];
  const recipesSheet = $("recipesSheet");
  const recipeBack = recipesSheet.querySelector(".sheet-back");
  function showRecipeList(animate) {
    $("recipeDetail").hidden = true;
    $("recipeList").hidden = false;
    recipeBack.hidden = true;
    $("recipesSheetTitle").textContent = "Campfire recipes";
    recipesSheet.classList.remove("is-detail");
    recipesSheet.querySelector(".sheet-body").scrollTop = 0;
    if (animate && !reduceMotion()) $("recipeList").animate([{ opacity: 0, transform: "translateX(-14px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  function renderRecipeList() {
    $("recipeList").replaceChildren(
      el("p", { class: "sheet-lede", text: "Simple meals and treats for the campfire. Add what you need to your packing list in one tap." }),
      el("ul", { class: "recipe-rows" }, RECIPES.map(recipe => el("li", {}, [el("button", {
        type: "button", class: "recipe-row", onclick: () => showRecipe(recipe.id)
      }, [
        el("span", { class: "recipe-icon", "aria-hidden": "true", text: recipe.icon }),
        el("span", { class: "recipe-text" }, [
          el("strong", { text: recipe.name }),
          el("small", { text: recipe.blurb })
        ]),
        el("span", { class: "recipe-time", text: `${recipe.time} min` })
      ])])))
    );
  }
  function showRecipe(id) {
    const recipe = RECIPES.find(item => item.id === id);
    if (!recipe) return;
    track("recipe_open", { recipe: recipe.name });
    const status = el("p", { class: "tool-status", "aria-live": "polite" });
    const addBtn = el("button", { type: "button", class: "btn primary" }, [svg('<path d="M12 5v14M5 12h14"/>', 16), el("span", { text: "Add ingredients to packing list" })]);
    addBtn.addEventListener("click", () => {
      if (!window.CampApp || !window.CampApp.addPackingItems) return;
      const added = window.CampApp.addPackingItems(recipe.ingredients, "Food & Water");
      track("recipe_add_ingredients", { recipe: recipe.name, items_added: added });
      if (added) {
        status.textContent = `Added ${added} ${added === 1 ? "item" : "items"} to Food & Water.`;
        toast(`Added ${added} ${added === 1 ? "item" : "items"} to your packing list.`, {
          label: "View", run: () => { closeSheet(recipesSheet, true); goTo("checklist"); }
        });
      } else {
        status.textContent = "These are already on your packing list.";
      }
    });
    $("recipeDetail").replaceChildren(
      el("div", { class: "detail-hero" }, [
        el("span", { class: "detail-emoji", "aria-hidden": "true", text: recipe.icon }),
        el("div", {}, [el("h3", { text: recipe.name }), el("p", { text: recipe.blurb })])
      ]),
      el("dl", { class: "detail-facts" }, [
        el("div", {}, [el("dt", { text: "Time" }), el("dd", { text: `About ${recipe.time} min` })]),
        el("div", {}, [el("dt", { text: "Serves" }), el("dd", { text: recipe.serves })])
      ]),
      el("div", { class: "detail-steps" }, [
        el("h4", { text: "You’ll need" }),
        el("ul", { class: "ingredient-list" }, recipe.ingredients.map(item => el("li", { text: item }))),
        el("h4", { text: "How to make it" }),
        el("ol", {}, recipe.steps.map(step => el("li", { text: step })))
      ]),
      el("p", { class: "recipe-tip" }, [el("strong", { text: "Tip: " }), document.createTextNode(recipe.tip)]),
      el("div", { class: "tool-actions is-stacked" }, [addBtn]),
      status
    );
    $("recipeList").hidden = true;
    $("recipeDetail").hidden = false;
    recipeBack.hidden = false;
    recipesSheet.classList.add("is-detail");
    $("recipesSheetTitle").textContent = recipe.name;
    recipesSheet.querySelector(".sheet-body").scrollTop = 0;
    if (!reduceMotion()) $("recipeDetail").animate([{ opacity: 0, transform: "translateX(18px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  recipeBack.addEventListener("click", () => showRecipeList(true));

  /* ================= Opening tools ================= */
  const TOOLS = {
    settings: () => { syncSettings(); return settingsSheet; },
    share: () => { prepareShare(); return $("shareSheet"); },
    calendar: () => { prepareCalendar(); return $("calendarSheet"); },
    sky: () => { prepareSky(); return $("skySheet"); },
    recipes: () => { showRecipeList(false); return recipesSheet; }
  };
  document.addEventListener("click", event => {
    const trigger = event.target.closest("[data-tool]");
    if (!trigger || !TOOLS[trigger.dataset.tool]) return;
    event.preventDefault();
    track("tool_open", { tool: trigger.dataset.tool, from: trigger.closest(".more-menu") ? "more_menu" : "camp_tools" });
    openSheet(TOOLS[trigger.dataset.tool](), trigger);
  });

  // Phone tabs: which screens people use
  let lastScreen = window.AppShell ? window.AppShell.current() : null;
  document.addEventListener("appscreen", event => {
    const screen = event.detail && event.detail.screen;
    if (!screen || screen === lastScreen) return;
    if (lastScreen) track("tab_view", { tab: screen });
    lastScreen = screen;
  });

  renderRecipeList();
  renderGames();
  renderGuides();
  window.CampTools = { openGame, openGuide, open: name => TOOLS[name] && openSheet(TOOLS[name]()) };
})();
