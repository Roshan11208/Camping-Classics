(() => {
  const key = "camping-classics-theme";
  const systemDark = window.matchMedia ? matchMedia("(prefers-color-scheme: dark)") : null;

  // Saved choice: "light", "dark" or "system" (match the phone or computer)
  function readPref() {
    try {
      const value = localStorage.getItem(key);
      return value === "dark" || value === "system" ? value : "light";
    } catch { return "light"; }
  }
  function resolve(pref) {
    if (pref === "system") return systemDark && systemDark.matches ? "dark" : "light";
    return pref === "dark" ? "dark" : "light";
  }
  function apply(theme) {
    document.documentElement.dataset.theme = theme;
    const dark = theme === "dark";
    const button = document.getElementById("themeChoice");
    if (button) {
      button.setAttribute("aria-pressed", String(dark));
      button.title = dark ? "Switch to light mode" : "Switch to dark mode";
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0d1210" : "#f7f4ec");
  }
  function setPref(pref) {
    const value = pref === "dark" || pref === "system" ? pref : "light";
    try { localStorage.setItem(key, value); } catch { /* Keep this page usable without storage. */ }
    apply(resolve(value));
    document.dispatchEvent(new CustomEvent("camp-theme", { detail: { pref: value } }));
  }

  apply(resolve(readPref()));
  systemDark?.addEventListener?.("change", () => { if (readPref() === "system") apply(resolve("system")); });
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) apply(resolve(readPref()));
  });
  window.CampTheme = { get: readPref, set: setPref };

  document.addEventListener("DOMContentLoaded", () => {
    apply(document.documentElement.dataset.theme);
    document.getElementById("themeChoice").addEventListener("click", () => {
      setPref(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
    });
  });
})();
