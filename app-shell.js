/* Camping Classics phone layout: one screen at a time with a bottom tab bar.
   Desktop keeps the full page with the sidebar. */
(function () {
  "use strict";

  const phone = matchMedia("(max-width: 900px)");
  const SCREENS = {
    home: { title: "Home", ids: ["home"] },
    plan: { title: "Plan", ids: ["planner", "checklist"] },
    trips: { title: "Trips", ids: ["saved-trips"] },
    camps: { title: "Camps", ids: ["camp-finder"] },
    more: { title: "More", ids: ["more", "games", "guides", "camp-tools"] }
  };
  const idToScreen = {};
  Object.entries(SCREENS).forEach(([screen, info]) => info.ids.forEach(id => { idToScreen[id] = screen; }));

  const root = document.documentElement;
  const tabs = [...document.querySelectorAll("#tabBar .tab")];
  const title = document.getElementById("appTitle");
  const scrollMemory = {};
  let current = null;
  const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  function idFromHash(hash) {
    try { return decodeURIComponent(String(hash || "").replace(/^#/, "")); } catch (_) { return ""; }
  }

  function setTabs(screen) {
    tabs.forEach(tab => {
      const on = tab.dataset.tab === screen;
      if (on) tab.setAttribute("aria-current", "page"); else tab.removeAttribute("aria-current");
    });
    if (title) title.textContent = SCREENS[screen].title;
    document.title = screen === "home" ? "Camping Classics" : SCREENS[screen].title + " | Camping Classics";
  }

  function scrollToAnchor(id) {
    const el = document.getElementById(id);
    if (!el) return;
    const first = SCREENS[idToScreen[id]] && SCREENS[idToScreen[id]].ids[0] === id;
    if (first) { window.scrollTo(0, 0); return; }
    el.scrollIntoView({ block: "start" });
  }

  // Show a screen. anchor: an element id to land on; restore: return to where this screen was left.
  function show(screen, options) {
    const opts = options || {};
    if (!SCREENS[screen]) screen = "home";
    if (!phone.matches) {
      if (opts.anchor) document.getElementById(opts.anchor)?.scrollIntoView({ block: "start" });
      return;
    }
    const changed = current !== screen;
    if (current && changed) scrollMemory[current] = window.scrollY;
    current = screen;
    root.dataset.screen = screen;
    setTabs(screen);

    if (opts.anchor && !(opts.restore && SCREENS[screen].ids[0] === opts.anchor)) {
      requestAnimationFrame(() => scrollToAnchor(opts.anchor));
    } else {
      window.scrollTo(0, opts.restore ? (scrollMemory[screen] || 0) : 0);
    }

    if (changed && !reduceMotion()) {
      document.querySelector("main")?.animate(
        [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
        { duration: 200, easing: "cubic-bezier(.2,.8,.2,1)" }
      );
    }
    updateTopBar();
    updatePlanSwitch();
    document.dispatchEvent(new CustomEvent("appscreen", { detail: { screen } }));
  }

  function go(target, options) {
    const id = idToScreen[target] ? target : (SCREENS[target] ? SCREENS[target].ids[0] : "home");
    const screen = idToScreen[id];
    if (phone.matches && location.hash !== "#" + id) history.pushState({ screen }, "", "#" + id);
    show(screen, Object.assign({ anchor: id }, options || {}));
  }

  /* Tab bar: tapping the current tab scrolls back to the top, like iOS */
  tabs.forEach(tab => tab.addEventListener("click", event => {
    if (!phone.matches) return;
    event.preventDefault();
    const screen = tab.dataset.tab;
    if (screen === current) {
      window.scrollTo({ top: 0, behavior: reduceMotion() ? "auto" : "smooth" });
      return;
    }
    const first = SCREENS[screen].ids[0];
    if (location.hash !== "#" + first) history.pushState({ screen }, "", "#" + first);
    show(screen, { restore: true });
  }));

  /* Every in-page link (#planner, #saved-trips, ...) goes to the right screen */
  document.addEventListener("click", event => {
    if (!phone.matches || event.defaultPrevented) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href^="#"]');
    if (!link || link.closest("#tabBar")) return;
    const id = idFromHash(link.getAttribute("href"));
    if (!idToScreen[id]) return;
    event.preventDefault();
    go(id);
  });

  window.addEventListener("popstate", () => {
    const id = idFromHash(location.hash);
    show(idToScreen[id] || "home", { anchor: idToScreen[id] ? id : null, restore: true });
  });

  /* Top bar gets a hairline once content scrolls under it */
  function updateTopBar() {
    document.body.classList.toggle("is-scrolled", window.scrollY > 4);
  }
  window.addEventListener("scroll", () => { updateTopBar(); updatePlanSwitch(); }, { passive: true });

  /* Plan screen: Details | Packing follows the scroll position */
  const planLinks = [...document.querySelectorAll(".plan-switch [data-plan-step]")];
  const planSwitch = document.querySelector(".plan-switch");
  function updatePlanSwitch() {
    if (!planSwitch || current !== "plan") return;
    const checklist = document.getElementById("checklist");
    const switchBottom = planSwitch.getBoundingClientRect().bottom;
    const packing = checklist && checklist.getBoundingClientRect().top <= switchBottom + 80;
    planSwitch.dataset.step = packing ? "checklist" : "planner";
    planLinks.forEach(a => a.setAttribute("aria-selected", String(a.dataset.planStep === planSwitch.dataset.step)));
  }

  /* More screen: feedback opens the existing feedback form */
  document.getElementById("moreFeedback")?.addEventListener("click", () => document.getElementById("feedbackButton")?.click());

  function applyLayout() {
    if (phone.matches) {
      const id = idFromHash(location.hash);
      show(idToScreen[id] || current || "home", { anchor: idToScreen[id] ? id : null, restore: true });
    } else {
      delete root.dataset.screen;
      current = null;
      document.title = "Camping Classics";
    }
  }
  phone.addEventListener("change", applyLayout);
  applyLayout();

  window.AppShell = {
    go,
    // Make sure an element's screen is showing (used before scrolling to it)
    reveal(id) { if (phone.matches && idToScreen[id] && idToScreen[id] !== current) go(id); },
    isPhone: () => phone.matches,
    current: () => current
  };
})();
