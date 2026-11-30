(() => {
  const key = "camping-classics-theme";
  function readTheme() {
    try { return localStorage.getItem(key) === "dark" ? "dark" : "light"; }
    catch { return "light"; }
  }
  function apply(theme) {
    document.documentElement.dataset.theme = theme;
    const dark = theme === "dark";
    const button = document.getElementById("themeChoice");
    if (button) {
      button.setAttribute("aria-pressed", String(dark));
      button.title = dark ? "Switch to light mode" : "Switch to dark mode";
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#101b17" : "#163e32");
  }
  apply(readTheme());
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) apply(readTheme());
  });
  document.addEventListener("DOMContentLoaded", () => {
    apply(document.documentElement.dataset.theme);
    document.getElementById("themeChoice").addEventListener("click", () => {
      const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      apply(theme);
      try { localStorage.setItem(key, theme); } catch { /* Keep this page usable without storage. */ }
    });
  });
})();
