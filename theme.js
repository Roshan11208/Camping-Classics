(() => {
  const key = "camping-classics-theme";
  const system = matchMedia("(prefers-color-scheme: dark)");
  let choice = "system";
  function readChoice() {
    try { return localStorage.getItem(key) || "system"; }
    catch { return "system"; }
  }
  function apply(value) {
    choice = ["light", "dark"].includes(value) ? value : "system";
    const dark = choice === "dark" || (choice === "system" && system.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    const control = document.getElementById("themeChoice");
    if (control) control.value = choice;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#101b17" : "#163e32");
  }
  apply(readChoice());
  system.addEventListener("change", () => apply(choice));
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) apply(readChoice());
  });
  document.addEventListener("DOMContentLoaded", () => {
    apply(choice);
    document.getElementById("themeChoice").addEventListener("change", event => {
      apply(event.target.value);
      try {
        if (choice === "system") localStorage.removeItem(key);
        else localStorage.setItem(key, choice);
      } catch { /* The theme still works for this page. */ }
    });
  });
})();
