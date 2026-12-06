/* ClipKaro — browser video studio.
   Video import, editing and export all run on the visitor's device.
   Only auth, access codes and plan data touch the network. */

const DAY = 24 * 60 * 60 * 1000;
const MIN_CLIP = 0.2;
const MAX_FILE = 600 * 1024 * 1024;
const DEFAULTS = {
  paywall: false,
  priceInr: 100,
  trialDays: 0,
  paymentUrl: "",
  supportEmail: "",
};

const state = {
  config: { ...DEFAULTS },
  user: null,
  authMode: "login",
  view: "editor",
  importMode: "link",
  import: {
    result: null,
    fetching: false,
    controller: null,
    failedUrl: "",
  },
  source: null,
  sourceToken: 0,
  clips: [],
  selectedClipId: null,
  aspect: "original",
  focus: { x: 0.5, y: 0.5 },
  quality: 1080,
  previewMuted: false,
  playing: false,
  exporting: false,
  exportPhase: "",
  exportPercent: 0,
  ffmpeg: null,
  ffmpegLoading: null,
  ffmpegInputName: null,
  ffmpegInputToken: null,
  ffmpegLogs: [],
  exportResultUrl: null,
  exportResultName: "",
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function uid() {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function fmtTime(seconds, tenths = true) {
  const total = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const d = Math.floor((total - Math.floor(total)) * 10);
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}${tenths ? `.${d}` : ""}`;
  return `${pad(m)}:${pad(s)}${tenths ? `.${d}` : ""}`;
}

function fmtShort(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function fmtDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${pad(m)}m`;
  return `${m}:${pad(s)}`;
}

function fmtBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function fmtDate(timestamp) {
  if (!timestamp) return "—";
  return new Date(timestamp).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function showToast(message, type = "ok") {
  const stack = $("#toastStack");
  if (!stack) return;
  const toast = el("div", `toast ${type === "error" ? "error" : ""}`);
  const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  icon.setAttribute("class", "icon");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", type === "error" ? "#i-x" : "#i-check");
  icon.append(use);
  const text = el("span", "", message);
  toast.append(icon, text);
  while (stack.children.length >= 3) stack.firstElementChild.remove();
  stack.append(toast);
  const remove = () => {
    if (!toast.isConnected) return;
    toast.classList.add("out");
    setTimeout(() => toast.remove(), 220);
  };
  toast.addEventListener("click", remove);
  setTimeout(remove, type === "error" ? 6500 : 3800);
}

async function api(path, { method = "GET", body } = {}) {
  const headers = {};
  let payload;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(`/api${path}`, {
    method,
    headers,
    body: payload,
    credentials: "same-origin",
  });
  const raw = await response.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { error: raw.slice(0, 180) || "Unexpected server response." };
  }
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function syncBodyScroll() {
  const open = $$("dialog").some((dialog) => dialog.open);
  document.body.classList.toggle("no-scroll", open);
}

function openDialog(dialog) {
  if (!dialog || dialog.open) return;
  dialog.showModal();
  syncBodyScroll();
}

function closeDialog(dialog) {
  if (dialog?.open) dialog.close();
  syncBodyScroll();
}

/* ---------------- Auth ---------------- */

function setAuthMode(mode) {
  state.authMode = mode === "signup" ? "signup" : "login";
  const isSignup = state.authMode === "signup";
  $$("[data-auth-tab]").forEach((button) => {
    const active = button.dataset.authTab === state.authMode;
    button.classList.toggle("active", active);
    if (button.getAttribute("role") === "tab") {
      button.setAttribute("aria-selected", active ? "true" : "false");
    }
  });
  $("#nameField").hidden = !isSignup;
  $("#authTitle").textContent = isSignup ? "Create your studio." : "Welcome back.";
  $("#authSubtitle").textContent = isSignup
    ? "One account, all your clips. Your video files never leave this device."
    : "Log in to open your studio. Your footage stays on this device.";
  $("#authSubmit span").textContent = isSignup ? "Create account" : "Log in";
  $("#authPassword").autocomplete = isSignup ? "new-password" : "current-password";
  $("#authSwitch").innerHTML = "";
  const prompt = document.createTextNode(
    isSignup ? "Already have an account? " : "New here? ",
  );
  const button = el(
    "button",
    "",
    isSignup ? "Log in instead" : "Create a free account",
  );
  button.type = "button";
  button.dataset.authTab = isSignup ? "login" : "signup";
  $("#authSwitch").append(prompt, button);
  $("#authError").hidden = true;
  const fine = $("#authFine");
  if (state.config.trialDays > 0) {
    fine.textContent = `${state.config.trialDays}-day free trial. No card required. Use only videos you have the right to edit.`;
  } else {
    fine.textContent =
      "Free during launch beta. By continuing, you agree to use only videos you have the right to edit.";
  }
}

function openAuth(mode = "login") {
  if (state.user) {
    openBilling();
    return;
  }
  setAuthMode(mode);
  $("#authPassword").value = "";
  $("#authError").hidden = true;
  openDialog($("#authDialog"));
  setTimeout(() => $("#authEmail").focus(), 80);
}

function setButtonBusy(button, busy, text) {
  if (!button) return;
  button.disabled = busy;
  button.classList.toggle("loading", busy);
  const span = button.querySelector("span");
  if (span) span.textContent = text;
  else if (!button.querySelector("svg")) button.textContent = text;
}

async function handleAuthSubmit(event) {
  event.preventDefault();
  const isSignup = state.authMode === "signup";
  const name = $("#authName").value.trim();
  const email = $("#authEmail").value.trim();
  const password = $("#authPassword").value;
  const errorBox = $("#authError");
  errorBox.hidden = true;

  if (!email || !password) {
    errorBox.textContent = "Enter your email and password.";
    errorBox.hidden = false;
    return;
  }
  if (isSignup && password.length < 8) {
    errorBox.textContent = "Password must be at least 8 characters.";
    errorBox.hidden = false;
    return;
  }

  const submit = $("#authSubmit");
  const original = isSignup ? "Create account" : "Log in";
  setButtonBusy(submit, true, isSignup ? "Creating account…" : "Logging in…");
  try {
    const data = await api(isSignup ? "/auth/signup" : "/auth/login", {
      method: "POST",
      body: isSignup ? { name, email, password } : { email, password },
    });
    enterApp(data.user);
    showToast(isSignup ? "Account created. Welcome to ClipKaro." : "Welcome back.");
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    setButtonBusy(submit, false, original);
  }
}

/* ---------------- Landing / app ---------------- */

function renderUser() {
  const user = state.user;
  if (!user) return;
  const displayName = user.name || user.email.split("@")[0];
  $("#userName").textContent = displayName;
  $("#userEmail").textContent = user.email;
  $("#userAvatar").textContent = (displayName || "C").trim().charAt(0).toUpperCase();
  $("#adminChip").hidden = !user.isAdmin;

  const chip = $("#planChipText");
  if (user.isAdmin) {
    chip.textContent = "Owner";
  } else if (!user.paywall) {
    chip.textContent = "Beta access";
  } else if (user.planExpiresAt > Date.now()) {
    chip.textContent = `Pro · ${new Date(user.planExpiresAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`;
  } else {
    chip.textContent = "Free plan";
  }
  $("#planChip").title = user.isAdmin
    ? "Owner account"
    : user.planExpiresAt > Date.now()
      ? `Plan active until ${fmtDate(user.planExpiresAt)}`
      : user.paywall
        ? "No active plan"
        : "Free during launch beta";
  renderBilling();
}

function enterApp(user) {
  state.user = user;
  $("#landing").hidden = true;
  $("#siteFooter").hidden = true;
  $("#siteNav").hidden = true;
  $("#appView").hidden = false;
  closeDialog($("#authDialog"));
  renderUser();
  switchTab("editor");
  renderEditorVisibility();
  window.scrollTo({ top: 0, behavior: "auto" });
  if (user.paywall && !user.access && !user.isAdmin) {
    setTimeout(() => {
      openBilling();
      showToast("Your plan has ended. Add a week to keep exporting.", "error");
    }, 300);
  }
}

function showLanding({ reset = false } = {}) {
  if (reset) {
    resetEverything();
  }
  state.user = null;
  $("#landing").hidden = false;
  $("#siteFooter").hidden = false;
  $("#siteNav").hidden = false;
  $("#appView").hidden = true;
  $$("dialog[open]").forEach((dialog) => dialog.close());
  syncBodyScroll();
  window.scrollTo({ top: 0, behavior: "auto" });
}

async function logout() {
  try {
    await api("/auth/logout", { method: "POST" });
  } catch {
    // Local logout is still valid.
  }
  resetEverything();
  state.user = null;
  showLanding();
  showToast("Logged out.");
}

function hasAccess() {
  if (!state.user) return false;
  if (!state.user.paywall) return true;
  return state.user.isAdmin || state.user.access || state.user.planExpiresAt > Date.now();
}

function requireAccess() {
  if (!state.user) {
    openAuth("login");
    return false;
  }
  if (!hasAccess()) {
    openBilling();
    showToast("Your plan has ended. Add a week to keep going.", "error");
    return false;
  }
  return true;
}

/* ---------------- Billing & admin ---------------- */

function renderBilling() {
  const user = state.user;
  if (!user) return;
  const price = state.config.priceInr || user.priceInr || 100;
  $("#billingPrice").textContent = String(price);
  const now = Date.now();
  const active = user.isAdmin || user.planExpiresAt > now;
  $("#billingBetaChip").textContent = user.paywall ? "CREATOR WEEKLY" : "FREE IN BETA";

  if (user.isAdmin) {
    $("#billingStatus").textContent = "Owner account. Every feature is unlocked.";
  } else if (!user.paywall) {
    $("#billingStatus").textContent = "You're in. Launch beta is free.";
  } else if (active) {
    $("#billingStatus").textContent = "Your weekly plan is active.";
  } else {
    $("#billingStatus").textContent = "Your plan has ended.";
  }

  const expiry = $("#billingExpiry");
  if (user.planExpiresAt > now) {
    expiry.hidden = false;
    $("#billingExpiryDate").textContent = fmtDate(user.planExpiresAt);
  } else {
    expiry.hidden = true;
  }

  const payBtn = $("#billingPayBtn");
  const payNote = $("#billingPayNote");
  const payUrl = state.config.paymentUrl || "";
  const payLabel = $("#billingPayLabel");
  if (payLabel) payLabel.textContent = `Pay ₹${price} & get access`;
  if (user.paywall && payUrl) {
    payBtn.hidden = false;
    payBtn.href = payUrl;
    payNote.hidden = false;
  } else {
    payBtn.hidden = true;
    payNote.hidden = true;
  }

  const support = $("#billingSupport");
  support.textContent = "";
  const supportEmail = state.config.supportEmail || "";
  const validSupport = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail);
  support.hidden = !validSupport;
  if (validSupport) {
    support.append(document.createTextNode("Questions? "));
    const link = el("a", "", supportEmail);
    link.href = `mailto:${supportEmail}`;
    support.append(link);
  }

  $("#billingFine").hidden = false;
}

function openBilling() {
  renderBilling();
  $("#redeemError").hidden = true;
  $("#redeemSuccess").hidden = true;
  openDialog($("#billingDialog"));
}

async function redeemCode() {
  const input = $("#redeemInput");
  const code = input.value.trim().toUpperCase();
  const errorBox = $("#redeemError");
  const successBox = $("#redeemSuccess");
  errorBox.hidden = true;
  successBox.hidden = true;
  if (!code) {
    errorBox.textContent = "Enter an access code.";
    errorBox.hidden = false;
    return;
  }
  const button = $("#redeemBtn");
  setButtonBusy(button, true, "Applying…");
  try {
    const data = await api("/redeem", { method: "POST", body: { code } });
    state.user = data.user;
    renderUser();
    input.value = "";
    successBox.textContent = `${data.daysAdded} days added. Plan active until ${fmtDate(data.user.planExpiresAt)}.`;
    successBox.hidden = false;
    showToast("Access code applied.");
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    setButtonBusy(button, false, "Apply");
  }
}

function openAdmin() {
  if (!state.user?.isAdmin) return;
  $("#adminError").hidden = true;
  $("#adminSuccess").hidden = true;
  $("#generatedCodes").hidden = true;
  $("#generatedCodes").textContent = "";
  openDialog($("#adminDialog"));
  loadAdminOverview();
}

async function loadAdminOverview() {
  const body = $("#adminTableBody");
  body.textContent = "";
  const row = el("tr");
  const cell = el("td", "", "Loading…");
  cell.colSpan = 3;
  row.append(cell);
  body.append(row);
  try {
    const data = await api("/admin/overview");
    $("#adminUsers").textContent = String(data.totalUsers);
    $("#adminActive").textContent = String(data.activePlans);
    $("#adminCodes").textContent = String(data.unusedCodes);
    body.textContent = "";
    if (!data.users.length) {
      const emptyRow = el("tr");
      const emptyCell = el("td", "", "No accounts yet.");
      emptyCell.colSpan = 3;
      emptyRow.append(emptyCell);
      body.append(emptyRow);
      return;
    }
    for (const user of data.users) {
      const tr = el("tr");
      const email = el("td", "", user.email);
      const plan = el(
        "td",
        user.active ? "active-plan" : "expired-plan",
        user.planExpiresAt ? fmtDate(user.planExpiresAt) : "—",
      );
      const joined = el("td", "", fmtDate(user.createdAt));
      tr.append(email, plan, joined);
      body.append(tr);
    }
  } catch (error) {
    body.textContent = "";
    const errorRow = el("tr");
    const errorCell = el("td", "", error.message);
    errorCell.colSpan = 3;
    errorRow.append(errorCell);
    body.append(errorRow);
  }
}

async function generateCodes() {
  const days = Number($("#codeDays").value);
  const count = Number($("#codeCount").value);
  const errorBox = $("#adminError");
  const successBox = $("#adminSuccess");
  errorBox.hidden = true;
  successBox.hidden = true;
  const button = $("#generateCodesBtn");
  setButtonBusy(button, true, "Working…");
  try {
    const data = await api("/admin/codes", {
      method: "POST",
      body: { days, count },
    });
    const holder = $("#generatedCodes");
    holder.textContent = "";
    for (const record of data.codes) {
      const pill = el("span", "code-pill", record.code);
      const copy = el("button");
      copy.type = "button";
      copy.title = "Copy code";
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "icon");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "#i-copy");
      svg.append(use);
      copy.append(svg);
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(record.code);
          showToast(`${record.code} copied.`);
        } catch {
          showToast("Copy failed. Select the code manually.", "error");
        }
      });
      pill.append(copy);
      holder.append(pill);
    }
    holder.hidden = false;
    successBox.textContent = `${data.codes.length} code${data.codes.length === 1 ? "" : "s"} created for ${days} days.`;
    successBox.hidden = false;
    loadAdminOverview();
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    setButtonBusy(button, false, "Generate");
  }
}

async function grantDays() {
  const email = $("#grantEmail").value.trim();
  const days = Number($("#grantDays").value);
  const errorBox = $("#adminError");
  const successBox = $("#adminSuccess");
  errorBox.hidden = true;
  successBox.hidden = true;
  const button = $("#grantBtn");
  setButtonBusy(button, true, "Granting…");
  try {
    const data = await api("/admin/grant", {
      method: "POST",
      body: { email, days },
    });
    successBox.textContent = `${data.daysAdded} days added to ${data.user.email}. Active until ${fmtDate(data.user.planExpiresAt)}.`;
    successBox.hidden = false;
    $("#grantEmail").value = "";
    if (state.user.email === data.user.email) {
      state.user = { ...state.user, planExpiresAt: data.user.planExpiresAt, access: data.user.access };
      renderUser();
    }
    loadAdminOverview();
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    setButtonBusy(button, false, "Grant");
  }
}

/* ---------------- Tabs & dialogs ---------------- */

function switchTab(view) {
  state.view = view === "download" ? "download" : "editor";
  $$("[data-app-tab]").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.appTab === state.view);
  });
  $("#editorView").hidden = state.view !== "editor";
  $("#downloadView").hidden = state.view !== "download";
  if (state.view === "editor") renderEditorVisibility();
  if (state.view === "download") {
    setTimeout(() => $("#videoUrl")?.focus({ preventScroll: true }), 50);
  }
}

function renderEditorVisibility() {
  const hasSource = !!state.source;
  $("#studioEmpty").hidden = hasSource;
  $("#studioWorkspace").hidden = !hasSource;
}

function openLinkDialog() {
  $("#quickError").hidden = true;
  $("#quickUrl").value = $("#videoUrl")?.value || $("#quickUrl").value || "";
  openDialog($("#linkDialog"));
  setTimeout(() => $("#quickUrl").focus(), 80);
}

/* ---------------- Import / downloader ---------------- */

function setImportTab(mode) {
  state.importMode = mode === "upload" ? "upload" : "link";
  $$("[data-import-tab]").forEach((button) => {
    if (button.getAttribute("role") !== "tab") return;
    const active = button.dataset.importTab === state.importMode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });
  $("#importLinkPane").hidden = state.importMode !== "link";
  $("#importUploadPane").hidden = state.importMode !== "upload";
}

function resetImportResult() {
  if (state.import.result?.objectUrl) {
    URL.revokeObjectURL(state.import.result.objectUrl);
  }
  state.import.result = null;
  const result = $("#importResult");
  if (result) result.hidden = true;
  const video = $("#importResultVideo");
  if (video) {
    video.removeAttribute("src");
    video.load();
  }
}

function showImportProgress(label, percent) {
  $("#importError").hidden = true;
  $("#importProgress").hidden = false;
  $("#importStatus").textContent = label;
  $("#importProgressBar").style.width = `${clamp(percent, 0, 100)}%`;
}

function hideImportProgress() {
  $("#importProgress").hidden = true;
}

function showImportError(message, originalUrl = "") {
  hideImportProgress();
  state.import.failedUrl = originalUrl;
  $("#importErrorText").textContent = message;
  $("#importError").hidden = false;
  $("#openOriginalBtn").disabled = !originalUrl;
}

function looksLikePlatformPage(url) {
  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  return [
    "youtube.com",
    "youtu.be",
    "instagram.com",
    "facebook.com",
    "fb.watch",
    "tiktok.com",
    "x.com",
    "twitter.com",
    "vimeo.com",
  ].some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function filenameFromDisposition(header) {
  if (!header) return "";
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1].replace(/^["']|["']$/g, ""));
    } catch {
      return utf8[1];
    }
  }
  const simple = /filename=["']?([^"';]+)["']?/i.exec(header);
  return simple ? simple[1] : "";
}

function sanitizeFilename(name, fallback = "clipkaro-video.mp4") {
  const cleaned = String(name || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function extensionFor(name, mime) {
  const fromName = /\.([a-z0-9]{2,5})$/i.exec(name || "");
  if (fromName) {
    const ext = fromName[1].toLowerCase();
    if (["mp4", "m4v", "mov", "webm", "mkv", "avi"].includes(ext)) return ext;
  }
  const type = String(mime || "").toLowerCase();
  if (type.includes("webm")) return "webm";
  if (type.includes("quicktime")) return "mov";
  if (type.includes("x-matroska")) return "mkv";
  if (type.includes("x-msvideo")) return "avi";
  return "mp4";
}

function ensureVideoFilename(name, mime) {
  if (/\.[a-z0-9]{2,5}$/i.test(name || "")) return name;
  const ext = extensionFor(name, mime);
  return `${name || "clipkaro-video"}.${ext}`;
}

function triggerDownload(url, filename) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename || "clipkaro-video.mp4";
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}

async function fetchVideoFromUrl(rawUrl, { autoEdit = false } = {}) {
  if (!requireAccess()) return;
  const value = String(rawUrl || "").trim();
  let url;
  try {
    url = new URL(value);
  } catch {
    showImportError("Enter a complete http(s) link.");
    return;
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    showImportError("Only http and https links are supported.");
    return;
  }
  if (looksLikePlatformPage(url)) {
    showImportError(
      "This is a platform page, not a direct video file. ClipKaro doesn't bypass YouTube, Instagram or Facebook. Use a direct MP4/WebM/MOV link you own, or upload the file.",
      value,
    );
    return;
  }
  if (state.import.fetching) return;

  resetImportResult();
  state.import.fetching = true;
  state.import.controller = new AbortController();
  showImportProgress("Connecting…", 2);
  $("#importResult").hidden = true;
  $("#importError").hidden = true;
  $("#fetchUrlBtn").disabled = true;

  try {
    const response = await fetch(url.href, {
      signal: state.import.controller.signal,
      mode: "cors",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) {
      throw new Error(`The source server returned ${response.status} ${response.statusText}.`);
    }
    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    const dispositionName = filenameFromDisposition(
      response.headers.get("content-disposition"),
    );
    const pathName = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "");
    let filename = sanitizeFilename(
      dispositionName || pathName || "clipkaro-video",
      "clipkaro-video.mp4",
    );
    const hasVideoExtension = /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(filename);
    const isVideoType =
      contentType.startsWith("video/") ||
      contentType.includes("application/octet-stream") ||
      contentType.includes("binary/octet-stream");
    if (contentType && !isVideoType && !hasVideoExtension) {
      if (contentType.includes("text/html")) {
        throw new Error(
          "That link opens a web page, not a video file. Use a direct file link or upload the video.",
        );
      }
      throw new Error(
        `This link returned ${contentType || "an unknown file type"}, not a video.`,
      );
    }
    filename = ensureVideoFilename(filename, contentType);

    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > MAX_FILE) {
      throw new Error(`That file is ${fmtBytes(declaredLength)}. The limit is 600 MB.`);
    }

    const chunks = [];
    let received = 0;
    if (response.body) {
      const reader = response.body.getReader();
      while (true) {
        const { done, value: chunk } = await reader.read();
        if (done) break;
        received += chunk.byteLength;
        if (received > MAX_FILE) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancel errors.
          }
          throw new Error("This file is larger than the 600 MB browser limit.");
        }
        chunks.push(chunk);
        const percent = declaredLength
          ? (received / declaredLength) * 100
          : Math.min(92, (received / (40 * 1024 * 1024)) * 25);
        showImportProgress(
          declaredLength
            ? `Fetching ${fmtBytes(received)} of ${fmtBytes(declaredLength)}…`
            : `Fetching ${fmtBytes(received)}…`,
          percent,
        );
      }
    } else {
      const blob = await response.blob();
      received = blob.size;
      if (received > MAX_FILE) {
        throw new Error("This file is larger than the 600 MB browser limit.");
      }
      chunks.push(blob);
    }

    showImportProgress("Building video preview…", 96);
    const blob = new Blob(chunks, { type: contentType || "video/mp4" });
    if (blob.size === 0) throw new Error("The server returned an empty file.");
    const objectUrl = URL.createObjectURL(blob);

    let meta = null;
    try {
      meta = await probeVideo(objectUrl);
    } catch {
      meta = null;
    }

    if (!meta) {
      URL.revokeObjectURL(objectUrl);
      throw new Error(
        "The file downloaded, but this browser can't preview its format. Try MP4 (H.264) or upload it into the editor.",
      );
    }

    const result = {
      blob,
      objectUrl,
      name: filename,
      size: blob.size,
      duration: meta.duration,
      width: meta.width,
      height: meta.height,
    };
    state.import.result = result;
    renderImportResult(result);
    showImportProgress("Ready", 100);
    setTimeout(hideImportProgress, 350);

    if (autoEdit) {
      await loadSourceFromBlob(blob, filename);
      closeDialog($("#linkDialog"));
      switchTab("editor");
      showToast("Video imported. Start cutting.");
    }
  } catch (error) {
    if (error.name === "AbortError") {
      hideImportProgress();
      showToast("Import cancelled.");
    } else {
      console.error("[clipkaro] Import failed:", error);
      const isNetwork =
        error instanceof TypeError ||
        /fetch|network|cors|load failed/i.test(error.message);
      showImportError(
        isNetwork
          ? "The browser couldn't read that link. The source server may block direct downloads (CORS), be offline, or require a login. Try uploading the file instead."
          : error.message,
        url.href,
      );
    }
  } finally {
    state.import.fetching = false;
    state.import.controller = null;
    $("#fetchUrlBtn").disabled = false;
  }
}

function renderImportResult(result) {
  const video = $("#importResultVideo");
  video.src = result.objectUrl;
  video.load();
  $("#importResultName").textContent = result.name;
  $("#importResultSize").textContent = `${fmtBytes(result.size)} · ${result.width}×${result.height}`;
  $("#importResultDuration").textContent = fmtShort(result.duration);
  $("#importResult").hidden = false;
  $("#importError").hidden = true;
}

function cancelFetch() {
  if (state.import.controller) state.import.controller.abort();
}

async function probeVideo(url) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    let settled = false;
    let timer = null;

    const cleanup = () => {
      video.onloadedmetadata = null;
      video.onerror = null;
      if (timer) clearTimeout(timer);
      video.removeAttribute("src");
      try {
        video.load();
      } catch {
        // Ignore teardown errors.
      }
    };
    const fail = (message) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };

    video.onloadedmetadata = () => {
      const duration = video.duration;
      const width = video.videoWidth;
      const height = video.videoHeight;
      if (!width || !height) {
        fail("That file doesn't contain a video track this browser can read.");
        return;
      }
      if (!Number.isFinite(duration) || duration <= 0.1) {
        fail("The video duration couldn't be read.");
        return;
      }
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ duration, width, height });
    };
    video.onerror = () =>
      fail(
        "This video format can't be previewed in this browser. Try an MP4 (H.264) file.",
      );
    timer = setTimeout(
      () => fail("The video took too long to load. Check the file or link."),
      20000,
    );
    video.src = url;
    video.load();
  });
}

async function loadSourceFromBlob(blob, rawName) {
  const name = sanitizeFilename(rawName || "clipkaro-video.mp4");
  const objectUrl = URL.createObjectURL(blob);
  let meta;
  try {
    meta = await probeVideo(objectUrl);
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }

  pausePreview();
  if (state.source?.objectUrl) URL.revokeObjectURL(state.source.objectUrl);
  clearExportResult();

  state.sourceToken += 1;
  state.source = {
    blob,
    name,
    objectUrl,
    duration: meta.duration,
    width: meta.width,
    height: meta.height,
    size: blob.size,
    token: state.sourceToken,
  };
  state.clips = [
    {
      id: uid(),
      start: 0,
      end: meta.duration,
      speed: 1,
      muted: false,
    },
  ];
  state.selectedClipId = state.clips[0].id;
  state.aspect = "original";
  state.focus = { x: 0.5, y: 0.5 };
  state.quality = 1080;
  state.previewMuted = false;
  state.playing = false;

  const preview = $("#previewVideo");
  preview.src = objectUrl;
  preview.muted = false;
  preview.playbackRate = 1;
  preview.load();

  const projectName = name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
  $("#projectName").textContent = projectName || "Untitled project";
  $("#sourceMeta").textContent = `${meta.width}×${meta.height} · ${fmtShort(meta.duration)} · ${fmtBytes(blob.size)}`;
  $("#qualitySelect").value = "1080";

  renderEditorVisibility();
  renderAll();
  switchTab("editor");
  seekPreview(0);
  updatePreviewMuteIcon();
}

async function handleUserFile(file) {
  if (!file) return;
  if (!requireAccess()) return;
  if (!file.type.startsWith("video/") && !/\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(file.name)) {
    showToast("Choose a video file (MP4, WebM, MOV or M4V).", "error");
    return;
  }
  if (file.size > MAX_FILE) {
    showToast(`That file is ${fmtBytes(file.size)}. The limit is 600 MB.`, "error");
    return;
  }
  showToast("Reading video…");
  try {
    await loadSourceFromBlob(file, file.name);
    if (file.size > 180 * 1024 * 1024) {
      showToast("Large file loaded. Exports may need a lot of memory.", "error");
    } else {
      showToast("Video ready. Start cutting.");
    }
  } catch (error) {
    showToast(error.message || "Couldn't read that video.", "error");
  }
}

function editFetchedVideo() {
  if (!state.import.result) return;
  const result = state.import.result;
  loadSourceFromBlob(result.blob, result.name)
    .then(() => {
      switchTab("editor");
      showToast("Loaded in the studio.");
    })
    .catch((error) => showToast(error.message, "error"));
}

function handleDrop(event, dropzone) {
  event.preventDefault();
  event.stopPropagation();
  dropzone?.classList.remove("drag");
  const file = event.dataTransfer?.files?.[0];
  if (file) handleUserFile(file);
}

/* ---------------- Editor state ---------------- */

function selectedClip() {
  return state.clips.find((clip) => clip.id === state.selectedClipId) || null;
}

function clipAt(time) {
  return state.clips.find((clip) => time >= clip.start && time < clip.end) || null;
}

function clipDuration(clip) {
  return Math.max(0, (clip.end - clip.start) / (clip.speed || 1));
}

function totalOutputDuration() {
  return state.clips.reduce((sum, clip) => sum + clipDuration(clip), 0);
}

function targetRatio() {
  if (!state.source) return 16 / 9;
  if (state.aspect === "original") {
    return state.source.width / state.source.height;
  }
  const [w, h] = state.aspect.split(":").map(Number);
  return w / h;
}

function computeCrop() {
  if (!state.source) return null;
  const srcW = state.source.width;
  const srcH = state.source.height;
  const ratio = targetRatio();
  let cropW;
  let cropH;
  if (srcW / srcH > ratio) {
    cropH = srcH;
    cropW = srcH * ratio;
  } else {
    cropW = srcW;
    cropH = srcW / ratio;
  }
  const even = (value) => Math.max(2, Math.floor(value / 2) * 2);
  const cW = even(cropW);
  const cH = even(cropH);
  let cX = Math.round((srcW - cW) * state.focus.x);
  let cY = Math.round((srcH - cH) * state.focus.y);
  cX = clamp(even(cX), 0, Math.max(0, srcW - cW));
  cY = clamp(even(cY), 0, Math.max(0, srcH - cH));

  const maxLong = state.quality >= 1080 ? 1920 : state.quality >= 720 ? 1280 : 854;
  const scale = Math.min(1, maxLong / Math.max(cW, cH));
  const outW = even(cW * scale);
  const outH = even(cH * scale);
  return { srcW, srcH, cW, cH, cX, cY, outW, outH, ratio: cW / cH };
}

const RATIO_LABELS = {
  original: "Original",
  "9:16": "9:16",
  "4:5": "4:5",
  "1:1": "1:1",
  "16:9": "16:9",
};

function renderFrame() {
  if (!state.source) return;
  const ratio = targetRatio();
  const computed = computeCrop();
  const frame = $("#previewFrame");
  frame.style.setProperty("--ar", String(ratio));
  const video = $("#previewVideo");
  video.style.objectPosition = `${state.focus.x * 100}% ${state.focus.y * 100}%`;
  $("#ratioChip").textContent = RATIO_LABELS[state.aspect] || "Original";
  $("#frameGuide").hidden = state.aspect === "original";
  const guideLabel = $("#frameGuide span");
  if (guideLabel) {
    guideLabel.textContent = `${RATIO_LABELS[state.aspect] || "Crop"} crop preview`;
  }
  $("#outputSizeLabel").textContent = computed ? `${computed.outW}×${computed.outH}` : "—";
  $$("#ratioGrid [data-ratio]").forEach((button) => {
    button.classList.toggle("active", button.dataset.ratio === state.aspect);
  });
  $$("#focusGrid [data-fx]").forEach((button) => {
    button.classList.toggle(
      "active",
      Number(button.dataset.fx) === state.focus.x &&
        Number(button.dataset.fy) === state.focus.y,
    );
  });
  const quality = $("#qualitySelect");
  if (quality.value !== String(state.quality)) quality.value = String(state.quality);
}

function renderSummary() {
  const count = state.clips.length;
  const total = totalOutputDuration();
  const computed = computeCrop();
  $("#clipCount").textContent = String(count);
  $("#clipSummary").textContent = count
    ? `${count} clip${count === 1 ? "" : "s"} · ${fmtShort(total)} output`
    : "No clips yet";
  $("#timelineDuration").textContent = state.source ? fmtShort(state.source.duration) : "00:00";
  $("#exportTotal").textContent = fmtDuration(total);
  if (count && computed) {
    $("#exportSummary").textContent = `${count} clip${count === 1 ? "" : "s"} · ${RATIO_LABELS[state.aspect]} · ${computed.outW}×${computed.outH}`;
  } else {
    $("#exportSummary").textContent = "Add clips to export";
  }
  $("#exportEstimate").textContent = state.ffmpeg?.loaded
    ? "Engine ready · renders on this device"
    : "First export loads a 31 MB engine";
  const button = $("#exportBtn");
  button.disabled = state.exporting || !state.source || !count;
  const span = button.querySelector("span");
  if (span) span.textContent = state.exporting ? "Rendering…" : "Export clip";
  const mini = $("#exportMini");
  mini.classList.toggle("ready", !!count && !state.exporting);
  mini.classList.toggle("busy", state.exporting);
  mini.querySelector("span").innerHTML = state.exporting
    ? "<i></i> Working"
    : "<i></i> Ready";
}

function renderClipList() {
  const list = $("#clipList");
  list.textContent = "";
  if (!state.clips.length) {
    list.append(el("div", "clip-empty", "Add a clip to start building your edit."));
    return;
  }
  state.clips.forEach((clip, index) => {
    const item = el("div", `clip-item ${clip.id === state.selectedClipId ? "active" : ""}`);
    item.dataset.clipId = clip.id;
    const badge = el("span", "clip-index", pad(index + 1));
    const main = el("span", "clip-main");
    const name = el("span", "clip-name", `Clip ${index + 1}`);
    const range = el(
      "span",
      "clip-range",
      `${fmtShort(clip.start)} → ${fmtShort(clip.end)}`,
    );
    main.append(name, range);
    const tags = el("span", "clip-tags");
    if (clip.speed !== 1) tags.append(el("span", "clip-tag", `${clip.speed}×`));
    if (clip.muted) tags.append(el("span", "clip-tag muted", "muted"));
    item.append(badge, main, tags);
    list.append(item);
  });
}

function renderTimeline() {
  if (!state.source) return;
  const duration = state.source.duration;
  const ruler = $("#timelineRuler");
  ruler.textContent = "";
  for (let i = 0; i <= 4; i += 1) {
    const tick = el("span", "", fmtShort((duration * i) / 4));
    tick.style.left = `${i * 25}%`;
    ruler.append(tick);
  }
  const tracks = $("#timelineTracks");
  tracks.textContent = "";
  state.clips.forEach((clip, index) => {
    const lane = el("div", "timeline-lane");
    const bar = el(
      "div",
      `timeline-clip ${clip.id === state.selectedClipId ? "active" : ""} ${clip.muted ? "muted" : ""}`,
    );
    bar.dataset.clipId = clip.id;
    bar.style.left = `${(clip.start / duration) * 100}%`;
    bar.style.width = `${Math.max(0.5, ((clip.end - clip.start) / duration) * 100)}%`;
    bar.title = `Clip ${index + 1}: ${fmtTime(clip.start)} → ${fmtTime(clip.end)}`;
    const label = el("b", "", `${index + 1}`);
    const length = el("small", "", fmtShort(clip.end - clip.start));
    bar.append(label, length);
    lane.append(bar);
    tracks.append(lane);
  });
  const scrub = $("#timelineScrub");
  scrub.max = String(duration);
  scrub.step = "0.05";
  updatePlayheadUI();
}

function syncTrimVisuals(clip) {
  const item = $(`.clip-item[data-clip-id="${clip.id}"]`, $("#clipList"));
  if (item) {
    const range = $(".clip-range", item);
    if (range) range.textContent = `${fmtShort(clip.start)} → ${fmtShort(clip.end)}`;
  }
  const bar = $(`.timeline-clip[data-clip-id="${clip.id}"]`, $("#timelineTracks"));
  if (bar && state.source) {
    const duration = state.source.duration;
    bar.style.left = `${(clip.start / duration) * 100}%`;
    bar.style.width = `${Math.max(0.5, ((clip.end - clip.start) / duration) * 100)}%`;
    const small = $("small", bar);
    if (small) small.textContent = fmtShort(clip.end - clip.start);
  }
  renderSummary();
}

function renderSettings() {
  const clip = selectedClip();
  const section = $("#clipSettings");
  if (!clip) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const index = state.clips.findIndex((item) => item.id === clip.id);
  $("#selectedTag").textContent = `Clip ${index + 1}`;
  $("#inTime").textContent = fmtTime(clip.start);
  $("#outTime").textContent = fmtTime(clip.end);
  const inRange = $("#inRange");
  const outRange = $("#outRange");
  const duration = state.source.duration;
  inRange.max = String(Math.max(0, clip.end - MIN_CLIP));
  inRange.value = String(clip.start);
  outRange.min = String(Math.min(duration, clip.start + MIN_CLIP));
  outRange.max = String(duration);
  outRange.value = String(clip.end);
  $$("#speedSeg [data-speed]").forEach((button) => {
    button.classList.toggle("active", Number(button.dataset.speed) === clip.speed);
  });
  $("#clipMuteBtn").setAttribute("aria-pressed", clip.muted ? "false" : "true");
  $("#clipMuteLabel").textContent = clip.muted ? "Off" : "On";
  $("#moveClipUp").disabled = index <= 0;
  $("#moveClipDown").disabled = index < 0 || index >= state.clips.length - 1;
}

function renderAll() {
  if (!state.source) {
    renderEditorVisibility();
    return;
  }
  renderClipList();
  renderTimeline();
  renderSettings();
  renderFrame();
  renderSummary();
  updateTimecode();
}

/* ---------------- Playback ---------------- */

function seekPreview(time) {
  if (!state.source) return;
  const target = clamp(Number(time) || 0, 0, state.source.duration);
  const apply = () => {
    try {
      $("#previewVideo").currentTime = target;
    } catch {
      // Metadata may not be ready yet.
    }
    updatePlayheadUI();
    updateTimecode();
  };
  const video = $("#previewVideo");
  if (video.readyState >= 1) apply();
  else video.addEventListener("loadedmetadata", apply, { once: true });
}

function updatePlayheadUI() {
  if (!state.source) return;
  const time = $("#previewVideo").currentTime || 0;
  const percent = clamp((time / state.source.duration) * 100, 0, 100);
  $("#timelinePlayhead").style.left = `${percent}%`;
  $("#timelineScrub").value = String(time);
}

function updateTimecode() {
  if (!state.source) {
    $("#timecode").textContent = "00:00.0 / 00:00.0";
    return;
  }
  const video = $("#previewVideo");
  const time = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  $("#timecode").textContent = `${fmtTime(time)} / ${fmtTime(state.source.duration)}`;
}

function updatePlayIcon() {
  const use = $("#playBtn use");
  if (use) use.setAttribute("href", state.playing ? "#i-pause" : "#i-play");
  $("#playBtn").setAttribute("aria-label", state.playing ? "Pause" : "Play");
}

function updatePreviewMuteIcon() {
  const use = $("#previewMuteBtn use");
  if (use) use.setAttribute("href", state.previewMuted ? "#i-mute" : "#i-sound");
  $("#previewMuteBtn").setAttribute(
    "aria-label",
    state.previewMuted ? "Unmute preview" : "Mute preview",
  );
}

function applyClipAudio(clip) {
  const video = $("#previewVideo");
  if (!state.source) return;
  video.playbackRate = clamp(clip?.speed || 1, 0.5, 2);
  video.muted = state.previewMuted || !!clip?.muted;
}

function pausePreview() {
  const video = $("#previewVideo");
  if (!video) return;
  video.pause();
  state.playing = false;
  updatePlayIcon();
}

function setSelectedClip(id, { seek = false, render = true } = {}) {
  const clip = state.clips.find((item) => item.id === id);
  if (!clip) return;
  state.selectedClipId = id;
  if (render) {
    renderClipList();
    renderSettings();
    renderTimeline();
    renderSummary();
  }
  if (seek) seekPreview(clip.start);
  applyClipAudio(clip);
}

function playPreview() {
  if (!state.source || !state.clips.length) {
    showToast("Add a clip first.", "error");
    return;
  }
  const video = $("#previewVideo");
  let time = video.currentTime;
  let clip = clipAt(time);

  if (!clip) {
    const next =
      state.clips.find((item) => item.start > time - 0.02) || state.clips[0];
    setSelectedClip(next.id, { seek: true });
    clip = next;
    time = next.start;
  } else if (state.selectedClipId !== clip.id) {
    setSelectedClip(clip.id, { render: true });
  }

  if (time >= clip.end - 0.02) {
    const index = state.clips.findIndex((item) => item.id === clip.id);
    const next = state.clips[index + 1];
    if (next) {
      setSelectedClip(next.id, { seek: true });
      clip = next;
    } else {
      seekPreview(clip.start);
      clip = state.clips.find((item) => item.id === state.selectedClipId) || clip;
    }
  }

  applyClipAudio(clip);
  state.playing = true;
  updatePlayIcon();
  video.play().catch((error) => {
    state.playing = false;
    updatePlayIcon();
    if (error.name !== "AbortError") {
      showToast("The browser blocked playback. Press play again.", "error");
    }
  });
}

function togglePlay() {
  const video = $("#previewVideo");
  if (!state.source) return;
  if (video.paused) playPreview();
  else pausePreview();
}

function handleTimeUpdate() {
  updatePlayheadUI();
  updateTimecode();
  if (!state.source || !state.clips.length) return;
  const video = $("#previewVideo");
  const time = video.currentTime;

  if (!state.playing) {
    const clip = clipAt(time);
    if (clip && clip.id !== state.selectedClipId) {
      setSelectedClip(clip.id, { render: true });
    } else {
      applyClipAudio(clip || selectedClip());
    }
    return;
  }

  // Playback follows the clip order, not the source timeline. This keeps
  // overlapping clips and gaps from confusing the next/previous logic.
  let clip = selectedClip();
  if (!clip) {
    clip = clipAt(time) || state.clips[0];
    setSelectedClip(clip.id, { seek: true });
    applyClipAudio(clip);
    video.play().catch(() => {});
    return;
  }

  if (time < clip.start - 0.05 || time > clip.end + 0.05) {
    // The viewer scrubbed outside the active clip while playing.
    const containing = clipAt(time);
    const next = state.clips.find((item) => item.start > time);
    const target = containing || next || state.clips[0];
    setSelectedClip(target.id, { seek: true });
    applyClipAudio(target);
    video.play().catch(() => {});
    return;
  }

  applyClipAudio(clip);

  if (time >= clip.end - 0.04) {
    const index = state.clips.findIndex((item) => item.id === clip.id);
    const next = state.clips[index + 1];
    if (next) {
      setSelectedClip(next.id, { seek: true });
      applyClipAudio(next);
      video.play().catch(() => {});
    } else {
      pausePreview();
      seekPreview(clip.end);
    }
  }
}

/* ---------------- Clip editing ---------------- */

function updateClip(id, patch) {
  const clip = state.clips.find((item) => item.id === id);
  if (!clip || !state.source) return;
  const next = { ...clip, ...patch };
  next.start = clamp(next.start, 0, state.source.duration - MIN_CLIP);
  next.end = clamp(next.end, next.start + MIN_CLIP, state.source.duration);
  next.speed = clamp(Number(next.speed) || 1, 0.5, 2);
  next.muted = !!next.muted;
  Object.assign(clip, next);
  return clip;
}

function setTrim(which, rawValue) {
  const clip = selectedClip();
  if (!clip) return;
  const value = Number(rawValue);
  if (which === "in") {
    updateClip(clip.id, { start: Math.min(value, clip.end - MIN_CLIP) });
    seekPreview(clip.start);
  } else {
    updateClip(clip.id, { end: Math.max(value, clip.start + MIN_CLIP) });
    seekPreview(Math.max(clip.start, clip.end - 0.1));
  }
  renderSettings();
  syncTrimVisuals(clip);
  applyClipAudio(clip);
}

function nudgeTrim(which, amount) {
  const clip = selectedClip();
  if (!clip) return;
  if (which === "in") {
    updateClip(clip.id, { start: clip.start + amount });
    seekPreview(clip.start);
  } else {
    updateClip(clip.id, { end: clip.end + amount });
    seekPreview(Math.max(clip.start, clip.end - 0.1));
  }
  renderSettings();
  syncTrimVisuals(clip);
}

function setTrimToPlayhead(which) {
  const clip = selectedClip();
  if (!clip) return;
  const time = $("#previewVideo").currentTime;
  if (time <= clip.start + 0.1 || time >= clip.end - 0.1) {
    showToast("Move the playhead inside this clip first.", "error");
    return;
  }
  updateClip(clip.id, which === "in" ? { start: time } : { end: time });
  renderSettings();
  syncTrimVisuals(clip);
  showToast(which === "in" ? "In point updated." : "Out point updated.");
}

function addClip() {
  if (!state.source) return;
  const playhead = $("#previewVideo").currentTime || 0;
  let start = clamp(playhead, 0, Math.max(0, state.source.duration - MIN_CLIP));
  if (start >= state.source.duration - 0.5) {
    start = Math.max(0, state.source.duration - 10);
  }
  const end = Math.min(state.source.duration, start + 10);
  const clip = {
    id: uid(),
    start,
    end: Math.max(start + MIN_CLIP, end),
    speed: 1,
    muted: false,
  };
  const selectedIndex = state.clips.findIndex(
    (item) => item.id === state.selectedClipId,
  );
  if (selectedIndex >= 0) state.clips.splice(selectedIndex + 1, 0, clip);
  else state.clips.push(clip);
  state.selectedClipId = clip.id;
  renderAll();
  seekPreview(clip.start);
  showToast("Clip added. Trim it to taste.");
}

function splitClip() {
  const clip = selectedClip();
  if (!clip) {
    showToast("Select a clip first.", "error");
    return;
  }
  const time = $("#previewVideo").currentTime;
  if (time <= clip.start + 0.2 || time >= clip.end - 0.2) {
    showToast("Move the playhead inside the clip to split it.", "error");
    return;
  }
  pausePreview();
  const index = state.clips.findIndex((item) => item.id === clip.id);
  const first = { ...clip, end: time };
  const second = { ...clip, id: uid(), start: time };
  state.clips.splice(index, 1, first, second);
  state.selectedClipId = second.id;
  renderAll();
  seekPreview(time);
  showToast("Clip split at playhead.");
}

function deleteSelectedClip() {
  const clip = selectedClip();
  if (!clip) return;
  const index = state.clips.findIndex((item) => item.id === clip.id);
  state.clips.splice(index, 1);
  const next = state.clips[index] || state.clips[index - 1] || null;
  state.selectedClipId = next ? next.id : null;
  pausePreview();
  renderAll();
  if (next) seekPreview(next.start);
  showToast("Clip removed.");
}

function moveSelectedClip(direction) {
  const clip = selectedClip();
  if (!clip) return;
  const index = state.clips.findIndex((item) => item.id === clip.id);
  const target = index + direction;
  if (target < 0 || target >= state.clips.length) return;
  [state.clips[index], state.clips[target]] = [
    state.clips[target],
    state.clips[index],
  ];
  renderAll();
  showToast(direction < 0 ? "Clip moved up." : "Clip moved down.");
}

function makeFullClip() {
  const clip = selectedClip();
  if (!clip || !state.source) return;
  updateClip(clip.id, { start: 0, end: state.source.duration });
  renderAll();
  seekPreview(0);
  showToast("Selected clip now covers the full video.");
}

function selectClipFromEvent(event) {
  const item = event.target.closest("[data-clip-id]");
  if (!item) return;
  pausePreview();
  setSelectedClip(item.dataset.clipId, { seek: true });
}

/* ---------------- Export ---------------- */

function exportError(message) {
  const box = $("#exportError");
  box.textContent = message;
  box.hidden = false;
}

function clearExportError() {
  $("#exportError").hidden = true;
}

function setExportProgress(label, percent, phase = "render") {
  state.exportPhase = phase;
  state.exportPercent = clamp(percent, 0, 100);
  $("#exportProgress").hidden = false;
  $("#exportStatus").textContent = label;
  $("#exportPercent").textContent = `${Math.round(state.exportPercent)}%`;
  $("#exportProgressBar").style.width = `${state.exportPercent}%`;
}

function hideExportProgress() {
  $("#exportProgress").hidden = true;
  state.exportPhase = "";
}

function clearExportResult() {
  if (state.exportResultUrl) {
    URL.revokeObjectURL(state.exportResultUrl);
    state.exportResultUrl = null;
  }
  state.exportResultName = "";
  const result = $("#exportResult");
  if (result) result.hidden = true;
  const link = $("#downloadExportBtn");
  if (link) link.removeAttribute("href");
}

function ensureVideoTools() {
  if (!window.WebAssembly) {
    throw new Error("This browser doesn't support WebAssembly. Use a recent Chrome, Edge, Safari or Firefox.");
  }
}

async function getFFmpeg() {
  if (state.ffmpeg?.loaded) return state.ffmpeg;
  if (state.ffmpegLoading) return state.ffmpegLoading;
  ensureVideoTools();
  setExportProgress("Loading editing engine (31 MB, one time)…", 2, "load");
  state.ffmpegLoading = (async () => {
    const { FFmpeg } = await import("/vendor/ffmpeg/esm/index.js");
    const ffmpeg = new FFmpeg();
    ffmpeg.on("log", ({ message }) => {
      state.ffmpegLogs.push(message);
      if (state.ffmpegLogs.length > 80) state.ffmpegLogs.shift();
    });
    ffmpeg.on("progress", ({ progress }) => {
      if (!state.exporting || state.exportPhase !== "render") return;
      const percent = 8 + clamp(progress, 0, 1) * 90;
      const label = progress > 0.98 ? "Finalising MP4…" : "Rendering your clip…";
      setExportProgress(label, percent, "render");
    });
    await ffmpeg.load({
      coreURL: "/vendor/ffmpeg/core/ffmpeg-core.js",
      wasmURL: "/vendor/ffmpeg/core/ffmpeg-core.wasm",
    });
    state.ffmpeg = ffmpeg;
    return ffmpeg;
  })();
  try {
    return await state.ffmpegLoading;
  } catch (error) {
    state.ffmpegLoading = null;
    try {
      state.ffmpeg?.terminate();
    } catch {
      // Ignore teardown issues.
    }
    state.ffmpeg = null;
    throw error;
  }
}

function terminateFFmpeg() {
  try {
    state.ffmpeg?.terminate();
  } catch {
    // Ignore.
  }
  state.ffmpeg = null;
  state.ffmpegLoading = null;
  state.ffmpegInputName = null;
  state.ffmpegInputToken = null;
  state.ffmpegLogs = [];
}

function filterGraphForExport(hasAudio) {
  const clipParts = [];
  const pairLabels = [];
  state.clips.forEach((clip, index) => {
    const start = clip.start.toFixed(3);
    const end = clip.end.toFixed(3);
    const speed = clamp(clip.speed, 0.5, 2);
    clipParts.push(
      `[0:v]trim=start=${start}:end=${end},setpts=(PTS-STARTPTS)/${speed}[v${index}]`,
    );
    if (hasAudio) {
      clipParts.push(
        `[0:a]atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS,atempo=${speed},volume=${clip.muted ? 0 : 1}[a${index}]`,
      );
      pairLabels.push(`[v${index}][a${index}]`);
    } else {
      pairLabels.push(`[v${index}]`);
    }
  });
  const computed = computeCrop();
  const concat = `${pairLabels.join("")}concat=n=${state.clips.length}:v=1:a=${hasAudio ? 1 : 0}[vc]${hasAudio ? "[ac]" : ""}`;
  clipParts.push(concat);
  clipParts.push(
    `[vc]crop=${computed.cW}:${computed.cH}:${computed.cX}:${computed.cY},scale=${computed.outW}:${computed.outH}:flags=bicubic,setsar=1,fps=30,format=yuv420p[vout]`,
  );
  if (hasAudio) clipParts.push("[ac]aresample=48000[aout]");
  return {
    graph: clipParts.join(";"),
    computed,
  };
}

function friendlyFFmpegError() {
  const interesting = state.ffmpegLogs
    .filter((line) =>
      /error|invalid|failed|unknown encoder|not supported|memory|killed/i.test(line),
    )
    .slice(-4);
  const last = state.ffmpegLogs.slice(-4);
  return [...interesting, ...last].filter(Boolean).slice(0, 5).join(" ") ||
    "The renderer returned an error.";
}

async function exportVideo() {
  if (state.exporting) return;
  if (!requireAccess()) return;
  if (!state.source || !state.clips.length) {
    showToast("Add at least one clip before exporting.", "error");
    return;
  }
  const total = totalOutputDuration();
  if (total < 0.2) {
    showToast("The edit is too short to export.", "error");
    return;
  }
  if (total > 30 * 60) {
    const proceed = window.confirm(
      "This edit is over 30 minutes long. Browser rendering can take a long time and use a lot of memory. Continue?",
    );
    if (!proceed) return;
  }

  pausePreview();
  clearExportError();
  clearExportResult();
  state.exporting = true;
  state.ffmpegLogs = [];
  $("#exportResult").hidden = true;
  setExportProgress("Starting the editing engine…", 1, "load");
  renderSummary();

  const outputName = `clipkaro-${Date.now()}.mp4`;
  let wroteOutput = false;

  try {
    const ffmpeg = await getFFmpeg();
    setExportProgress("Reading your video into the editor…", 4, "load");

    const extension = extensionFor(state.source.name, state.source.blob.type);
    const inputName = `input-${state.source.token}.${extension}`;
    if (
      state.ffmpegInputName &&
      state.ffmpegInputName !== inputName &&
      state.ffmpegInputToken !== state.source.token
    ) {
      try {
        await ffmpeg.deleteFile(state.ffmpegInputName);
      } catch {
        // File may already be gone.
      }
    }
    if (
      state.ffmpegInputName !== inputName ||
      state.ffmpegInputToken !== state.source.token
    ) {
      const buffer = new Uint8Array(await state.source.blob.arrayBuffer());
      await ffmpeg.writeFile(inputName, buffer);
      state.ffmpegInputName = inputName;
      state.ffmpegInputToken = state.source.token;
    }

    setExportProgress("Checking the source audio…", 6, "probe");
    state.ffmpegLogs = [];
    await ffmpeg.exec(["-hide_banner", "-i", inputName]);
    const hasAudio = state.ffmpegLogs.some((line) =>
      /Stream #\d+:\d+.*Audio:/.test(line),
    );

    setExportProgress("Preparing the cut…", 8, "render");
    state.ffmpegLogs = [];
    const { graph, computed } = filterGraphForExport(hasAudio);
    const args = [
      "-y",
      "-i",
      inputName,
      "-filter_complex",
      graph,
      "-map",
      "[vout]",
      ...(hasAudio
        ? ["-map", "[aout]", "-c:a", "aac", "-b:a", "160k"]
        : []),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "23",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      outputName,
    ];

    setExportProgress("Rendering your clip…", 9, "render");
    const code = await ffmpeg.exec(args);
    if (code !== 0) {
      throw new Error(`FFmpeg exited with code ${code}. ${friendlyFFmpegError()}`);
    }
    wroteOutput = true;
    setExportProgress("Finalising MP4…", 99, "render");
    const data = await ffmpeg.readFile(outputName);
    const blob = new Blob([data], { type: "video/mp4" });
    if (!blob.size) throw new Error("The exported file was empty.");

    const url = URL.createObjectURL(blob);
    state.exportResultUrl = url;
    const project = ($("#projectName").textContent || "clipkaro")
      .replace(/[^a-z0-9]+/gi, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .toLowerCase();
    state.exportResultName = sanitizeFilename(
      `${project || "clipkaro"}-${computed.outW}x${computed.outH}.mp4`,
      "clipkaro-export.mp4",
    );
    const link = $("#downloadExportBtn");
    link.href = url;
    link.download = state.exportResultName;
    $("#exportResultMeta").textContent = `${computed.outW}×${computed.outH} · ${fmtBytes(blob.size)} · ${fmtShort(total)}`;
    $("#exportResult").hidden = false;
    setExportProgress("Done", 100, "render");
    hideExportProgress();
    showToast("Export ready. Save it to your device.");
  } catch (error) {
    console.error("[clipkaro] Export failed:", error, state.ffmpegLogs);
    hideExportProgress();
    exportError(
      error.message.includes("FFmpeg exited")
        ? error.message
        : `${error.message || "Export failed."} Try a shorter clip or a 720p export.`,
    );
  } finally {
    if (wroteOutput && state.ffmpeg) {
      try {
        await state.ffmpeg.deleteFile(outputName);
      } catch {
        // Ignore cleanup issues.
      }
    }
    state.exporting = false;
    state.exportPhase = "";
    renderSummary();
    if ($("#exportResult").hidden === false) hideExportProgress();
  }
}

/* ---------------- Reset ---------------- */

function resetEditor() {
  pausePreview();
  if (state.source?.objectUrl) URL.revokeObjectURL(state.source.objectUrl);
  state.source = null;
  state.clips = [];
  state.selectedClipId = null;
  state.playing = false;
  state.aspect = "original";
  state.focus = { x: 0.5, y: 0.5 };
  state.quality = 1080;
  state.previewMuted = false;
  const video = $("#previewVideo");
  video.pause();
  video.removeAttribute("src");
  video.load();
  clearExportResult();
  clearExportError();
  hideExportProgress();
  $("#projectName").textContent = "Untitled project";
  $("#sourceMeta").textContent = "—";
  $("#exportSummary").textContent = "Add clips to export";
  $("#exportTotal").textContent = "0:00";
  $("#clipCount").textContent = "0";
  $("#clipList").textContent = "";
  $("#clipList").append(
    el("div", "clip-empty", "Add a clip to start building your edit."),
  );
  $("#timelineTracks").textContent = "";
  $("#timelineRuler").textContent = "";
  $("#timelinePlayhead").style.left = "0%";
  $("#timelineScrub").value = "0";
  $("#timelineScrub").max = "100";
  $("#timecode").textContent = "00:00.0 / 00:00.0";
  $("#clipSummary").textContent = "No clips yet";
  $("#timelineDuration").textContent = "00:00";
  $("#exportBtn").disabled = true;
  $("#exportBtn span").textContent = "Export clip";
  renderEditorVisibility();
}

function resetEverything() {
  resetEditor();
  resetImportResult();
  state.import.failedUrl = "";
  hideImportProgress();
  $("#importError").hidden = true;
  $("#importProgress").hidden = true;
  $("#importResult").hidden = true;
  $("#videoUrl").value = "";
  $("#quickUrl").value = "";
  $("#quickError").hidden = true;
  terminateFFmpeg();
}

/* ---------------- Static events ---------------- */

function bindEvents() {
  $("#footerYear").textContent = String(new Date().getFullYear());
  const scrolled = () => {
    $("#siteNav").classList.toggle("scrolled", window.scrollY > 8);
  };
  window.addEventListener("scroll", scrolled, { passive: true });
  scrolled();

  $("#navBurger").addEventListener("click", () => {
    const links = $(".nav-links");
    const open = links.classList.toggle("open");
    $("#navBurger").setAttribute("aria-expanded", open ? "true" : "false");
  });
  $$(".nav-links a, .nav-links [data-open-auth]").forEach((link) =>
    link.addEventListener("click", () => {
      $(".nav-links").classList.remove("open");
      $("#navBurger").setAttribute("aria-expanded", "false");
    }),
  );

  $$("[data-open-auth]").forEach((button) =>
    button.addEventListener("click", () => openAuth(button.dataset.openAuth)),
  );

  $("#authForm").addEventListener("submit", handleAuthSubmit);
  $("#passwordToggle").addEventListener("click", () => {
    const input = $("#authPassword");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    $("#passwordToggle").textContent = show ? "Hide" : "Show";
  });
  document.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-auth-tab]");
    if (tab) {
      event.preventDefault();
      setAuthMode(tab.dataset.authTab);
      return;
    }
    const close = event.target.closest("[data-close-dialog]");
    if (close) {
      const dialog = close.closest("dialog");
      if (dialog) closeDialog(dialog);
    }
  });

  $$("dialog").forEach((dialog) => {
    dialog.addEventListener("close", syncBodyScroll);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  });
  $("#authDialog").addEventListener("close", () => {
    $("#authError").hidden = true;
  });

  $$("[data-app-tab]").forEach((tab) =>
    tab.addEventListener("click", () => switchTab(tab.dataset.appTab)),
  );
  $("[data-app-home]")?.addEventListener("click", (event) => {
    event.preventDefault();
    switchTab("editor");
    renderEditorVisibility();
  });

  $("#planChip").addEventListener("click", openBilling);
  $("#adminChip").addEventListener("click", openAdmin);
  $("#logoutBtn").addEventListener("click", logout);
  $("#billingPayBtn").addEventListener("click", () => {
    const url = state.config.paymentUrl;
    if (url) window.open(url, "_blank", "noopener");
  });

  $("#redeemBtn").addEventListener("click", redeemCode);
  $("#redeemInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      redeemCode();
    }
  });

  $("#generateCodesBtn").addEventListener("click", generateCodes);
  $("#grantBtn").addEventListener("click", grantDays);
  $("#refreshAdminBtn").addEventListener("click", loadAdminOverview);

  $$("[data-import-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      setImportTab(button.dataset.importTab);
      if (button.dataset.importTab === "upload") {
        setTimeout(() => $("#uploadDropzone")?.focus({ preventScroll: true }), 50);
      }
    });
  });

  $("#fetchUrlBtn").addEventListener("click", () =>
    fetchVideoFromUrl($("#videoUrl").value),
  );
  $("#videoUrl").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      fetchVideoFromUrl($("#videoUrl").value);
    }
  });
  $("#cancelFetchBtn").addEventListener("click", cancelFetch);
  $("#openOriginalBtn").addEventListener("click", () => {
    if (state.import.failedUrl) {
      window.open(state.import.failedUrl, "_blank", "noopener,noreferrer");
    }
  });
  $("#downloadFetchedBtn").addEventListener("click", () => {
    if (!state.import.result) return;
    triggerDownload(state.import.result.objectUrl, state.import.result.name);
    showToast("Download started.");
  });
  $("#editFetchedBtn").addEventListener("click", editFetchedVideo);

  const uploadDropzone = $("#uploadDropzone");
  uploadDropzone.addEventListener("click", () => $("#uploadInput").click());
  uploadDropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      $("#uploadInput").click();
    }
  });
  uploadDropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    uploadDropzone.classList.add("drag");
  });
  uploadDropzone.addEventListener("dragleave", () =>
    uploadDropzone.classList.remove("drag"),
  );
  uploadDropzone.addEventListener("drop", (event) =>
    handleDrop(event, uploadDropzone),
  );

  $("#uploadInput").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) {
      await handleUserFile(file);
      switchTab("editor");
    }
  });
  $("#emptyFileInput").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) await handleUserFile(file);
  });
  $("#quickFileInput").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    closeDialog($("#linkDialog"));
    if (file) await handleUserFile(file);
  });
  $("#emptyUploadBtn").addEventListener("click", () => $("#emptyFileInput").click());
  $("#emptyLinkBtn").addEventListener("click", openLinkDialog);
  $("#changeVideoBtn").addEventListener("click", openLinkDialog);
  $("#quickUrl")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      quickFetch();
    }
  });
  $("#quickFetchBtn").addEventListener("click", quickFetch);
  $("#quickUploadBtn").addEventListener("click", () => $("#quickFileInput").click());
  $("#linkDialog").addEventListener("close", () => {
    $("#quickError").hidden = true;
  });

  $("#newProjectBtn").addEventListener("click", () => {
    if (
      state.source &&
      !window.confirm("Start a new project? Current edits will be cleared.")
    ) {
      return;
    }
    resetEditor();
    switchTab("editor");
    showToast("New project. Add a video to begin.");
  });

  $("#addClipBtn").addEventListener("click", addClip);
  $("#splitClipBtn").addEventListener("click", splitClip);
  $("#deleteClipBtn").addEventListener("click", deleteSelectedClip);
  $("#moveClipUp").addEventListener("click", () => moveSelectedClip(-1));
  $("#moveClipDown").addEventListener("click", () => moveSelectedClip(1));
  $("#selectAllBtn").addEventListener("click", makeFullClip);
  $("#clipList").addEventListener("click", selectClipFromEvent);
  $("#timelineTracks").addEventListener("click", (event) => {
    const bar = event.target.closest(".timeline-clip");
    if (bar) {
      event.stopPropagation();
      selectClipFromEvent(event);
      return;
    }
    const tracks = $("#timelineTracks");
    const rect = tracks.getBoundingClientRect();
    if (!rect.width || !state.source) return;
    const fraction = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    seekPreview(fraction * state.source.duration);
  });
  $("#timelineRuler").addEventListener("click", (event) => {
    if (!state.source) return;
    const rect = $("#timeline").getBoundingClientRect();
    const fraction = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    seekPreview(fraction * state.source.duration);
  });
  $("#timelineScrub").addEventListener("input", (event) => {
    if (!state.source) return;
    seekPreview(Number(event.target.value));
  });
  $("#timelineScrub").addEventListener("change", () => {
    const clip = clipAt($("#previewVideo").currentTime);
    if (clip) setSelectedClip(clip.id, { render: true });
  });

  $("#inRange").addEventListener("input", (event) =>
    setTrim("in", event.target.value),
  );
  $("#outRange").addEventListener("input", (event) =>
    setTrim("out", event.target.value),
  );
  $$("[data-nudge]").forEach((button) =>
    button.addEventListener("click", () =>
      nudgeTrim(button.dataset.nudge, Number(button.dataset.amount)),
    ),
  );
  $$("[data-set-point]").forEach((button) =>
    button.addEventListener("click", () =>
      setTrimToPlayhead(button.dataset.setPoint),
    ),
  );
  $("#speedSeg").addEventListener("click", (event) => {
    const button = event.target.closest("[data-speed]");
    const clip = selectedClip();
    if (!button || !clip) return;
    updateClip(clip.id, { speed: Number(button.dataset.speed) });
    renderSettings();
    renderSummary();
    syncTrimVisuals(clip);
    applyClipAudio(clip);
  });
  $("#clipMuteBtn").addEventListener("click", () => {
    const clip = selectedClip();
    if (!clip) return;
    updateClip(clip.id, { muted: !clip.muted });
    renderSettings();
    renderClipList();
    renderTimeline();
    renderSummary();
    applyClipAudio(clip);
  });

  $("#ratioGrid").addEventListener("click", (event) => {
    const button = event.target.closest("[data-ratio]");
    if (!button) return;
    state.aspect = button.dataset.ratio;
    renderFrame();
    renderSummary();
  });
  $("#focusGrid").addEventListener("click", (event) => {
    const button = event.target.closest("[data-fx]");
    if (!button) return;
    state.focus = {
      x: Number(button.dataset.fx),
      y: Number(button.dataset.fy),
    };
    renderFrame();
  });
  $("#qualitySelect").addEventListener("change", (event) => {
    state.quality = Number(event.target.value) || 1080;
    renderFrame();
    renderSummary();
  });

  $("#playBtn").addEventListener("click", togglePlay);
  $("#skipBackBtn").addEventListener("click", () => {
    const video = $("#previewVideo");
    seekPreview(video.currentTime - 1);
  });
  $("#skipFwdBtn").addEventListener("click", () => {
    const video = $("#previewVideo");
    seekPreview(video.currentTime + 1);
  });
  $("#previewMuteBtn").addEventListener("click", () => {
    state.previewMuted = !state.previewMuted;
    updatePreviewMuteIcon();
    applyClipAudio(clipAt($("#previewVideo").currentTime) || selectedClip());
  });
  $("#previewFullscreenBtn").addEventListener("click", async () => {
    const frame = $("#previewFrame");
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await frame.requestFullscreen();
    } catch {
      showToast("Fullscreen isn't available in this browser.", "error");
    }
  });

  $("#exportBtn").addEventListener("click", exportVideo);

  const preview = $("#previewVideo");
  preview.addEventListener("timeupdate", handleTimeUpdate);
  preview.addEventListener("play", () => {
    state.playing = true;
    updatePlayIcon();
  });
  preview.addEventListener("pause", () => {
    state.playing = false;
    updatePlayIcon();
  });
  preview.addEventListener("loadedmetadata", () => {
    updateTimecode();
    updatePlayheadUI();
  });
  preview.addEventListener("error", () => {
    if (state.source) showToast("This video couldn't be decoded by the browser.", "error");
  });

  document.addEventListener("keydown", (event) => {
    const active = document.activeElement;
    const typing =
      active &&
      (["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName) ||
        active.isContentEditable);
    const dialogOpen = $$("dialog").some((dialog) => dialog.open);
    if (dialogOpen || typing) return;
    if (!$("#appView") || $("#appView").hidden || state.view !== "editor") return;
    if (event.metaKey || event.ctrlKey) {
      if (event.key === "Enter") {
        event.preventDefault();
        exportVideo();
      }
      return;
    }
    if (event.key === " ") {
      event.preventDefault();
      togglePlay();
    } else if (event.key.toLowerCase() === "s") {
      event.preventDefault();
      splitClip();
    } else if (event.key.toLowerCase() === "i") {
      event.preventDefault();
      setTrimToPlayhead("in");
    } else if (event.key.toLowerCase() === "o") {
      event.preventDefault();
      setTrimToPlayhead("out");
    } else if (event.key === "Delete" || event.key === "Backspace") {
      if (selectedClip()) {
        event.preventDefault();
        deleteSelectedClip();
      }
    }
  });

  $$(".nav-links a, .footer-links a").forEach((link) => {
    link.addEventListener("click", () => {
      if (link.getAttribute("href") === "/") window.scrollTo({ top: 0 });
    });
  });

  $("#appView").addEventListener("dragover", (event) => {
    if (!state.source && event.dataTransfer?.types?.includes("Files")) {
      event.preventDefault();
    }
  });
  $("#appView").addEventListener("drop", (event) => {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    handleUserFile(event.dataTransfer.files[0]);
  });
}

async function quickFetch() {
  const value = $("#quickUrl").value.trim();
  if (!value) {
    $("#quickError").textContent = "Paste a video link first.";
    $("#quickError").hidden = false;
    return;
  }
  closeDialog($("#linkDialog"));
  switchTab("download");
  $("#videoUrl").value = value;
  await fetchVideoFromUrl(value, { autoEdit: true });
}

function syncSupportLinks() {
  const email = state.config.supportEmail || "";
  const footer = $("#footerSupportLink");
  if (footer) {
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    footer.hidden = !valid;
    if (valid) footer.href = `mailto:${email}`;
  }
  const price = $("#landingPrice");
  if (price) price.textContent = String(state.config.priceInr || 100);
}

async function boot() {
  bindEvents();
  setAuthMode("login");
  setImportTab("link");
  try {
    const [configResult, meResult] = await Promise.all([
      api("/config").catch(() => null),
      fetch("/api/me", { credentials: "same-origin" }).catch(() => null),
    ]);
    if (configResult) state.config = { ...DEFAULTS, ...configResult };
    syncSupportLinks();
    if (meResult?.ok) {
      const data = await meResult.json().catch(() => null);
      if (data?.user) {
        enterApp(data.user);
      } else {
        showLanding();
      }
    } else {
      showLanding();
    }
    renderBilling();
  } catch (error) {
    console.error("[clipkaro] Boot error:", error);
    showLanding();
  } finally {
    $("#loadingScreen").classList.add("done");
    setTimeout(() => $("#loadingScreen").remove(), 350);
  }
}

boot();
