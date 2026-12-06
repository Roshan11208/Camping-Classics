/* Camping Classics accounts: optional sign-in that syncs saved trips with Supabase.
   Planning works without an account; saving trips requires one. */
(function () {
  "use strict";

  const SUPABASE_URL = "https://rrxbohzpnersqjuvyqfr.supabase.co";
  const SUPABASE_KEY = "sb_publishable_gVhAuxwlgveqY1KomyWJ2g_XFpvnggs";
  const MIN_PASSWORD = 8;
  // Analytics: records only that a sign-in or sign-up happened and how (never the email).
  function track(name, params) {
    if (typeof window.gtag === "function") window.gtag("event", name, params || {});
  }
  // Email + password sign-in. Shown on preview links for testing; on the live site it stays
  // off until Supabase can send code emails (Authentication > Emails > SMTP). Set to true then.
  const EMAIL_ACCOUNTS_LIVE = true;
  const EMAIL_ACCOUNTS = EMAIL_ACCOUNTS_LIVE || location.hostname !== "camping-classics.pages.dev";

  const DEVICE_TRIPS_KEY = "camping-classics-saved-trips-v15";
  const SESSION_KEY = "camping-classics-session-v1";
  const PKCE_KEY = "camping-classics-pkce-v1";
  const PENDING_ACTION_KEY = "camping-classics-pending-action-v1";
  const FLASH_KEY = "camping-classics-flash-v1";
  const IMPORT_DISMISSED_PREFIX = "camping-classics-import-dismissed-";
  const DRAFT_KEYS = [
    "camping-classics-current-checklist-v20",
    "camping-classics-current-planner-v20",
    "camping-classics-current-day-plans-v35",
    "camping-classics-active-trip-v21"
  ];

  const listeners = new Set();
  let session = readJSON(SESSION_KEY);
  let syncState = "idle"; // idle | syncing | synced | offline | error | expired
  let lastSyncedAt = 0;
  let flushTimer = 0;
  let flushing = null;
  let refreshing = null;
  let lastPullAt = 0;

  /* ---------- storage helpers ---------- */
  function readJSON(key) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  }
  function userTripsKey(uid) { return "camping-classics-account-trips-" + uid; }
  function syncMetaKey(uid) { return "camping-classics-account-sync-" + uid; }
  function readSyncMeta() {
    const meta = session ? readJSON(syncMetaKey(session.user.id)) : null;
    return meta && typeof meta === "object" && meta.pending ? meta : { pending: {}, seq: 0, lastSyncedAt: 0 };
  }
  function writeSyncMeta(meta) { if (session) writeJSON(syncMetaKey(session.user.id), meta); }
  function readTrips(key) {
    const trips = readJSON(key);
    return Array.isArray(trips) ? trips.filter(t => t && typeof t.id === "string") : [];
  }
  function pendingCount() { return Object.keys(readSyncMeta().pending).length; }

  /* ---------- state + events ---------- */
  function setSyncState(next) {
    syncState = next;
    emit();
  }
  function emit() { listeners.forEach(fn => { try { fn(api.state()); } catch (_) {} }); }

  /* ---------- HTTP ---------- */
  function base64url(bytes) {
    let str = "";
    bytes.forEach(b => { str += String.fromCharCode(b); });
    return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function authFetch(path, body, options) {
    const opts = options || {};
    const headers = { apikey: SUPABASE_KEY, "Content-Type": "application/json" };
    if (opts.token) headers.Authorization = "Bearer " + opts.token;
    const response = await fetch(SUPABASE_URL + "/auth/v1/" + path, {
      method: opts.method || "POST",
      headers,
      body: JSON.stringify(body || {})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.msg || data.error_description || data.message || "Request failed");
      error.status = response.status;
      error.code = data.error_code || data.code || data.error || "";
      throw error;
    }
    return data;
  }

  function storeSession(data) {
    if (!data || !data.access_token || !data.user) throw new Error("Sign-in did not return a session.");
    session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: data.expires_at || Math.floor(Date.now() / 1000) + (data.expires_in || 3600),
      user: {
        id: data.user.id,
        email: data.user.email || "",
        name: (data.user.user_metadata && (data.user.user_metadata.full_name || data.user.user_metadata.name)) || "",
        createdAt: data.user.created_at || ""
      },
      expired: false
    };
    writeJSON(SESSION_KEY, session);
  }

  async function accessToken() {
    if (!session) throw Object.assign(new Error("Signed out"), { status: 401 });
    if (session.expired) throw Object.assign(new Error("Session expired"), { status: 401 });
    if (session.expires_at * 1000 - 60000 > Date.now()) return session.access_token;
    if (!refreshing) {
      refreshing = authFetch("token?grant_type=refresh_token", { refresh_token: session.refresh_token })
        .then(data => { storeSession(data); })
        .catch(error => {
          if (error.status === 400 || error.status === 401 || error.status === 403) {
            session.expired = true;
            writeJSON(SESSION_KEY, session);
            setSyncState("expired");
          }
          throw error;
        })
        .finally(() => { refreshing = null; });
    }
    await refreshing;
    return session.access_token;
  }

  async function rest(method, path, body, extraHeaders) {
    const send = async () => fetch(SUPABASE_URL + "/rest/v1/" + path, {
      method,
      headers: Object.assign({
        apikey: SUPABASE_KEY,
        Authorization: "Bearer " + await accessToken(),
        "Content-Type": "application/json"
      }, extraHeaders || {}),
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    let response = await send();
    if (response.status === 401 && session && !session.expired) {
      session.expires_at = 0; // force one refresh, then retry
      response = await send();
    }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const error = new Error(data.message || "Request failed (" + response.status + ")");
      error.status = response.status;
      throw error;
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  /* ---------- trip sync ---------- */
  function tripToRow(trip) {
    return {
      id: trip.id,
      name: String(trip.name || "Camping trip").slice(0, 120) || "Camping trip",
      data: { planner: trip.planner || {}, checklist: trip.checklist || {}, dayPlans: trip.dayPlans || [] },
      archived: trip.archived === true,
      created_ms: Number.isFinite(trip.createdAt) ? trip.createdAt : 0,
      updated_ms: Number.isFinite(trip.updatedAt) ? trip.updatedAt : 0
    };
  }
  function rowToTrip(row) {
    const data = row.data || {};
    return {
      id: row.id, name: row.name, planner: data.planner || {}, checklist: data.checklist || {},
      dayPlans: data.dayPlans || [], archived: row.archived === true,
      createdAt: Number(row.created_ms) || 0, updatedAt: Number(row.updated_ms) || 0
    };
  }

  // Called by the app after it writes the signed-in user's trips; queues what changed.
  function recordChange(beforeRaw, nextTrips) {
    if (!session) return;
    let before = [];
    try { before = JSON.parse(beforeRaw || "[]") || []; } catch (_) {}
    const prior = new Map(before.filter(t => t && t.id).map(t => [t.id, JSON.stringify(t)]));
    const meta = readSyncMeta();
    const next = new Set();
    nextTrips.forEach(trip => {
      next.add(trip.id);
      if (prior.get(trip.id) !== JSON.stringify(trip)) meta.pending[trip.id] = { op: "upsert", v: ++meta.seq };
    });
    prior.forEach((_, id) => { if (!next.has(id)) meta.pending[id] = { op: "delete", v: ++meta.seq }; });
    writeSyncMeta(meta);
    if (Object.keys(meta.pending).length) scheduleFlush();
  }

  function scheduleFlush(delay) {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => { flush().catch(() => {}); }, delay == null ? 900 : delay);
    if (syncState !== "expired") setSyncState(navigator.onLine === false ? "offline" : "syncing");
  }

  async function flush() {
    if (!session || session.expired) return;
    if (flushing) { await flushing.catch(() => {}); }
    const meta = readSyncMeta();
    const entries = Object.entries(meta.pending);
    if (!entries.length) { if (syncState === "syncing") markSynced(); return; }
    if (navigator.onLine === false) { setSyncState("offline"); return; }

    flushing = (async () => {
      setSyncState("syncing");
      const trips = new Map(readTrips(userTripsKey(session.user.id)).map(t => [t.id, t]));
      const upserts = [], deletes = [];
      entries.forEach(([id, op]) => {
        if (op.op === "upsert" && trips.has(id)) upserts.push(tripToRow(trips.get(id)));
        else deletes.push(id);
      });
      for (let i = 0; i < upserts.length; i += 50) {
        await rest("POST", "trips?on_conflict=user_id,id", upserts.slice(i, i + 50),
          { Prefer: "resolution=merge-duplicates,return=minimal" });
      }
      if (deletes.length) {
        const list = deletes.map(id => '"' + id.replace(/["\\]/g, "") + '"').join(",");
        await rest("DELETE", "trips?id=in.(" + encodeURIComponent(list) + ")");
      }
      const latest = readSyncMeta();
      entries.forEach(([id, op]) => { if (latest.pending[id] && latest.pending[id].v === op.v) delete latest.pending[id]; });
      writeSyncMeta(latest);
      if (Object.keys(latest.pending).length) scheduleFlush(200);
      else markSynced();
    })();

    try { await flushing; }
    catch (error) { handleSyncError(error); throw error; }
    finally { flushing = null; }
  }

  function markSynced() {
    lastSyncedAt = Date.now();
    const meta = readSyncMeta();
    meta.lastSyncedAt = lastSyncedAt;
    writeSyncMeta(meta);
    setSyncState("synced");
  }

  function handleSyncError(error) {
    if (session && session.expired) setSyncState("expired");
    else if (navigator.onLine === false || error instanceof TypeError) setSyncState("offline");
    else setSyncState("error");
  }

  async function pull() {
    if (!session || session.expired || navigator.onLine === false) return;
    lastPullAt = Date.now();
    try {
      if (pendingCount()) await flush();
      setSyncState("syncing");
      const rows = await rest("GET", "trips?select=id,name,data,archived,created_ms,updated_ms&order=updated_ms.desc");
      const key = userTripsKey(session.user.id);
      const local = new Map(readTrips(key).map(t => [t.id, t]));
      const pending = readSyncMeta().pending;
      const merged = [];
      const seen = new Set();
      (rows || []).forEach(row => {
        seen.add(row.id);
        if (pending[row.id]) { if (pending[row.id].op === "upsert" && local.has(row.id)) merged.push(local.get(row.id)); }
        else merged.push(rowToTrip(row));
      });
      local.forEach((trip, id) => { if (!seen.has(id) && pending[id] && pending[id].op === "upsert") merged.push(trip); });
      writeJSON(key, merged);
      markSynced();
      notifyApp("tripsChanged");
    } catch (error) {
      handleSyncError(error);
    }
  }

  /* ---------- sign-in flows ---------- */
  async function startGoogle() {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    writeJSON(PKCE_KEY, { verifier, at: Date.now() });
    const redirectTo = location.origin + location.pathname;
    location.assign(SUPABASE_URL + "/auth/v1/authorize?provider=google" +
      "&redirect_to=" + encodeURIComponent(redirectTo) +
      "&code_challenge=" + base64url(digest) + "&code_challenge_method=s256");
  }

  async function completeRedirect() {
    const params = new URLSearchParams(location.search);
    const code = params.get("code");
    const error = params.get("error_description") || params.get("error");
    if (!code && !error) return null;
    params.delete("code"); params.delete("error"); params.delete("error_description"); params.delete("error_code");
    const query = params.toString();
    history.replaceState(null, "", location.pathname + (query ? "?" + query : "") + location.hash);
    if (error) return { error: "Google sign-in didn't finish. " + error.replace(/\+/g, " ") };
    const pkce = readJSON(PKCE_KEY);
    localStorage.removeItem(PKCE_KEY);
    if (!pkce || !pkce.verifier) return { error: "Sign-in started in a different window. Try again here." };
    try {
      const data = await authFetch("token?grant_type=pkce", { auth_code: code, code_verifier: pkce.verifier });
      storeSession(data);
      const created = Date.parse(data && data.user && data.user.created_at);
      track(Number.isFinite(created) && Date.now() - created < 10 * 60000 ? "sign_up" : "login", { method: "Google" });
      return { ok: true };
    } catch (e) {
      return { error: "Couldn't finish signing in. Try again." };
    }
  }

  /* Email + password. New accounts confirm their address with a 6-digit code. */
  async function signUpWithPassword(email, password) {
    const data = await authFetch("signup", { email, password });
    // An already-registered address comes back as a user with no identities and no session.
    const user = data.user || data;
    if (user && Array.isArray(user.identities) && user.identities.length === 0) {
      const error = new Error("exists"); error.code = "user_already_exists"; throw error;
    }
    if (data.access_token) { storeSession(data); return { signedIn: true }; }
    return { signedIn: false };
  }
  async function signInWithPassword(email, password) {
    storeSession(await authFetch("token?grant_type=password", { email, password }));
  }
  async function verifySignupCode(email, token) {
    storeSession(await authFetch("verify", { type: "signup", email, token }));
  }
  async function resendSignupCode(email) {
    await authFetch("resend", { type: "signup", email });
  }
  async function sendResetCode(email) {
    await authFetch("recover", { email });
  }
  async function resetPassword(email, token, password) {
    const data = await authFetch("verify", { type: "recovery", email, token });
    await authFetch("user", { password }, { method: "PUT", token: data.access_token });
    storeSession(data);
  }

  async function afterSignIn() {
    emit();
    await pull();
    ui.refreshImportNotice();
    const pendingAction = readJSON(PENDING_ACTION_KEY);
    localStorage.removeItem(PENDING_ACTION_KEY);
    if (pendingAction && Date.now() - (pendingAction.at || 0) < 30 * 60 * 1000) {
      notifyApp("resume", pendingAction);
    }
  }

  /* ---------- sign out / delete ---------- */
  function clearLocalAccount(clearDraft) {
    if (session) {
      localStorage.removeItem(userTripsKey(session.user.id));
      localStorage.removeItem(syncMetaKey(session.user.id));
    }
    localStorage.removeItem(SESSION_KEY);
    if (clearDraft) DRAFT_KEYS.forEach(key => localStorage.removeItem(key));
    session = null;
  }

  async function signOut(force) {
    if (!force && pendingCount()) {
      try { await flush(); } catch (_) {}
      if (pendingCount()) return { unsynced: pendingCount() };
    }
    const token = session && !session.expired ? session.access_token : null;
    if (token) {
      fetch(SUPABASE_URL + "/auth/v1/logout", {
        method: "POST", headers: { apikey: SUPABASE_KEY, Authorization: "Bearer " + token }, keepalive: true
      }).catch(() => {});
    }
    clearLocalAccount(true);
    writeJSON(FLASH_KEY, { message: "Signed out. Your trips are safe in your account." });
    location.reload();
    return { ok: true };
  }

  async function deleteAccount() {
    await rest("POST", "rpc/delete_my_account", {});
    clearLocalAccount(true);
    writeJSON(FLASH_KEY, { message: "Your account and its trips were deleted." });
    location.reload();
  }

  /* ---------- device trips → account ---------- */
  function deviceTrips() { return readTrips(DEVICE_TRIPS_KEY); }

  function importDeviceTrips() {
    if (!session) return 0;
    const key = userTripsKey(session.user.id);
    const beforeRaw = localStorage.getItem(key) || "[]";
    const current = readTrips(key);
    const ids = new Set(current.map(t => t.id));
    const incoming = deviceTrips().filter(t => !ids.has(t.id));
    const next = current.concat(incoming);
    if (!writeJSON(key, next)) throw new Error("This device is out of storage space.");
    recordChange(beforeRaw, next);
    localStorage.removeItem(DEVICE_TRIPS_KEY);
    notifyApp("tripsChanged");
    return incoming.length;
  }

  /* ---------- app bridge ---------- */
  function notifyApp(type, detail) {
    const app = window.CampApp;
    if (!app) return;
    if (type === "tripsChanged" && typeof app.onTripsChanged === "function") app.onTripsChanged();
    if (type === "resume" && typeof app.resume === "function") app.resume(detail);
  }

  const api = {
    minPassword: MIN_PASSWORD,
    emailAccounts: EMAIL_ACCOUNTS,
    state() {
      return {
        signedIn: Boolean(session),
        expired: Boolean(session && session.expired),
        user: session ? session.user : null,
        sync: syncState,
        lastSyncedAt: lastSyncedAt || readSyncMeta().lastSyncedAt || 0,
        pending: session ? pendingCount() : 0
      };
    },
    isSignedIn() { return Boolean(session); },
    tripsKey() { return session ? userTripsKey(session.user.id) : DEVICE_TRIPS_KEY; },
    recordChange,
    subscribe(fn) { listeners.add(fn); fn(api.state()); return () => listeners.delete(fn); },
    // Ask for sign-in; `action` is resumed after sign-in, even across the Google redirect.
    requireSignIn(options) {
      if (session && !session.expired) return true;
      ui.openSignIn(options || {});
      return false;
    },
    deviceTripCount() { return deviceTrips().length; },
    importDeviceTrips,
    sync() { return pull(); },
    signOut,
    deleteAccount,
    _internal: { startGoogle, afterSignIn, PENDING_ACTION_KEY, IMPORT_DISMISSED_PREFIX, FLASH_KEY, writeJSON, readJSON }
  };
  window.CampAccount = api;

  /* ---------- UI ---------- */
  const ui = window.CampAccountUI = (function () {
    let signInDialog, accountDialog, confirmDialog, toastEl, signInOptions = {};
    const $ = (sel, root) => (root || document).querySelector(sel);

    function initials(user) {
      const source = (user.name || user.email || "?").trim();
      const parts = source.split(/[\s@._-]+/).filter(Boolean);
      return ((parts[0] || "?")[0] + (user.name && parts[1] ? parts[1][0] : "")).toUpperCase();
    }

    function relativeTime(ms) {
      if (!ms) return "";
      const s = Math.round((Date.now() - ms) / 1000);
      if (s < 45) return "just now";
      const m = Math.round(s / 60);
      if (m < 60) return m + " min ago";
      const h = Math.round(m / 60);
      if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
      return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }

    function statusText(state) {
      if (!state.signedIn) return "";
      if (state.expired) return "Sign in again to keep syncing";
      switch (state.sync) {
        case "syncing": return "Syncing…";
        case "offline": return state.pending ? "Offline. Changes will sync when you're back online" : "Offline. Trips are available on this device";
        case "error": return "Couldn't sync. We'll keep trying";
        case "synced": return "Synced " + relativeTime(state.lastSyncedAt);
        default: return state.lastSyncedAt ? "Synced " + relativeTime(state.lastSyncedAt) : "Trips sync to your account";
      }
    }

    function toast(message) {
      if (!toastEl) return;
      toastEl.textContent = message;
      toastEl.classList.remove("is-visible");
      void toastEl.offsetWidth;
      toastEl.classList.add("is-visible");
      clearTimeout(toastEl._t);
      toastEl._t = setTimeout(() => toastEl.classList.remove("is-visible"), 4200);
    }

    function openDialog(dialog) {
      if (!dialog || dialog.open) return;
      dialog.showModal();
      document.body.classList.add("account-dialog-open");
    }
    function closeDialog(dialog) {
      if (!dialog || !dialog.open) return;
      dialog.classList.add("is-closing");
      const done = () => { dialog.classList.remove("is-closing"); dialog.close(); };
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) done();
      else setTimeout(done, 180);
    }

    function wireDialog(dialog) {
      dialog.addEventListener("close", () => {
        if (!document.querySelector("dialog.account-dialog[open]")) document.body.classList.remove("account-dialog-open");
      });
      dialog.addEventListener("cancel", event => {
        event.preventDefault();
        if (dialog === accountDialog && !$("#accountMoreMenu").hidden) { setMoreMenu(false); $("#accountMore").focus(); return; }
        closeDialog(dialog);
      });
      dialog.addEventListener("click", event => { if (event.target === dialog) closeDialog(dialog); });
      dialog.querySelectorAll("[data-close]").forEach(btn => btn.addEventListener("click", () => closeDialog(dialog)));
    }

    /* Sign-in sheet */
    let pendingEmail = "";
    let baseCopy = { title: "", lede: "" };

    const STEP_COPY = {
      verify: () => ({ title: "Check your email",
        lede: "We sent a 6-digit code to " + pendingEmail + ". It can take a minute to arrive; check spam if you don't see it." }),
      forgot: () => ({ title: "Reset your password", lede: "Enter the email for your account and we'll send you a 6-digit code." }),
      reset: () => ({ title: "Choose a new password", lede: "Enter the code we sent to " + pendingEmail + " and a new password." })
    };

    /* "Open Gmail" (or Outlook, Yahoo...) next to the code, based on the email address */
    const MAIL_APPS = [
      { domains: ["gmail.com", "googlemail.com"], name: "Gmail",
        url: () => "https://mail.google.com/mail/u/0/#search/" + encodeURIComponent('"Camping Classics" code') },
      { domains: ["outlook.com", "hotmail.com", "live.com", "msn.com"], name: "Outlook", url: () => "https://outlook.live.com/mail/" },
      { domains: ["yahoo.com", "ymail.com", "rocketmail.com"], name: "Yahoo Mail", url: () => "https://mail.yahoo.com/" },
      { domains: ["icloud.com", "me.com", "mac.com"], name: "iCloud Mail", url: () => "https://www.icloud.com/mail/" },
      { domains: ["aol.com"], name: "AOL Mail", url: () => "https://mail.aol.com/" },
      { domains: ["proton.me", "protonmail.com", "pm.me"], name: "Proton Mail", url: () => "https://mail.proton.me/" }
    ];
    function renderOpenMail(linkId) {
      const link = document.getElementById(linkId);
      if (!link) return;
      const domain = (pendingEmail.split("@")[1] || "").toLowerCase();
      const app = MAIL_APPS.find(entry => entry.domains.includes(domain));
      link.hidden = !app;
      if (!app) return;
      link.href = app.url();
      link.querySelector("span").textContent = "Open " + app.name;
      link.setAttribute("aria-label", "Open " + app.name + " in a new tab to find your code");
    }

    function setStep(step) {
      signInDialog.dataset.step = step;
      if (step === "verify") renderOpenMail("accountOpenMail");
      if (step === "reset") renderOpenMail("accountOpenMailReset");
      const copy = step === "start" ? baseCopy : step === "email" ? emailCopy() : STEP_COPY[step]();
      $("#accountSignInTitle").textContent = copy.title;
      $("#accountSignInLede").textContent = copy.lede;
      const focusTarget = {
        start: "#accountGoogle", email: "#accountEmail",
        verify: "#accountCode", forgot: "#accountForgotEmail", reset: "#accountResetCode"
      }[step];
      setTimeout(() => { const el = $(focusTarget); if (el) el.focus(); }, 30);
    }

    function emailCopy() {
      if (signInDialog.dataset.mode === "signup") {
        const name = (signInOptions.tripName || "").trim();
        return {
          title: signInOptions.reason === "save" && name ? "Create an account to save " + name : "Create your Camping Classics account",
          lede: "New here? Set up an account to save trips and open them on any device."
        };
      }
      return { title: "Sign in with email", lede: "Welcome back. Enter the email and password for your account." };
    }

    function setMode(mode) {
      signInDialog.dataset.mode = mode;
      const signup = mode === "signup";
      $("#accountPassword").setAttribute("autocomplete", signup ? "new-password" : "current-password");
      $("#accountPassword").value = "";
      $("#accountPassword").type = "password";
      const reveal = signInDialog.querySelector("[data-reveal^='accountPassword']");
      if (reveal) { reveal.setAttribute("aria-pressed", "false"); reveal.setAttribute("aria-label", "Show password"); }
      $("#accountPasswordSubmit .btn-label").textContent = signup ? "Create account" : "Sign in";
      $("#accountTabSignin").setAttribute("aria-selected", String(!signup));
      $("#accountTabSignup").setAttribute("aria-selected", String(signup));
      setError(""); setNotice("");
      confirmPairs[0].reset();
      setStep("email");
    }

    function setError(message, action) {
      const el = $("#accountSignInError");
      el.textContent = message || "";
      if (message && action) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "account-error-action";
        button.textContent = action.label;
        button.addEventListener("click", action.run);
        el.append(" ", button);
      }
      el.hidden = !message;
      if (message) setNotice("");
    }
    function setNotice(message) {
      const el = $("#accountSignInNotice");
      el.textContent = message || "";
      el.hidden = !message;
    }
    function setBusy(button, busy, label) {
      button.disabled = busy;
      button.classList.toggle("is-busy", busy);
      const labelEl = button.querySelector(".btn-label");
      if (label && labelEl) labelEl.textContent = label;
    }
    async function withBusy(button, busyLabel, task) {
      const labelEl = button.querySelector(".btn-label");
      const label = labelEl ? labelEl.textContent : null;
      setBusy(button, true, busyLabel);
      try { return await task(); }
      finally { setBusy(button, false, label); }
    }

    /* Six-box code entry. One real input sits over the boxes so paste and
       iPhone "From Mail" code autofill keep working. */
    const wait = ms => new Promise(resolve => setTimeout(resolve, matchMedia("(prefers-reduced-motion: reduce)").matches ? Math.min(ms, 120) : ms));
    function makeOtp(inputId) {
      const input = document.getElementById(inputId);
      const root = input.closest(".otp");
      const boxes = [...root.querySelectorAll(".otp-box")];
      const auto = root.dataset.auto === "1";
      let onComplete = null;
      function render() {
        const digits = input.value.replace(/\D/g, "").slice(0, 6);
        if (input.value !== digits) input.value = digits;
        boxes.forEach((box, i) => {
          const had = box.textContent;
          box.textContent = digits[i] || "";
          box.classList.toggle("is-filled", Boolean(digits[i]));
          if (!had && digits[i]) { box.classList.remove("is-filled"); void box.offsetWidth; box.classList.add("is-filled"); }
          box.classList.toggle("is-active", i === Math.min(digits.length, 5));
        });
        try { input.setSelectionRange(digits.length, digits.length); } catch (_) {}
        if (digits.length === 6 && auto && onComplete && !root.dataset.state) onComplete();
      }
      input.addEventListener("input", () => { if (root.dataset.state === "error") root.dataset.state = ""; render(); });
      input.addEventListener("focus", () => { root.classList.add("is-focused"); render(); });
      input.addEventListener("blur", () => root.classList.remove("is-focused"));
      ["click", "keyup"].forEach(type => input.addEventListener(type, () => {
        try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {}
      }));
      return {
        value: () => input.value,
        onComplete(fn) { onComplete = fn; },
        clear() { input.value = ""; root.dataset.state = ""; render(); },
        focus() { input.focus(); },
        // Runs the lap animation while `task` is pending, then merges into the seal on success.
        async run(task) {
          root.dataset.state = "checking";
          input.blur();
          const started = Date.now();
          try {
            const result = await task();
            await wait(Math.max(0, 850 - (Date.now() - started))); // let each box finish its lap
            root.dataset.state = "merging";
            await wait(430);
            root.dataset.state = "sealed";
            await wait(1050);
            return result;
          } catch (error) {
            root.dataset.state = "error";
            await wait(450);
            input.value = "";
            render();
            input.focus();
            throw error;
          }
        }
      };
    }
    let otpVerify = null, otpReset = null;

    /* "Confirm password" slides in once the first password is long enough. */
    function makeConfirmPair(pwId, confirmId, wrapId, matchId) {
      const pw = () => document.getElementById(pwId);
      const confirm = () => document.getElementById(confirmId);
      const wrap = () => document.getElementById(wrapId);
      const match = () => document.getElementById(matchId);
      let shown = false, touched = false;
      function show(on) {
        shown = on;
        wrap().classList.toggle("is-shown", on);
        if (on) wrap().removeAttribute("inert"); else wrap().setAttribute("inert", "");
      }
      function update() {
        const a = pw().value, b = confirm().value;
        if (!shown && a.length >= MIN_PASSWORD) show(true);
        if (shown && !a) { show(false); confirm().value = ""; touched = false; }
        const el = match();
        if (!b) { el.textContent = ""; el.dataset.state = ""; return; }
        if (a === b) {
          el.textContent = "Passwords match"; el.dataset.state = "ok";
          if (/match|Re-enter/.test($("#accountSignInError").textContent)) setError("");
          return;
        }
        if (touched || b.length >= a.length) { el.textContent = "Passwords don't match"; el.dataset.state = "bad"; }
        else { el.textContent = ""; el.dataset.state = ""; }
      }
      return {
        bind() {
          pw().addEventListener("input", update);
          confirm().addEventListener("input", update);
          confirm().addEventListener("blur", () => { touched = true; update(); });
        },
        reset() { confirm().value = ""; touched = false; show(false); update(); },
        // Returns an error message, or "" when the pair is good to submit.
        check() {
          if (!shown || !confirm().value) { show(true); setTimeout(() => confirm().focus(), 30); return "Re-enter your password to confirm it."; }
          if (confirm().value !== pw().value) { touched = true; update(); confirm().focus(); return "Passwords don't match. Re-enter them."; }
          return "";
        }
      };
    }
    const confirmPairs = [
      makeConfirmPair("accountPassword", "accountPasswordConfirm", "accountConfirmWrap", "accountConfirmMatch"),
      makeConfirmPair("accountNewPassword", "accountNewPasswordConfirm", "accountResetConfirmWrap", "accountResetConfirmMatch")
    ];

    function openSignIn(options) {
      signInOptions = options || {};
      const name = (signInOptions.tripName || "").trim();
      if (signInOptions.reason === "save") {
        baseCopy = { title: name ? "Sign in to save " + name : "Sign in to save this trip",
          lede: "Your trip stays in your account, so it's on every device you sign in to." };
      } else if (signInOptions.reason === "import") {
        baseCopy = { title: "Sign in to save this shared trip", lede: "We'll add it to your trips as soon as you're signed in." };
      } else if (signInOptions.reason === "restore") {
        baseCopy = { title: "Sign in to restore trips", lede: "Restored trips go into your account so they sync across devices." };
      } else if (signInOptions.reason === "expired") {
        baseCopy = { title: "Sign in again", lede: "Your session ended. Trips on this device are safe and sync once you're back in." };
      } else {
        baseCopy = { title: "Sign in to Camping Classics", lede: "Save trips to your account and open them on any device." };
      }
      $("#accountPassword").value = "";
      $("#accountAgree").checked = false;
      setError(""); setNotice("");
      if (signInOptions.mode === "signup") setMode("signup");
      else { signInDialog.dataset.mode = "signin"; setStep("start"); }
      openDialog(signInDialog);
    }

    function rememberAction() {
      if (signInOptions.action) {
        writeJSON(PENDING_ACTION_KEY, Object.assign({ at: Date.now() }, signInOptions.action));
      } else {
        localStorage.removeItem(PENDING_ACTION_KEY);
      }
    }

    async function finishSignIn(message) {
      closeDialog(signInDialog);
      const pendingAction = signInOptions.action;
      rememberAction();
      signInOptions = {};
      if (!pendingAction) toast(message || "Signed in as " + (session.user.email || "your account") + ".");
      await afterSignIn();
    }

    function validEmail(value) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value); }

    /* Account panel */
    function openAccount() {
      const state = api.state();
      if (!state.signedIn) { openSignIn({}); return; }
      $("#accountPanelAvatar").textContent = initials(state.user);
      $("#accountPanelName").textContent = state.user.name || state.user.email;
      $("#accountPanelEmail").textContent = state.user.name ? state.user.email : "";
      $("#accountPanelEmail").hidden = !state.user.name;
      setMoreMenu(false);
      renderPanelStatus(state);
      openDialog(accountDialog);
      if (!state.expired && Date.now() - lastPullAt > 15000) pull();
    }
    function renderPanelStatus(state) {
      const el = $("#accountPanelStatus");
      if (!el) return;
      el.textContent = statusText(state);
      el.dataset.sync = state.expired ? "expired" : state.sync;
      $("#accountReauth").hidden = !state.expired;
      renderStats(state);
      $("#accountViewTrips").hidden = state.expired;
    }

    /* Little camping stats, worked out from the trips in the account */
    function renderStats(state) {
      const trips = readTrips(api.tripsKey());
      let packed = 0, days = 0;
      trips.forEach(trip => {
        Object.values(trip.checklist || {}).forEach(items => {
          if (Array.isArray(items)) items.forEach(item => { if (item && item.checked) packed += 1; });
        });
        days += Math.max(0, Number(trip.planner && trip.planner.days) || 0);
      });
      const fmt = n => n.toLocaleString();
      const empty = trips.length === 0;
      $("#accountBodyTrips").hidden = empty;
      $("#accountBodyEmpty").hidden = !empty;
      $("#accountViewTrips").textContent = empty ? "Plan a trip" : "View my trips";
      $("#accountViewTrips").dataset.target = empty ? "planner" : "saved-trips";
      $("#accountStatSaved").textContent = fmt(trips.length);
      $("#accountStatDone").textContent = fmt(trips.filter(t => t.archived).length);
      $("#accountStatPacked").textContent = fmt(packed);
      $("#accountStatDays").textContent = fmt(days);

      // Next dated trip that hasn't happened yet
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const upcoming = trips
        .filter(t => !t.archived && t.planner && /^\d{4}-\d{2}-\d{2}$/.test(t.planner.startDate || ""))
        .map(t => { const [y, m, d] = t.planner.startDate.split("-").map(Number); return { trip: t, date: new Date(y, m - 1, d) }; })
        .filter(x => x.date >= today)
        .sort((a, b) => a.date - b.date)[0];
      const box = $("#accountNext");
      if (upcoming) {
        const daysAway = Math.round((upcoming.date - today) / 86400000);
        box.dataset.state = "trip";
        $("#accountNextMonth").textContent = upcoming.date.toLocaleDateString(undefined, { month: "short" });
        $("#accountNextDay").textContent = String(upcoming.date.getDate());
        $("#accountNextTrip").textContent = upcoming.trip.name || "Your next trip";
        $("#accountNextWhen").textContent = daysAway === 0 ? "Today. Have a great trip" : daysAway === 1 ? "Tomorrow" :
          "In " + daysAway + " days, " + upcoming.date.toLocaleDateString(undefined, { weekday: "long" });
      } else {
        box.dataset.state = "nodate";
        $("#accountNextMonth").textContent = "";
        $("#accountNextDay").textContent = "?";
        $("#accountNextTrip").textContent = "No dates set";
        $("#accountNextWhen").textContent = "Add dates to a trip to start a countdown.";
      }

      const since = $("#accountSince");
      const created = state.user && state.user.createdAt ? new Date(state.user.createdAt) : null;
      since.hidden = !created || isNaN(created);
      if (!since.hidden) since.textContent = "Camper since " + created.toLocaleDateString(undefined, { month: "short", year: "numeric" });
    }

    function setMoreMenu(open) {
      const menu = $("#accountMoreMenu");
      if (!menu) return;
      menu.hidden = !open;
      $("#accountMore").setAttribute("aria-expanded", String(open));
      if (open) setTimeout(() => { const first = menu.querySelector("[role=menuitem]"); if (first) first.focus(); }, 20);
    }

    function confirmAction({ title, body, confirmLabel, cancelLabel, danger }) {
      return new Promise(resolve => {
        $("#accountConfirmTitle").textContent = title;
        $("#accountConfirmBody").textContent = body;
        const ok = $("#accountConfirmOk");
        ok.querySelector(".btn-label").textContent = confirmLabel;
        ok.classList.toggle("is-danger", Boolean(danger));
        $("#accountConfirmCancel").textContent = cancelLabel || "Cancel";
        const finish = value => {
          ok.removeEventListener("click", onOk);
          confirmDialog.removeEventListener("close", onClose);
          resolve(value);
        };
        const onOk = () => finish(true);
        const onClose = () => finish(false);
        ok.addEventListener("click", onOk);
        confirmDialog.addEventListener("close", onClose);
        openDialog(confirmDialog);
      });
    }

    /* Header button + saved-trips notices */
    function renderButton(state) {
      const btn = $("#accountButton");
      if (!btn) return;
      const avatar = $("#accountAvatar");
      btn.classList.toggle("is-signed-in", state.signedIn);
      btn.dataset.sync = !state.signedIn ? "" : state.expired ? "expired" : state.sync;
      if (state.signedIn) {
        avatar.textContent = initials(state.user);
        btn.setAttribute("aria-label", "Account: " + (state.user.email || state.user.name) + ". " + statusText(state));
        $("#accountButtonLabel").textContent = state.user.name ? state.user.name.split(" ")[0] : "Account";
      } else {
        avatar.textContent = "";
        btn.setAttribute("aria-label", "Sign in");
        $("#accountButtonLabel").textContent = "Sign in";
      }
      btn.title = state.signedIn ? statusText(state) : "Sign in to save trips";
    }

    function renderTripsNote(state) {
      const note = $("#accountTripsNote");
      if (!note) return;
      const text = $("#accountTripsNoteText");
      const action = $("#accountTripsNoteAction");
      if (!state.signedIn) {
        text.textContent = "Sign in to save trips and open them on any device.";
        action.textContent = "Sign in";
        action.hidden = false;
        note.dataset.kind = "signed-out";
      } else if (state.expired) {
        text.textContent = "You're signed out on this device. Sign in again to keep your trips syncing.";
        action.textContent = "Sign in again";
        action.hidden = false;
        note.dataset.kind = "expired";
      } else {
        const status = statusText(state);
        text.textContent = "Trips are saved to your account and sync across your devices. " +
          status + (/[.…]$/.test(status) ? "" : ".");
        action.hidden = true;
        note.dataset.kind = "signed-in";
      }
    }

    function refreshImportNotice() {
      const box = $("#accountImportNotice");
      if (!box) return;
      const state = api.state();
      const count = api.deviceTripCount();
      const dismissed = state.signedIn && localStorage.getItem(IMPORT_DISMISSED_PREFIX + state.user.id) === String(count);
      const show = state.signedIn && !state.expired && count > 0 && !dismissed;
      box.hidden = !show;
      if (!show) return;
      $("#accountImportText").textContent = count === 1
        ? "One trip is saved only on this device. Add it to your account so it syncs."
        : count + " trips are saved only on this device. Add them to your account so they sync.";
      $("#accountImportAdd").querySelector(".btn-label").textContent = count === 1 ? "Add trip" : "Add " + count + " trips";
    }

    function render(state) {
      renderButton(state);
      renderTripsNote(state);
      if (accountDialog && accountDialog.open) renderPanelStatus(state);
    }

    function friendlyAuthError(error) {
      const code = (error && error.code) || "";
      const msg = ((error && error.message) || "").toLowerCase();
      if (error instanceof TypeError) return "You're offline. Connect to the internet and try again.";
      if (error && error.status === 429 || code === "over_email_send_rate_limit" || code === "over_request_rate_limit")
        return "Too many tries. Wait a minute, then try again.";
      if (code === "invalid_credentials" || msg.includes("invalid login credentials")) return "No account matches that email and password.";
      if (code === "user_already_exists" || msg.includes("already registered")) return "An account with this email already exists. Sign in instead.";
      if (code === "weak_password" || msg.includes("password should")) return "Choose a stronger password with at least " + MIN_PASSWORD + " characters.";
      if (code === "otp_expired" || msg.includes("expired") || msg.includes("invalid")) return "That code didn't work or has expired. Check it, or send a new one.";
      if (code === "email_address_invalid" || msg.includes("email address")) return "Enter a valid email address.";
      if (code === "signup_disabled") return "New sign-ups are paused right now. Try again later.";
      if (error && error.status >= 500) return "We couldn't send your code just now. Try again in a few minutes, or continue with Google.";
      return "Something went wrong. Try again in a moment.";
    }

    function init() {
      signInDialog = $("#accountSignIn");
      accountDialog = $("#accountPanel");
      confirmDialog = $("#accountConfirm");
      toastEl = $("#accountToast");
      if (!signInDialog) return;
      [signInDialog, accountDialog, confirmDialog].forEach(wireDialog);

      $("#accountButton").addEventListener("click", openAccount);
      $("#accountTripsNoteAction").addEventListener("click", () => openSignIn({ reason: api.state().expired ? "expired" : "" }));

      $("#accountGoogle").addEventListener("click", async () => {
        if (navigator.onLine === false) { setError("You're offline. Connect to the internet to sign in."); return; }
        setBusy($("#accountGoogle"), true, "Opening Google…");
        rememberAction();
        try { await startGoogle(); }
        catch (e) { setBusy($("#accountGoogle"), false, "Continue with Google"); setError("Couldn't open Google sign-in. Try again."); }
      });

      $("#accountUseEmail").hidden = !EMAIL_ACCOUNTS;
      $("#accountAgree").addEventListener("change", () => {
        if ($("#accountAgree").checked && /Terms of Use/.test($("#accountSignInError").textContent)) setError("");
      });
      $("#accountUseEmail").addEventListener("click", () => setMode(signInDialog.dataset.mode || "signin"));
      [$("#accountTabSignin"), $("#accountTabSignup")].forEach(tab => {
        tab.addEventListener("click", () => { if (signInDialog.dataset.mode !== tab.dataset.mode) setMode(tab.dataset.mode); });
        tab.addEventListener("keydown", event => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const next = tab.dataset.mode === "signin" ? "signup" : "signin";
          setMode(next);
          (next === "signup" ? $("#accountTabSignup") : $("#accountTabSignin")).focus();
        });
      });
      signInDialog.querySelectorAll("[data-step-to]").forEach(btn => btn.addEventListener("click", () => {
        setError(""); setNotice(""); setStep(btn.dataset.stepTo);
      }));
      signInDialog.querySelectorAll("[data-step-back]").forEach(btn => btn.addEventListener("click", () => {
        setError(""); setNotice(""); setStep("email");
      }));
      signInDialog.querySelectorAll("[data-reveal]").forEach(btn => btn.addEventListener("click", () => {
        const inputs = btn.dataset.reveal.split(" ").map(id => document.getElementById(id)).filter(Boolean);
        const show = inputs[0].type === "password";
        inputs.forEach(input => { input.type = show ? "text" : "password"; });
        btn.setAttribute("aria-pressed", String(show));
        btn.setAttribute("aria-label", show ? "Hide passwords" : "Show password");
        inputs[0].focus();
      }));
      confirmPairs.forEach(pair => pair.bind());
      otpVerify = makeOtp("accountCode");
      otpReset = makeOtp("accountResetCode");
      otpVerify.onComplete(() => $("#accountVerifyForm").requestSubmit());

      $("#accountPasswordForm").addEventListener("submit", async event => {
        event.preventDefault();
        const email = $("#accountEmail").value.trim().toLowerCase();
        const password = $("#accountPassword").value;
        const signup = signInDialog.dataset.mode === "signup";
        if (!validEmail(email)) { setError("Enter a valid email address."); $("#accountEmail").focus(); return; }
        if (!password) { setError("Enter your password."); $("#accountPassword").focus(); return; }
        if (signup && password.length < MIN_PASSWORD) { setError("Use at least " + MIN_PASSWORD + " characters for your password."); $("#accountPassword").focus(); return; }
        if (signup) { const problem = confirmPairs[0].check(); if (problem) { setError(problem); return; } }
        if (signup && !$("#accountAgree").checked) {
          setError("Tick the box to agree to the Terms of Use and Privacy Policy.");
          $("#accountAgree").focus();
          return;
        }
        setError("");
        const button = $("#accountPasswordSubmit");
        try {
          await withBusy(button, signup ? "Creating account…" : "Signing in…", async () => {
            if (signup) {
              const result = await signUpWithPassword(email, password);
              if (result.signedIn) { track("sign_up", { method: "Email" }); await finishSignIn("Account created. Welcome to Camping Classics."); return; }
              pendingEmail = email;
              otpVerify.clear();
              setStep("verify");
            } else {
              await signInWithPassword(email, password);
              track("login", { method: "Email" });
              await finishSignIn();
            }
          });
        } catch (error) {
          if (!signup && (error.code === "email_not_confirmed" || /not confirmed/i.test(error.message))) {
            pendingEmail = email;
            try { await resendSignupCode(email); } catch (_) {}
            otpVerify.clear();
            setStep("verify");
            setNotice("Confirm your email first. We sent a new code.");
            return;
          }
          if (signup && error.code === "user_already_exists") {
            setMode("signin");
            $("#accountEmail").value = email;
            setError(friendlyAuthError(error));
            return;
          }
          if (!signup && (error.code === "invalid_credentials" || /invalid login credentials/i.test(error.message))) {
            setError(friendlyAuthError(error) + " New here?", {
              label: "Create an account",
              run: () => { setMode("signup"); $("#accountEmail").value = email; setTimeout(() => $("#accountPassword").focus(), 40); }
            });
            return;
          }
          setError(friendlyAuthError(error));
        }
      });

      $("#accountVerifyForm").addEventListener("submit", async event => {
        event.preventDefault();
        const code = otpVerify.value();
        if (code.length !== 6) { setError("Enter the 6-digit code from your email."); otpVerify.focus(); return; }
        if ($("#accountCode").closest(".otp").dataset.state) return;
        setError(""); setNotice("");
        try {
          await withBusy($("#accountVerify"), "Checking…", () => otpVerify.run(() => verifySignupCode(pendingEmail, code)));
        } catch (error) { setError(friendlyAuthError(error)); return; }
        track("sign_up", { method: "Email" });
        await finishSignIn("Email confirmed. Welcome to Camping Classics.");
      });

      $("#accountResend").addEventListener("click", async () => {
        try {
          await withBusy($("#accountResend"), null, () => resendSignupCode(pendingEmail));
          setError(""); setNotice("New code sent to " + pendingEmail + ".");
        } catch (error) { setError(friendlyAuthError(error)); }
      });

      $("#accountForgot").addEventListener("click", () => {
        $("#accountForgotEmail").value = $("#accountEmail").value.trim();
        setError(""); setNotice("");
        setStep("forgot");
      });

      $("#accountForgotForm").addEventListener("submit", async event => {
        event.preventDefault();
        const email = $("#accountForgotEmail").value.trim().toLowerCase();
        if (!validEmail(email)) { setError("Enter a valid email address."); return; }
        setError("");
        try {
          await withBusy($("#accountForgotSubmit"), "Sending…", () => sendResetCode(email));
          pendingEmail = email;
          otpReset.clear(); $("#accountNewPassword").value = ""; confirmPairs[1].reset();
          setStep("reset");
          setNotice("If there's an account for " + email + ", a code is on its way.");
        } catch (error) { setError(friendlyAuthError(error)); }
      });

      $("#accountResetForm").addEventListener("submit", async event => {
        event.preventDefault();
        const code = otpReset.value();
        const password = $("#accountNewPassword").value;
        if (code.length !== 6) { setError("Enter the 6-digit code from your email."); return; }
        if (password.length < MIN_PASSWORD) { setError("Use at least " + MIN_PASSWORD + " characters for your new password."); return; }
        const problem = confirmPairs[1].check(); if (problem) { setError(problem); return; }
        setError("");
        try {
          await withBusy($("#accountResetSubmit"), "Saving…", () => otpReset.run(() => resetPassword(pendingEmail, code, password)));
        } catch (error) { setError(friendlyAuthError(error)); return; }
        await finishSignIn("Password updated. You're signed in.");
      });

      $("#accountReauth").addEventListener("click", () => { closeDialog(accountDialog); openSignIn({ reason: "expired" }); });

      $("#accountMore").addEventListener("click", event => {
        event.stopPropagation();
        setMoreMenu($("#accountMoreMenu").hidden);
      });
      $("#accountMoreMenu").addEventListener("keydown", event => {
        const items = [...$("#accountMoreMenu").querySelectorAll("[role=menuitem]")];
        const i = items.indexOf(document.activeElement);
        if (event.key === "ArrowDown") { event.preventDefault(); items[(i + 1) % items.length].focus(); }
        if (event.key === "ArrowUp") { event.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
        if (event.key === "Tab") setMoreMenu(false);
      });
      accountDialog.addEventListener("click", event => {
        if (!$("#accountMoreMenu").hidden && !event.target.closest(".account-more")) setMoreMenu(false);
      });
      $("#accountBackup").addEventListener("click", () => {
        setMoreMenu(false);
        const exportButton = document.getElementById("exportTripBackup");
        if (exportButton) exportButton.click();
        toast("Trip backup downloaded.");
      });
      $("#accountViewTrips").addEventListener("click", () => {
        closeDialog(accountDialog);
        const target = $("#accountViewTrips").dataset.target || "saved-trips";
        if (window.AppShell && window.AppShell.isPhone()) { setTimeout(() => window.AppShell.go(target), 180); return; }
        const section = document.getElementById(target);
        if (section) setTimeout(() => section.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }), 200);
      });

      $("#accountSignOut").addEventListener("click", async () => {
        const button = $("#accountSignOut");
        setBusy(button, true, "Signing out…");
        const result = await signOut(false);
        if (result && result.unsynced) {
          setBusy(button, false, "Sign out");
          const go = await confirmAction({
            title: "Sign out with unsynced changes?",
            body: (result.unsynced === 1 ? "1 change hasn't" : result.unsynced + " changes haven't") +
              " reached your account yet. Signing out now removes them from this device.",
            confirmLabel: "Sign out anyway", cancelLabel: "Stay signed in", danger: true
          });
          if (go) signOut(true);
        }
      });

      $("#accountDelete").addEventListener("click", async () => {
        setMoreMenu(false);
        const go = await confirmAction({
          title: "Delete your account?",
          body: "This permanently deletes your account and every trip saved to it. Download a trip backup first if you want a copy. This can't be undone.",
          confirmLabel: "Delete account and trips", danger: true
        });
        if (!go) return;
        const button = $("#accountDelete");
        setBusy(button, true, "Deleting…");
        try { await deleteAccount(); }
        catch (error) { setBusy(button, false, "Delete account"); toast("Couldn't delete your account. Check your connection and try again."); }
      });

      $("#accountImportAdd").addEventListener("click", () => {
        try {
          const added = importDeviceTrips();
          refreshImportNotice();
          toast(added === 1 ? "Added 1 trip to your account." : "Added " + added + " trips to your account.");
        } catch (error) { toast(error.message); }
      });
      $("#accountImportLater").addEventListener("click", () => {
        const state = api.state();
        if (state.signedIn) localStorage.setItem(IMPORT_DISMISSED_PREFIX + state.user.id, String(api.deviceTripCount()));
        refreshImportNotice();
      });

      api.subscribe(render);
      setInterval(() => render(api.state()), 60000);
    }

    return { init, openSignIn, toast, refreshImportNotice, finishSignIn };
  })();

  /* ---------- boot ---------- */
  async function boot() {
    ui.init();
    const flash = readJSON(FLASH_KEY);
    if (flash) { localStorage.removeItem(FLASH_KEY); setTimeout(() => ui.toast(flash.message), 400); }

    const redirect = await completeRedirect();
    if (redirect && redirect.ok) {
      ui.toast("Signed in as " + (session.user.email || "your account") + ".");
      await afterSignIn();
    } else {
      if (redirect && redirect.error) {
        const action = readJSON(PENDING_ACTION_KEY);
        localStorage.removeItem(PENDING_ACTION_KEY);
        ui.openSignIn(action ? { reason: action.reason, tripName: action.tripName, action } : {});
        const el = document.getElementById("accountSignInError");
        if (el) { el.textContent = redirect.error; el.hidden = false; }
      }
      if (session) {
        if (session.expired) setSyncState("expired");
        else { notifyApp("tripsChanged"); pull(); }
      }
      ui.refreshImportNotice();
    }

    window.addEventListener("online", () => { if (session && !session.expired) { if (pendingCount()) scheduleFlush(300); else pull(); } });
    window.addEventListener("offline", () => { if (session) setSyncState("offline"); });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && session && !session.expired && Date.now() - lastPullAt > 30000) pull();
      if (document.visibilityState === "hidden" && session && pendingCount()) flush().catch(() => {});
    });
    window.addEventListener("storage", event => {
      if (event.key === SESSION_KEY) location.reload();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else setTimeout(boot, 0);
})();
