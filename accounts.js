/* Camping Classics accounts: optional sign-in that syncs saved trips with Supabase.
   Planning works without an account; saving trips requires one. */
(function () {
  "use strict";

  const SUPABASE_URL = "https://rrxbohzpnersqjuvyqfr.supabase.co";
  const SUPABASE_KEY = "sb_publishable_gVhAuxwlgveqY1KomyWJ2g_XFpvnggs";
  // Turn on once custom SMTP is configured in Supabase (Authentication > Emails > SMTP settings).
  const EMAIL_SIGN_IN = false;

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

  async function authFetch(path, body) {
    const response = await fetch(SUPABASE_URL + "/auth/v1/" + path, {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.msg || data.error_description || data.message || "Request failed");
      error.status = response.status;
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
        name: (data.user.user_metadata && (data.user.user_metadata.full_name || data.user.user_metadata.name)) || ""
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
      storeSession(await authFetch("token?grant_type=pkce", { auth_code: code, code_verifier: pkce.verifier }));
      return { ok: true };
    } catch (e) {
      return { error: "Couldn't finish signing in. Try again." };
    }
  }

  async function sendEmailCode(email) {
    await authFetch("otp", { email, create_user: true });
  }
  async function verifyEmailCode(email, token) {
    storeSession(await authFetch("verify", { type: "email", email, token }));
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
    emailEnabled: EMAIL_SIGN_IN,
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
    _internal: { startGoogle, sendEmailCode, verifyEmailCode, afterSignIn, PENDING_ACTION_KEY, IMPORT_DISMISSED_PREFIX, FLASH_KEY, writeJSON, readJSON }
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
      dialog.addEventListener("cancel", event => { event.preventDefault(); closeDialog(dialog); });
      dialog.addEventListener("click", event => { if (event.target === dialog) closeDialog(dialog); });
      dialog.querySelectorAll("[data-close]").forEach(btn => btn.addEventListener("click", () => closeDialog(dialog)));
    }

    /* Sign-in sheet */
    function setStep(step) {
      signInDialog.dataset.step = step;
      const focusTarget = step === "code" ? $("#accountCode") : step === "email" ? $("#accountEmail") : $("#accountGoogle");
      if (focusTarget) setTimeout(() => focusTarget.focus(), 30);
    }
    function setError(message) {
      const el = $("#accountSignInError");
      el.textContent = message || "";
      el.hidden = !message;
    }
    function setBusy(button, busy, label) {
      button.disabled = busy;
      button.classList.toggle("is-busy", busy);
      if (label) button.querySelector(".btn-label").textContent = label;
    }

    function openSignIn(options) {
      signInOptions = options || {};
      const name = (signInOptions.tripName || "").trim();
      const title = $("#accountSignInTitle");
      const lede = $("#accountSignInLede");
      if (signInOptions.reason === "save" && name) {
        title.textContent = "Sign in to save " + name;
        lede.textContent = "Your trip stays in your account, so it's on every device you sign in to.";
      } else if (signInOptions.reason === "save") {
        title.textContent = "Sign in to save this trip";
        lede.textContent = "Your trip stays in your account, so it's on every device you sign in to.";
      } else if (signInOptions.reason === "import") {
        title.textContent = "Sign in to save this shared trip";
        lede.textContent = "We'll add it to your trips as soon as you're signed in.";
      } else if (signInOptions.reason === "restore") {
        title.textContent = "Sign in to restore trips";
        lede.textContent = "Restored trips go into your account so they sync across devices.";
      } else if (signInOptions.reason === "expired") {
        title.textContent = "Sign in again";
        lede.textContent = "Your session ended. Trips on this device are safe and sync once you're back in.";
      } else {
        title.textContent = "Sign in to Camping Classics";
        lede.textContent = "Save trips to your account and open them on any device.";
      }
      setError("");
      setStep("start");
      openDialog(signInDialog);
    }

    function rememberAction() {
      if (signInOptions.action) {
        writeJSON(PENDING_ACTION_KEY, Object.assign({ at: Date.now() }, signInOptions.action));
      } else {
        localStorage.removeItem(PENDING_ACTION_KEY);
      }
    }

    async function finishSignIn() {
      closeDialog(signInDialog);
      const pendingAction = signInOptions.action;
      rememberAction();
      signInOptions = {};
      if (!pendingAction) toast("Signed in as " + (session.user.email || "your account") + ".");
      await afterSignIn();
    }

    /* Account panel */
    function openAccount() {
      const state = api.state();
      if (!state.signedIn) { openSignIn({}); return; }
      $("#accountPanelAvatar").textContent = initials(state.user);
      $("#accountPanelName").textContent = state.user.name || state.user.email;
      $("#accountPanelEmail").textContent = state.user.name ? state.user.email : "";
      $("#accountPanelEmail").hidden = !state.user.name;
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
      const count = readTrips(api.tripsKey()).length;
      $("#accountPanelTrips").textContent = count === 1 ? "1 trip in your account" : count + " trips in your account";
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
      if (error && error.status === 429) return "Too many tries. Wait a minute, then try again.";
      if (error instanceof TypeError) return "You're offline. Connect to the internet to sign in.";
      return (error && error.message) || "Something went wrong. Try again.";
    }

    function init() {
      signInDialog = $("#accountSignIn");
      accountDialog = $("#accountPanel");
      confirmDialog = $("#accountConfirm");
      toastEl = $("#accountToast");
      if (!signInDialog) return;
      [signInDialog, accountDialog, confirmDialog].forEach(wireDialog);
      signInDialog.classList.toggle("has-email", EMAIL_SIGN_IN);

      $("#accountButton").addEventListener("click", openAccount);
      $("#accountTripsNoteAction").addEventListener("click", () => openSignIn({ reason: api.state().expired ? "expired" : "" }));

      $("#accountGoogle").addEventListener("click", async () => {
        if (navigator.onLine === false) { setError("You're offline. Connect to the internet to sign in."); return; }
        setBusy($("#accountGoogle"), true, "Opening Google…");
        rememberAction();
        try { await startGoogle(); }
        catch (e) { setBusy($("#accountGoogle"), false, "Continue with Google"); setError("Couldn't open Google sign-in. Try again."); }
      });

      if (EMAIL_SIGN_IN) {
        $("#accountUseEmail").addEventListener("click", () => { setError(""); setStep("email"); });
        $("#accountBack").addEventListener("click", () => { setError(""); setStep("start"); });
        $("#accountEmailForm").addEventListener("submit", async event => {
          event.preventDefault();
          const email = $("#accountEmail").value.trim();
          const button = $("#accountSendCode");
          setError("");
          setBusy(button, true, "Sending…");
          try {
            await sendEmailCode(email);
            $("#accountCodeEmail").textContent = email;
            $("#accountCode").value = "";
            setStep("code");
          } catch (error) { setError(friendlyAuthError(error)); }
          finally { setBusy(button, false, "Email me a code"); }
        });
        $("#accountCodeForm").addEventListener("submit", async event => {
          event.preventDefault();
          const code = $("#accountCode").value.replace(/\D/g, "");
          const button = $("#accountVerify");
          if (code.length !== 6) { setError("Enter the 6-digit code from your email."); return; }
          setError("");
          setBusy(button, true, "Checking…");
          try {
            await verifyEmailCode($("#accountEmail").value.trim(), code);
            await finishSignIn();
          } catch (error) {
            setError(error && (error.status === 403 || error.status === 400) ? "That code didn't work. Check it, or send a new one." : friendlyAuthError(error));
          } finally { setBusy(button, false, "Sign in"); }
        });
        $("#accountCode").addEventListener("input", event => {
          const digits = event.target.value.replace(/\D/g, "").slice(0, 6);
          event.target.value = digits;
          if (digits.length === 6) $("#accountCodeForm").requestSubmit();
        });
        $("#accountResend").addEventListener("click", async () => {
          try { await sendEmailCode($("#accountEmail").value.trim()); toast("New code sent."); }
          catch (error) { setError(friendlyAuthError(error)); }
        });
      }

      $("#accountReauth").addEventListener("click", () => { closeDialog(accountDialog); openSignIn({ reason: "expired" }); });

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
