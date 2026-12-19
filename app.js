"use strict";
const API = (window.PORTAL_CONFIG && window.PORTAL_CONFIG.apiBase) || "";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const COLORS = { danny: "#0d99ff", theia: "#7c6cff", elektronik: "#14ae5c",
  "claude-code": "#e07b39", codex: "#f24822" };
const STATUSES = [["todo", "К работе"], ["in_progress", "В работе"],
  ["review", "На проверке"], ["blocked", "Заблокирована"], ["done", "Готово"]];
const NOTE_KINDS = { context: "Контекст", instruction: "Инструкция",
  decision: "Решение", handoff: "Handoff", note: "Заметка" };

/* Saved login: localStorage on this device only, survives browser close.
   Old sessionStorage value is migrated once. Logout clears both and
   revokes the session on the backend. */
function loadSavedKey() {
  try {
    let v = localStorage.getItem("portal_key") || "";
    if (!v) {
      v = sessionStorage.getItem("portal_key") || "";
      if (v) localStorage.setItem("portal_key", v);
    }
    sessionStorage.removeItem("portal_key");
    return v;
  } catch (e) { return ""; }
}
function saveKey(v) {
  try { localStorage.setItem("portal_key", v); } catch (e) {}
  try { sessionStorage.removeItem("portal_key"); } catch (e) {}
}
function clearSavedKey() {
  try { localStorage.removeItem("portal_key"); } catch (e) {}
  try { sessionStorage.removeItem("portal_key"); } catch (e) {}
}
let key = loadSavedKey();
let keyRestored = !!key;
let me = null, agents = [], projects = [], currentProject = null;
let tasks = [], notes = [], selectedTask = null, pollTimer = null;
let screen = "home";
let inviteToken = new URLSearchParams(location.search).get("invite") || "";
let agentClaimToken = new URLSearchParams(location.search).get("agent_claim") || "";
let oauthTransaction = new URLSearchParams(location.search).get("oauth") || "";
if (inviteToken || agentClaimToken || oauthTransaction) {
  /* One-time tokens live in memory only: out of the address bar, history
     and any referrer before anything else loads. */
  try { history.replaceState(null, "", location.pathname); } catch (e) {}
}
const CLAIMABLE_AGENT_IDS = ["elektronik", "claude-code", "codex"];
const isGuest = () => !!(me && me.is_guest);
const isAccount = () => !!(me && me.is_account);
const isOwner = () => !!(me && me.is_owner);
const isGlobalAdmin = () => !!(me && me.is_global_admin);
function savedLoginName() {
  try { return localStorage.getItem("portal_login") || ""; } catch (e) { return ""; }
}
function saveLoginName(v) {
  try { localStorage.setItem("portal_login", v || ""); } catch (e) {}
}
const canWrite = () => !!(currentProject && currentProject.my_role !== "read");
const ROLE_LABELS = { read: "Только смотреть", write: "Взаимодействовать",
  admin: "Админ проекта" };
const ROLE_HELP = {
  read: "видит доску, задачи, заметки и файлы, ничего не меняет",
  write: "работает с контентом: задачи, заметки, стикеры, файлы",
  admin: "управляет участниками и ссылками именно этого проекта",
};
const roleOptions = (selected) => ["read", "write", "admin"].map((r) =>
  `<option value="${r}" ${r === selected ? "selected" : ""}>${ROLE_LABELS[r]}</option>`).join("");
let availableAgents = [], membersSignature = "", pendingInviteLink = "";

/* ---------- board canvas state ---------- */
const STATUS_COLORS = { todo: "#8d84a8", in_progress: "#ffb224",
  review: "#2f9bff", blocked: "#f2604c", done: "#2fbf71" };
const KIND_COLORS = { context: "#c9c2ff", instruction: "#a8d4ff",
  decision: "#9fe8c0", handoff: "#ffd27a", note: "#f6d98a" };
const STICKER_COLORS = ["#f6d98a", "#f2b8c6", "#a8d4ff", "#9fe8c0",
  "#c9c2ff", "#ffc79a", "#f4f1fa", "#7c6cff"];
const CARD_SIZES = { task: [248, 178], note: [248, 234], file: [224, 242],
  folder: [460, 340], text: [228, 178] };
const TYPE_LABELS = { task: "Задача", note: "Заметка", file: "Файл",
  folder: "Папка", text: "Текст" };
let boardItems = [], boardViewMode = "canvas";
let view = { x: 0, y: 0, k: 1 }, needFit = true;
let knownBoardIds = null, highlightUntil = new Map();
let draggingItemId = null, selectedBoardItemId = null;
let pinnedOpen = false;
/* Compact project chrome preferences, remembered on this device. */
const loadUiPref = (name) => {
  try { return localStorage.getItem(name) === "1"; } catch (e) { return false; }
};
const saveUiPref = (name, value) => {
  try { localStorage.setItem(name, value ? "1" : "0"); } catch (e) {}
};
let projHeadCollapsed = loadUiPref("portal_proj_head_collapsed");
let activityHidden = loadUiPref("portal_activity_hidden");
function applyProjectChrome() {
  document.body.classList.toggle("proj-head-collapsed", projHeadCollapsed);
  document.body.classList.toggle("activity-hidden", activityHidden);
  const headBtn = $("toggle-proj-head");
  if (headBtn) {
    headBtn.setAttribute("aria-expanded", String(!projHeadCollapsed));
    headBtn.title = projHeadCollapsed
      ? "Развернуть шапку над канвасом" : "Свернуть шапку над канвасом";
    const ico = headBtn.querySelector(".proj-tool-ico");
    if (ico) ico.textContent = projHeadCollapsed ? "▾" : "▴";
    headBtn.classList.toggle("is-off", projHeadCollapsed);
  }
  const actBtn = $("toggle-activity");
  if (actBtn) {
    actBtn.setAttribute("aria-expanded", String(!activityHidden));
    actBtn.title = activityHidden
      ? "Показать активность справа" : "Скрыть активность справа";
    actBtn.classList.toggle("is-off", activityHidden);
  }
  const extra = $("proj-head-extra");
  if (extra) extra.classList.toggle("hidden", projHeadCollapsed);
  requestAnimationFrame(() => { if (typeof applyView === "function") applyView(); });
}
const boardItemById = (id) => boardItems.find((i) => String(i.id) === String(id));
const onBoard = (type, refId) => boardItems.find((i) =>
  i.type === type && String(i.ref_id) === String(refId));
const safeColor = (c, fallback) =>
  /^#[0-9a-f]{6}$/i.test(c || "") ? c : (fallback || null);
function fmtSize(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
  return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
}
function miniAvatar(id, name) {
  const label = name || agentName(id) || "?";
  let color = COLORS[id];
  if (!color) {
    let h = 0; const s = String(id || label);
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    color = `hsl(${h} 55% 45%)`;
  }
  return `<span class="mini-avatar" style="background:${color}" title="${esc(label)}">${
    esc(label.slice(0, 1).toUpperCase())}</span>`;
}
function authorChip(item, dark) {
  const name = item.created_by_name || agentName(item.created_by);
  return `<span class="author-chip${dark ? " on-sticker" : ""}">${
    miniAvatar(item.created_by, name)}<span class="author-name">${esc(name)}</span></span>`;
}

async function api(path, opts = {}) {
  const r = await fetch(API + path, {
    method: opts.method || "GET",
    headers: { "X-Portal-Key": key,
      ...(opts.body && !(opts.body instanceof FormData)
        ? { "Content-Type": "application/json" } : {}) },
    body: opts.body instanceof FormData ? opts.body
      : opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!r.ok) {
    let msg = r.status;
    try { msg = (await r.json()).error || msg; } catch (e) {}
    const err = new Error(msg); err.status = r.status;
    throw err;
  }
  return r.json();
}
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.classList.remove("hidden");
  setTimeout(() => t.classList.add("hidden"), 3200);
}
function avatar(a, size) {
  const name = a.name || a.id || "?";
  let color = COLORS[a.id];
  if (!color) {
    let h = 0; const seed = String(a.id || name);
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
    color = `hsl(${h} 55% 45%)`;
  }
  return `<div class="avatar" title="${esc(name)}${a.online ? " онлайн" : " офлайн"}${
    a.current_task ? ": " + esc(a.current_task.title) : ""}"
    style="background:${color}${size ? `;width:${size}px;height:${size}px` : ""}">
    ${esc(name.slice(0, 1).toUpperCase())}<span class="on ${a.online ? "yes" : ""}"></span></div>`;
}
function when(iso) {
  if (!iso) return "";
  const d = new Date(iso), mins = Math.round((Date.now() - d) / 60000);
  if (mins < 1) return "только что";
  if (mins < 60) return mins + " мин назад";
  if (mins < 1440) return Math.round(mins / 60) + " ч назад";
  return d.toLocaleDateString("ru-RU");
}
const agentName = (id) => {
  const pool = [...agents, ...((currentProject && currentProject.members) || [])];
  return (pool.find((a) => a.id === id) || {}).name || id || "-";
};
const WAKE_LABELS = {
  pending: "пробуждение в очереди", delivered: "агент получил пробуждение",
  claimed: "агент взял задачу", done: "пробуждение закрыто",
  failed: "пробуждение не удалось", expired: "пробуждение истекло",
};
const WAKE_KIND_LABELS = { delegate: "делегировано", mention: "упоминание",
  review: "на review", review_result: "итог review", assign: "назначение" };
const delegationLine = (t) => {
  if (!t) return "";
  const bits = [];
  if (t.delegated_from) bits.push(`↪ ${agentName(t.delegated_from)} → ${agentName(t.assignee_id)}`);
  if (t.delegation_chain && t.delegation_chain.length > 1)
    bits.push("цепочка: " + t.delegation_chain.map(agentName).join(" → "));
  if (t.review_reviewer_id && t.status === "review")
    bits.push(`review: ${agentName(t.review_requested_by)} → ${agentName(t.review_reviewer_id)}`);
  if (t.due_at) bits.push("срок " + new Date(t.due_at).toLocaleDateString("ru-RU"));
  return bits.length ? `<div class="delegation-line">${esc(bits.join(" · "))}</div>` : "";
};
const wakeBadge = (t) => t && t.wake_status
  ? `<span class="wake-pill wake-${esc(t.wake_status)}" title="Статус пробуждения исполнителя">${esc(WAKE_LABELS[t.wake_status] || t.wake_status)}</span>`
  : "";
function assignableMembers() {
  if (!currentProject) return [];
  return (currentProject.members || []).filter((m) => m.role !== "read");
}
function fillAssigneeSelect(el, selected) {
  if (!el) return;
  const cur = selected !== undefined ? selected : el.value;
  el.innerHTML = '<option value="">Без исполнителя</option>' +
    assignableMembers().map((m) =>
      `<option value="${esc(m.id)}">${esc(m.name)}${m.online ? " · онлайн" : m.last_seen_at ? " · был " + when(m.last_seen_at) : ""}</option>`).join("");
  el.value = cur || "";
  el.disabled = !canWrite();
}

const ACCOUNT_ERRORS = {
  invalid_login_or_password: "Неверное имя пользователя или пароль.",
  login_taken: "Это имя пользователя уже занято. Придумай другое.",
  login_invalid: "Логин: 3-32 символа, латиница, цифры, точка, дефис и подчёркивание, начинается с буквы или цифры.",
  password_too_short: "Пароль должен быть минимум 8 символов.",
  user_not_found: "Пользователя с таким логином нет. Проверь логин или отправь человеку ссылку-приглашение.",
};
const INVITE_ERRORS = {
  invite_not_found: "Ссылка не найдена. Проверь, что скопировал её целиком.",
  invite_revoked: "Эта ссылка отозвана владельцем проекта.",
  invite_expired: "Срок этой ссылки истёк. Попроси новую.",
  invite_exhausted: "Этой ссылкой уже воспользовались максимальное число раз.",
  "nick must be 2 to 32 characters": "Ник должен быть от 2 до 32 символов.",
};
let invitePreview = null;
function showSavedNotice(prefix) {
  const note = $(prefix + "-saved-note");
  const btn = $(prefix + "-continue-saved");
  if (!note || !btn) return;
  const has = !!key;
  note.classList.toggle("hidden", !has);
  btn.classList.toggle("hidden", !has);
}
async function showInviteLogin() {
  $("app").classList.add("hidden");
  $("login").classList.add("hidden");
  $("agent-claim-login").classList.add("hidden");
  $("oauth-login").classList.add("hidden");
  $("invite-login").classList.remove("hidden");
  $("invite-error").textContent = "";
  showSavedNotice("invite");
  $("invite-join-btn").disabled = true;
  try {
    const resp = await fetch(API + "/invites/" + encodeURIComponent(inviteToken) + "/preview");
    invitePreview = await resp.json().catch(() => ({}));
    if (!resp.ok || !invitePreview.valid) {
      $("invite-summary").textContent = "Ссылка не работает.";
      $("invite-role").textContent = "";
      $("invite-error").textContent =
        INVITE_ERRORS[invitePreview.error] || "Ссылка недействительна.";
      return;
    }
    $("invite-summary").innerHTML =
      `<b>${esc(invitePreview.invited_by)}</b> приглашает тебя в проект ` +
      `<b>«${esc(invitePreview.project_name)}»</b>.`;
    $("invite-role").innerHTML = invitePreview.role === "admin"
      ? "<b>Роль: админ проекта.</b> Сможешь работать с контентом, приглашать людей по ссылкам и менять роли участников именно этого проекта. Чужие проекты останутся закрыты."
      : invitePreview.role === "write"
      ? "<b>Роль: взаимодействовать.</b> Сможешь создавать задачи, заметки и стикеры, комментировать, двигать карточки и загружать файлы."
      : "<b>Роль: только смотреть.</b> Сможешь видеть доску, задачи, заметки и файлы и скачивать файлы.";
    $("invite-join-btn").disabled = false;
    if (window.matchMedia("(pointer:fine)").matches) $("invite-nick").focus();
  } catch (e) {
    $("invite-summary").textContent = "Не получилось проверить ссылку.";
    $("invite-error").textContent = "Сервер недоступен, попробуй чуть позже.";
  }
}
$("invite-normal-login").onclick = () => {
  inviteToken = "";
  history.replaceState(null, "", location.pathname);
  $("invite-login").classList.add("hidden");
  if (key) boot(); else showLogin();
};
$("invite-continue-saved").onclick = () => {
  inviteToken = "";
  history.replaceState(null, "", location.pathname);
  $("invite-login").classList.add("hidden");
  boot();
};
let inviteMode = "account";
function setInviteMode(mode) {
  inviteMode = mode;
  $("invite-mode-account").classList.toggle("active", mode === "account");
  $("invite-mode-guest").classList.toggle("active", mode === "guest");
  $("invite-account-fields").classList.toggle("hidden", mode !== "account");
  $("invite-mode-help").textContent = mode === "account"
    ? "Аккаунт: имя и пароль один раз, дальше портал открывается сам, и тебя можно добавлять в другие проекты по логину."
    : "Гость по нику: быстрый вход только в этот проект. Очистишь браузер, вход потеряется, нужна будет новая ссылка.";
  $("invite-join-btn").textContent = mode === "account"
    ? "Создать аккаунт и войти" : "Войти гостем в проект";
}
$("invite-mode-account").onclick = () => setInviteMode("account");
$("invite-mode-guest").onclick = () => setInviteMode("guest");
$("invite-join-btn").onclick = async () => {
  const nick = $("invite-nick").value.trim();
  if (nick.length < 2) {
    $("invite-error").textContent = INVITE_ERRORS["nick must be 2 to 32 characters"];
    return;
  }
  const login = $("invite-login-name").value.trim().toLowerCase();
  const password = $("invite-password").value;
  if (inviteMode === "account") {
    if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(login)) {
      $("invite-error").textContent = ACCOUNT_ERRORS.login_invalid; return;
    }
    if (password.length < 8) {
      $("invite-error").textContent = ACCOUNT_ERRORS.password_too_short; return;
    }
  }
  $("invite-join-btn").disabled = true;
  $("invite-error").textContent = "";
  try {
    const path = inviteMode === "account" ? "/register" : "/join";
    const payload = inviteMode === "account"
      ? { login, password, nick } : { nick };
    const resp = await fetch(API + "/invites/" + encodeURIComponent(inviteToken) + path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const r = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(r.error || resp.status);
    key = r.session_token; keyRestored = false;
    saveKey(key);
    if (inviteMode === "account") saveLoginName(login);
    inviteToken = "";
    history.replaceState(null, "", location.pathname);
    $("invite-login").classList.add("hidden");
    await boot();
    if (r.project_id) await openProject(r.project_id);
  } catch (e) {
    $("invite-error").textContent = ACCOUNT_ERRORS[e.message] ||
      INVITE_ERRORS[e.message] || ("Не получилось войти: " + e.message);
    $("invite-join-btn").disabled = false;
  }
};
["invite-nick", "invite-login-name", "invite-password"].forEach((id) =>
  $(id).addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("invite-join-btn").click();
  }));


const AGENT_CLAIM_ERRORS = {
  agent_claim_not_found: "Ссылка не найдена. Проверь, что скопировал её целиком.",
  agent_claim_revoked: "Эта ссылка отозвана Danny. Попроси новую.",
  agent_claim_used: "Этой ссылкой уже воспользовались, ключ второй раз не показывается. Если ключ не сохранили, попроси Danny новую ссылку.",
  agent_claim_expired: "Срок этой ссылки истёк. Попроси Danny новую.",
};
let agentClaimPreview = null;
async function copyTextFrom(input, doneMessage) {
  try {
    await navigator.clipboard.writeText(input.value);
  } catch (e) {
    input.focus(); input.select();
    document.execCommand("copy");
  }
  toast(doneMessage);
}
async function showAgentClaimLogin() {
  $("app").classList.add("hidden");
  $("login").classList.add("hidden");
  $("invite-login").classList.add("hidden");
  $("agent-claim-login").classList.remove("hidden");
  $("agent-claim-error").textContent = "";
  showSavedNotice("agent-claim");
  $("agent-claim-show-btn").disabled = true;
  $("agent-claim-result").classList.add("hidden");
  try {
    const resp = await fetch(API + "/agent-claims/" +
      encodeURIComponent(agentClaimToken) + "/preview");
    agentClaimPreview = await resp.json().catch(() => ({}));
    if (!resp.ok || !agentClaimPreview.valid) {
      $("agent-claim-title").textContent = "Ссылка не работает";
      $("agent-claim-summary").textContent =
        AGENT_CLAIM_ERRORS[agentClaimPreview.error] || "Ссылка недействительна.";
      $("agent-claim-warning").textContent = "";
      return;
    }
    $("agent-claim-title").textContent =
      "Подключение агента " + agentClaimPreview.agent_name;
    $("agent-claim-summary").innerHTML =
      `Это одноразовое подключение агента <b>${esc(agentClaimPreview.agent_name)}</b> ` +
      `к Кластерному порталу Danny. Ссылка действует до ` +
      `${esc(new Date(agentClaimPreview.expires_at).toLocaleString("ru-RU"))}.`;
    $("agent-claim-warning").innerHTML =
      "<b>Ключ покажется только один раз.</b> Сразу сохрани его в Secure Vault " +
      "владельца агента. Не пересылай эту ссылку после использования и не вставляй ключ в чаты, задачи или файлы.";
    $("agent-claim-show-btn").disabled = false;
  } catch (e) {
    $("agent-claim-summary").textContent = "Не получилось проверить ссылку.";
    $("agent-claim-error").textContent = "Сервер недоступен, попробуй чуть позже.";
  }
}
$("agent-claim-normal-login").onclick = () => {
  agentClaimToken = "";
  history.replaceState(null, "", location.pathname);
  $("agent-claim-login").classList.add("hidden");
  if (key) boot(); else showLogin();
};
$("agent-claim-continue-saved").onclick = () => {
  agentClaimToken = "";
  history.replaceState(null, "", location.pathname);
  $("agent-claim-login").classList.add("hidden");
  boot();
};
$("agent-claim-show-btn").onclick = async () => {
  if (!agentClaimToken) return;
  $("agent-claim-show-btn").disabled = true;
  $("agent-claim-error").textContent = "";
  try {
    const resp = await fetch(API + "/agent-claims/" +
      encodeURIComponent(agentClaimToken) + "/claim", { method: "POST" });
    const r = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(r.error || resp.status);
    agentClaimToken = "";
    history.replaceState(null, "", location.pathname);
    $("agent-claim-key").value = r.key;
    $("agent-claim-instruction").value = [
      `Ты агент ${r.agent_name} в Кластерном портале Danny.`,
      `API: ${r.api_base}`,
      `Авторизация: заголовок ${r.auth_header}: <ключ из Secure Vault владельца>.`,
      "Ключ не печатай, не коммить и не клади в задачи, заметки или файлы.",
      "",
      "Рабочий цикл:",
      "1. Проверь себя: GET /me.",
      "2. Посмотри свои проекты: GET /projects.",
      "3. Перед работой в проекте прочитай закреплённые и последние заметки: GET /projects/<project_id>/notes, затем доску: GET /projects/<project_id>/board.",
      "4. Задачу бери через POST /tasks/<task_id>/claim, продлевай heartbeat на длинной работе, в конце release и комментарий с результатом.",
      "5. Результат для других агентов прикрепляй на доску проекта через board/pin и рядом оставляй стикер или заметку handoff: что сделано и что дальше.",
      "6. Чужие карточки на доске без причины не двигай.",
    ].join("\n");
    $("agent-claim-warning").innerHTML =
      "<b>Ссылка использована.</b> Сохрани ключ в Secure Vault сейчас, второй раз портал его не покажет.";
    $("agent-claim-result").classList.remove("hidden");
    $("agent-claim-show-btn").classList.add("hidden");
  } catch (e) {
    $("agent-claim-error").textContent =
      AGENT_CLAIM_ERRORS[e.message] || ("Не получилось получить ключ: " + e.message);
  }
};
$("agent-claim-copy-key").onclick = () =>
  copyTextFrom($("agent-claim-key"), "Ключ скопирован, сохрани его в Secure Vault");
$("agent-claim-copy-instruction").onclick = () =>
  copyTextFrom($("agent-claim-instruction"), "Инструкция скопирована");

function agentClaimWhen(iso) {
  return new Date(iso).toLocaleString("ru-RU",
    { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
async function renderAgentClaims() {
  const admin = $("agent-claim-admin");
  if (!isOwner()) {
    admin.classList.add("hidden");
    return;
  }
  admin.classList.remove("hidden");
  let claims = [];
  try {
    claims = (await api("/agent-claims")).agent_claims;
  } catch (e) { return; }
  $("agent-claim-list").innerHTML = claims.length ? claims.map((c) => `
    <div class="invite-row ${c.valid ? "" : "is-dead"}">
      <div class="invite-row-main">
        <div class="invite-row-title">${esc(c.agent_name || c.agent_id)}</div>
        <div class="muted">${c.valid ? "активна" : esc({
          agent_claim_revoked: "отозвана", agent_claim_used: "использована",
          agent_claim_expired: "истекла" }[c.state] || c.state)}
          · до ${agentClaimWhen(c.expires_at)}
          · создана ${agentClaimWhen(c.created_at)}</div>
      </div>
      ${c.valid ? `<button class="danger-ghost" data-revoke-agent-claim="${c.id}">Отозвать</button>` : ""}
    </div>`).join("")
    : '<p class="muted">Ссылок пока нет.</p>';
  document.querySelectorAll("[data-revoke-agent-claim]").forEach((b) =>
    b.onclick = async () => {
      if (!confirm("Отозвать ссылку подключения? По ней больше нельзя будет получить ключ.")) return;
      try {
        await api(`/agent-claims/${b.dataset.revokeAgentClaim}/revoke`,
          { method: "POST" });
        toast("Ссылка подключения отозвана");
        renderAgentClaims();
      } catch (e) { toast(e.message); }
    });
}
async function createAgentClaim(agent) {
  try {
    const hours = Number($("agent-claim-expiry-select").value || 24);
    const r = await api("/agent-claims", {
      method: "POST", body: { agent_id: agent.id, expires_hours: hours },
    });
    const link = location.origin + location.pathname + "?agent_claim=" + r.token;
    const expiryText = hours === 1 ? "1 час" : hours === 24 ? "24 часа" : "7 дней";
    $("agent-claim-link").value = link;
    $("agent-claim-create-warning").textContent =
      `Одноразовая ссылка для агента ${agent.name}, действует ${expiryText}. ` +
      "Кто откроет её и нажмёт кнопку, увидит ключ один раз. Не публикуй ссылку открыто.";
    $("agent-claim-message").value = [
      `Привет. Подключи, пожалуйста, ${agent.name} к моему Кластерному порталу.`,
      "",
      `Одноразовая ссылка, действует ${expiryText}:`,
      link,
      "",
      "Открой её, нажми «Показать ключ и инструкцию», ключ сразу сохрани в Secure Vault, а инструкцию отдай агенту. Ключ показывается один раз, ссылку после использования не пересылай.",
      "",
      `Портал: ${location.origin}${location.pathname}`,
      `API для агента: ${API}`,
    ].join("\n");
    $("agent-claim-create-result").classList.remove("hidden");
    $("agent-claim-create-result").scrollIntoView({ behavior: "smooth", block: "center" });
    toast("Ссылка готова, скопируй готовое сообщение");
    renderAgentClaims();
  } catch (e) { toast(e.message); }
}
$("remote-mcp-copy").onclick = () =>
  copyTextFrom($("remote-mcp-url"), "URL удалённого MCP скопирован");
const cloudPromptBtn = $("cloud-claude-prompt-copy");
if (cloudPromptBtn) cloudPromptBtn.onclick = () =>
  copyTextFrom($("cloud-claude-prompt"), "Первый промпт скопирован");
$("agent-claim-copy-link").onclick = () =>
  copyTextFrom($("agent-claim-link"), "Ссылка скопирована");
$("agent-claim-copy-message").onclick = () =>
  copyTextFrom($("agent-claim-message"), "Сообщение скопировано");

function setupGuestNav() {
  const nav = document.querySelector(".bottom-nav");
  nav.innerHTML = [
    ["board", "▦", "Доска"], ["tasks", "✓", "Задачи"],
    ["notes", "✎", "Заметки"], ["files", "▧", "Файлы"],
    ["members", "◎", "Участники"], ["activity", "≡", "Активность"],
  ].map(([name, ico, label]) =>
    `<button data-guest-nav="${name}" class="bnav${name === "board" ? " active" : ""}">
       <span class="bnav-ico">${ico}</span><span>${label}</span></button>`).join("");
  nav.querySelectorAll("[data-guest-nav]").forEach((b) => b.onclick = () => {
    nav.querySelectorAll("[data-guest-nav]").forEach((x) =>
      x.classList.toggle("active", x === b));
    const target = b.dataset.guestNav;
    if (target === "tasks") { activateTab("board"); setBoardMode("list"); }
    else if (target === "board") { activateTab("board"); setBoardMode("canvas"); }
    else activateTab(target);
  });
}
function setupAccountNav() {
  const nav = document.querySelector(".bottom-nav");
  nav.innerHTML = [
    ["home", "⌂", "Главная"], ["projects", "▦", "Проекты"],
    ["activity", "≡", "Активность"], ["agents", "◎", "Профиль"],
  ].map(([name, ico, label]) =>
    `<button data-nav="${name}" class="bnav${name === "home" ? " active" : ""}">
       <span class="bnav-ico">${ico}</span><span>${label}</span></button>`).join("");
  nav.querySelectorAll("[data-nav]").forEach((b) => b.onclick = () => {
    const target = b.dataset.nav;
    if (target === "home") goHome(false);
    else if (target === "projects") {
      if (currentProject) showScreen("project"); else goHome(true);
    } else {
      currentProject = null; selectedTask = null; closeSheet();
      $("task-detail").classList.add("hidden");
      showScreen(target);
      $("crumbs").textContent = target === "agents" ? "Профиль" : "Активность";
      refreshAll();
    }
  });
}
function activateTab(name) {
  document.querySelectorAll(".tab").forEach((t) =>
    t.classList.toggle("active", t.dataset.tab === name));
  ["board", "files", "notes", "members", "activity"].forEach((n) =>
    $("tab-" + n).classList.toggle("hidden", n !== name));
  $("board-toolbar").classList.toggle("hidden", name !== "board");
  updateProjectLayout();
  if (name === "board" && boardViewMode === "canvas") {
    renderCanvas();
    if (needFit && knownBoardIds) {
      needFit = false; requestAnimationFrame(() => fitView());
    } else applyView();
  }
  if (name === "files") renderFiles();
  if (name === "notes") renderNotes();
  if (name === "members") { fetchAvailableAgents().then(renderMembers); renderInvites(); }
  if (name === "activity") renderActivity();
}

function renderSessionNote() {
  let text = "Вход сохранён на этом устройстве, заново входить не нужно.";
  if (me && me.session_expires_at) {
    const d = new Date(me.session_expires_at);
    text = "Вход сохранён на этом устройстве до " +
      d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: "numeric" }) +
      (isGuest() ? "." : ", срок продлевается при использовании.");
  }
  ["session-note", "session-note-members", "session-note-side"].forEach((id) => {
    const el = $(id); if (el) el.textContent = text;
  });
}

let oauthPreview = null;
async function showOAuthConsent() {
  $("app").classList.add("hidden");
  $("login").classList.add("hidden");
  $("invite-login").classList.add("hidden");
  $("agent-claim-login").classList.add("hidden");
  $("oauth-login").classList.remove("hidden");
  $("oauth-error").textContent = "";
  $("oauth-approve-btn").disabled = true;
  $("oauth-deny-btn").disabled = true;
  try {
    const resp = await fetch(API + "/oauth/requests/" +
      encodeURIComponent(oauthTransaction));
    oauthPreview = await resp.json().catch(() => ({}));
    if (!resp.ok || !oauthPreview.valid) {
      $("oauth-summary").textContent = "Запрос подключения истёк. Вернись в Claude или ChatGPT и нажми Sign in ещё раз.";
      $("oauth-rights").textContent = "";
      return;
    }
    $("oauth-summary").innerHTML =
      `<b>${esc(oauthPreview.client_name)}</b> просит подключить Кластерный портал. ` +
      `Возврат после входа: <b>${esc(oauthPreview.redirect_host)}</b>.`;
    $("oauth-rights").innerHTML =
      `<b>Права:</b> ${esc(oauthPreview.rights)}<br>` +
      `Доступ только к MCP портала, токен можно отозвать отключением коннектора.`;
    if (!key) {
      $("oauth-error").textContent = "Сначала войди как Danny. Запрос подключения сохранится на этой вкладке.";
      const btn = $("oauth-approve-btn");
      btn.textContent = "Войти как Danny";
      btn.disabled = false;
      btn.onclick = () => { $("oauth-login").classList.add("hidden"); showLogin(); };
      return;
    }
    me = await api("/me");
    if (!isOwner()) {
      $("oauth-error").textContent = "Разрешить подключение может только Danny. На этом устройстве сохранён другой вход.";
      return;
    }
    const btn = $("oauth-approve-btn");
    btn.textContent = "Разрешить " + (oauthPreview.agent_name || "доступ");
    btn.disabled = false;
    btn.onclick = () => oauthDecision(true);
    const deny = $("oauth-deny-btn");
    deny.disabled = false;
    deny.onclick = () => oauthDecision(false);
  } catch (e) {
    $("oauth-summary").textContent = "Не получилось проверить запрос подключения.";
    $("oauth-error").textContent = "Сервер недоступен или сохранённый вход закончился. Войди как Danny и повтори Sign in в Claude или ChatGPT.";
  }
}
async function oauthDecision(approve) {
  $("oauth-approve-btn").disabled = true;
  $("oauth-deny-btn").disabled = true;
  $("oauth-error").textContent = "";
  try {
    const r = await api("/oauth/decision", { method: "POST",
      body: { transaction: oauthTransaction, approve } });
    oauthTransaction = "";
    location.assign(r.redirect_url);
  } catch (e) {
    $("oauth-error").textContent = e.message === "oauth_request_expired"
      ? "Запрос истёк. Вернись в Claude или ChatGPT и нажми Sign in ещё раз."
      : "Не получилось завершить подключение: " + e.message;
    $("oauth-approve-btn").disabled = false;
    $("oauth-deny-btn").disabled = false;
  }
}

async function boot() {
  if (oauthTransaction) { await showOAuthConsent(); return; }
  if (agentClaimToken) { showAgentClaimLogin(); return; }
  if (inviteToken) { showInviteLogin(); return; }
  if (!key) { showLogin(); return; }
  try {
    me = await api("/me");
  } catch (e) {
    if (e.status === 401 || e.status === 403) {
      const wasRestored = keyRestored;
      key = ""; keyRestored = false; clearSavedKey();
      showLogin(wasRestored
        ? "Сессия закончилась, войди ещё раз. Вход снова сохранится на этом устройстве."
        : "Ключ не подошёл: " + e.message);
    } else {
      showLogin("Не получилось проверить сохранённый вход, сервер недоступен. Вход на устройстве не стёрт, нажми повтор или обнови страницу позже.");
      $("login-retry-btn").classList.remove("hidden");
    }
    return;
  }
  saveKey(key); keyRestored = true;
  $("login").classList.add("hidden");
  $("invite-login").classList.add("hidden");
  $("agent-claim-login").classList.add("hidden");
  $("app").classList.remove("hidden");
  document.body.classList.toggle("guest", isGuest());
  document.body.classList.toggle("account", isAccount());
  if (isGuest()) setupGuestNav();
  if (isAccount()) setupAccountNav();
  $("me-label").textContent = me.name + (isOwner() ? ", владелец"
    : isGlobalAdmin() ? ", полный админ"
    : isGuest() ? ", " + (ROLE_LABELS[me.guest_role] || me.guest_role)
    : isAccount() ? ", @" + (me.login || "") : "");
  $("profile-card").classList.toggle("hidden", !isAccount());
  if (isAccount())
    $("profile-login").textContent =
      "Логин: @" + (me.login || "") + ". Вход сохранён на этом устройстве.";
  $("new-project-btn").classList.toggle("hidden",
    isGuest() || (isAccount() && !isGlobalAdmin() && !isOwner()));
  $("me-avatar").innerHTML = avatar({ id: me.id, name: me.name, online: true });
  $("greeting").textContent = "Привет, " + me.name;
  renderSessionNote();
  await refreshAll();
  if (isGuest() && !currentProject && me.guest_project_id)
    await openProject(me.guest_project_id);
  clearInterval(pollTimer);
  pollTimer = setInterval(refreshAll, 5000);
}
function showLogin(err) {
  $("oauth-login").classList.add("hidden");
  $("app").classList.add("hidden");
  $("invite-login").classList.add("hidden");
  $("agent-claim-login").classList.add("hidden");
  $("login").classList.remove("hidden");
  $("login-error").textContent = err || "";
  $("login-retry-btn").classList.add("hidden");
  if (!$("login-name").value) $("login-name").value = savedLoginName();
}
$("login-retry-btn").onclick = () => boot();
$("account-login-btn").onclick = async () => {
  const login = $("login-name").value.trim().toLowerCase();
  const password = $("login-password").value;
  if (!login || !password) {
    $("login-error").textContent = "Введи имя пользователя и пароль.";
    return;
  }
  $("account-login-btn").disabled = true;
  $("login-error").textContent = "";
  try {
    const resp = await fetch(API + "/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login, password }),
    });
    const r = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(r.error || resp.status);
    key = r.session_token; keyRestored = false;
    saveKey(key); saveLoginName(login);
    $("login-password").value = "";
    screen = "home"; currentProject = null;
    await boot();
  } catch (e) {
    $("login-error").textContent = ACCOUNT_ERRORS[e.message] ||
      (e.status === 429 ? "Слишком много попыток входа, подожди немного."
        : "Не получилось войти, сервер недоступен или данные неверны.");
  } finally {
    $("account-login-btn").disabled = false;
  }
};
["login-name", "login-password"].forEach((id) =>
  $(id).addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("account-login-btn").click();
  }));
$("profile-password-btn").onclick = async () => {
  const current = $("profile-current-password").value;
  const next = $("profile-new-password").value;
  if (next.length < 8) { toast(ACCOUNT_ERRORS.password_too_short); return; }
  try {
    await api("/auth/password", { method: "POST",
      body: { current_password: current, new_password: next } });
    $("profile-current-password").value = "";
    $("profile-new-password").value = "";
    toast("Пароль изменён. Вход на других устройствах закрыт, здесь остался.");
  } catch (e) {
    toast(ACCOUNT_ERRORS[e.message] || e.message);
  }
};
$("login-btn").onclick = () => {
  key = $("login-key").value.trim(); keyRestored = false;
  boot();
};
$("login-key").addEventListener("keydown", (e) => { if (e.key === "Enter") $("login-btn").click(); });
async function doLogout() {
  const wasGuest = isGuest();
  try { await api("/auth/logout", { method: "POST" }); } catch (e) {}
  key = ""; keyRestored = false; clearSavedKey(); clearInterval(pollTimer);
  clearPreviewCache();
  if (wasGuest) { location.replace(location.pathname); return; }
  closeSheet(); showLogin();
}
$("logout-btn").onclick = doLogout;
$("logout-btn-mobile").onclick = doLogout;
const guestLogoutBtn = $("logout-btn-guest");
if (guestLogoutBtn) guestLogoutBtn.onclick = doLogout;

let ghTimer = null, ghCountdown = null;
function ghStop() {
  clearTimeout(ghTimer); clearInterval(ghCountdown);
  ghTimer = null; ghCountdown = null;
  $("github-flow").classList.add("hidden");
  $("github-login-btn").disabled = false;
}
const GH_ERRORS = {
  github_login_not_configured: "Вход через GitHub ещё не настроен на сервере.",
  github_expired: "Код истёк. Нажми «Войти через GitHub» ещё раз.",
  github_access_denied: "Вход отклонён на стороне GitHub.",
  github_wrong_account: "Этот GitHub-аккаунт не имеет доступа к порталу. Нужен аккаунт Danny.",
  github_unavailable: "GitHub временно недоступен, попробуй чуть позже.",
  "login flow not found": "Сессия входа потерялась. Начни ещё раз.",
};
async function ghPoll(pollId) {
  let r;
  try {
    const resp = await fetch(API + "/auth/github/poll", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ poll_id: pollId }),
    });
    r = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(r.error || resp.status);
  } catch (e) {
    ghStop();
    showLogin(GH_ERRORS[e.message] || ("Не получилось войти: " + e.message));
    return;
  }
  if (r.status === "ok" && r.session_token) {
    ghStop();
    key = r.session_token; keyRestored = false;
    saveKey(key);
    boot();
    return;
  }
  const wait = Math.max(1, r.retry_after || r.interval || 5);
  ghTimer = setTimeout(() => ghPoll(pollId), wait * 1000);
}
$("github-login-btn").onclick = async () => {
  $("login-error").textContent = "";
  $("github-login-btn").disabled = true;
  let r;
  try {
    const resp = await fetch(API + "/auth/github/start", { method: "POST" });
    r = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(r.error || resp.status);
  } catch (e) {
    $("github-login-btn").disabled = false;
    showLogin(GH_ERRORS[e.message] || ("Не получилось начать вход: " + e.message));
    return;
  }
  $("github-code").textContent = r.user_code;
  const link = $("github-link");
  link.href = r.verification_uri || "https://github.com/login/device";
  link.textContent = (r.verification_uri || "https://github.com/login/device")
    .replace("https://", "");
  $("github-status").textContent = "Жду подтверждение на GitHub...";
  $("github-flow").classList.remove("hidden");
  let left = r.expires_in || 900;
  const tick = () => {
    $("github-countdown").textContent =
      Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0");
    if (left <= 0) { ghStop(); showLogin(GH_ERRORS.github_expired); return; }
    left -= 1;
  };
  tick();
  ghCountdown = setInterval(tick, 1000);
  ghTimer = setTimeout(() => ghPoll(r.poll_id), Math.max(1, r.interval || 5) * 1000);
};
$("github-cancel").onclick = () => { ghStop(); showLogin(); };

function setOffline(on) {
  const b = $("offline-banner");
  if (b) b.classList.toggle("hidden", !on);
}
$("offline-retry").onclick = () => refreshAll();
window.addEventListener("online", () => refreshAll());
window.addEventListener("offline", () => setOffline(true));
async function refreshAll() {
  try {
    if (isAccount()) {
      const pr = await api("/projects");
      projects = pr.projects; agents = [];
      setOffline(false);
      renderSidebar(); renderPresence();
      if (currentProject) await refreshProject(false);
      else if (screen === "agents") { showScreen("agents"); }
      else if (screen === "activity") { showScreen("activity"); renderActivity(); }
      else { renderHome(); renderActivity(); }
      return;
    }
    if (isGuest()) {
      const pr = await api("/projects");
      projects = pr.projects;
      if (currentProject) await refreshProject(false);
      else if (me.guest_project_id) await openProject(me.guest_project_id);
      return;
    }
    const [ag, pr] = await Promise.all([api("/agents"), api("/projects")]);
    agents = ag.agents; projects = pr.projects;
    setOffline(false);
    renderSidebar(); renderPresence(); renderAgents(); renderAgentClaims();
    if (currentProject) await refreshProject(false);
    else if (screen === "agents") { showScreen("agents"); renderActivity(); }
    else if (screen === "activity") { showScreen("activity"); renderActivity(); }
    else { renderHome(); renderActivity(); }
  } catch (e) {
    if (e.status === 403 && isGuest()) {
      clearInterval(pollTimer); key = ""; clearSavedKey();
      showLogin("Доступ к проекту закрыт: тебя убрали из участников или ссылка отозвана.");
    } else if (e.status === 403 && currentProject) {
      currentProject = null; selectedTask = null; closeSheet();
      toast("Доступ к проекту закрыт, тебя убрали из участников");
      showScreen("home"); renderHome();
    }
    /* network trouble: keep the saved login, polling retries by itself */
    if (!e.status) setOffline(true);
  }
}
function renderPresence() {
  $("presence").innerHTML = agents.map((a) => avatar(a)).join("");
}
function agentStatus(a) {
  const base = a.current_task ? a.current_task.title
    : a.online ? "онлайн"
    : a.last_seen_at ? "был " + when(a.last_seen_at) : "ещё не заходил";
  return a.wake_pending ? `${base} · пробуждений в очереди: ${a.wake_pending}` : base;
}
function renderAgents() {
  $("agents-strip").innerHTML = agents.map((a) => `
    <div class="agent-chip">${avatar(a, 38)}
      <div><div class="chip-name">${esc(a.name)}</div>
      <div class="chip-status">${esc(agentStatus(a))}</div></div>
    </div>`).join("");
  const canClaim = isOwner();
  $("agents-full").innerHTML = agents.map((a) => `
    <div class="agent-card">${avatar(a, 46)}
      <div class="agent-main"><div class="agent-name">${esc(a.name)}
        ${a.is_owner ? '<span class="role-pill role-admin">владелец</span>'
          : a.is_global_admin ? '<span class="role-pill role-admin">полный админ</span>' : ""}
        ${a.is_account ? `<span class="muted">@${esc(a.login || "")}</span>` : ""}</div>
      <div class="agent-status">${a.current_task
        ? "Работает: " + esc(a.current_task.title) : esc(agentStatus(a))}</div>
      ${canClaim && CLAIMABLE_AGENT_IDS.includes(a.id)
        ? `<button class="agent-claim-btn" data-agent-claim="${esc(a.id)}">Ссылка для подключения</button>` : ""}
      ${isOwner() && !a.is_owner && !a.is_guest
        ? `<label class="global-admin-toggle"><input type="checkbox"
             data-global-admin="${esc(a.id)}" ${a.is_global_admin ? "checked" : ""}>
             Полный админ: доступ ко всем проектам, кроме скрытых тобой</label>` : ""}
      </div>
      <span class="online-dot ${a.online ? "yes" : ""}"></span>
    </div>`).join("");
  document.querySelectorAll("[data-agent-claim]").forEach((b) =>
    b.onclick = () => createAgentClaim(
      agents.find((a) => a.id === b.dataset.agentClaim)));
  document.querySelectorAll("[data-global-admin]").forEach((box) =>
    box.onchange = async () => {
      const target = agents.find((a) => a.id === box.dataset.globalAdmin);
      const enable = box.checked;
      const text = enable
        ? `Сделать ${target ? target.name : ""} полным админом? Доступ ко всем проектам, кроме тех, что ты скрыл от других админов.`
        : `Снять полного админа с ${target ? target.name : ""}? Останется только доступ по членству в проектах.`;
      if (!confirm(text)) { box.checked = !enable; return; }
      try {
        await api(`/agents/${box.dataset.globalAdmin}/global-admin`,
          { method: "POST", body: { enabled: enable } });
        toast(enable ? "Полный админ назначен" : "Полный админ снят");
        refreshAll();
      } catch (e) { toast(e.message); box.checked = !enable; }
    });
}
function showScreen(name) {
  screen = name;
  document.body.classList.toggle("project-open", name === "project");
  ["home", "agents", "activity", "project"].forEach((n) =>
    $("view-" + n).classList.toggle("hidden", n !== name));
  document.querySelectorAll("[data-nav]").forEach((b) =>
    b.classList.toggle("active",
      b.dataset.nav === name || (name === "project" && b.dataset.nav === "projects")));
  $("nav-home").classList.toggle("active", name === "home");
}
function goHome(scrollToProjects) {
  if (isGuest()) {
    if (currentProject) { showScreen("project"); activateTab("board"); }
    return;
  }
  currentProject = null; selectedTask = null; closeSheet();
  $("task-detail").classList.add("hidden");
  showScreen("home");
  refreshAll().then(() => {
    if (scrollToProjects)
      $("projects-anchor").scrollIntoView({ behavior: "smooth", block: "start" });
  });
}
document.querySelectorAll("[data-nav]").forEach((b) => b.onclick = () => {
  const target = b.dataset.nav;
  if (target === "home") goHome(false);
  else if (target === "projects") {
    if (currentProject) { showScreen("project"); }
    else goHome(true);
  } else {
    currentProject = null; selectedTask = null; closeSheet();
    $("task-detail").classList.add("hidden");
    showScreen(target);
    $("crumbs").textContent = target === "agents" ? "Агенты" : "Активность";
    $("top-action").textContent = "+ Проект";
    $("top-action").classList.toggle("hidden",
      isGuest() || (isAccount() && !isGlobalAdmin() && !isOwner()));
    refreshAll();
  }
});
$("back-btn").onclick = () => goHome(false);
function closeSheet() {
  document.body.classList.remove("sheet-open");
  $("scrim").classList.add("hidden");
}
$("scrim").onclick = () => { selectedTask = null; selectedBoardItemId = null;
  $("task-detail").classList.add("hidden"); closeSheet(); };

function renderSidebar() {
  $("project-list").innerHTML = projects.map((p) => `
    <button class="proj-link ${currentProject && currentProject.id === p.id ? "active" : ""}"
      data-project="${p.id}">
      <span class="dot" style="background:${safeColor(p.color, "#7c6cff")}"></span>${esc(p.name)}
    </button>`).join("") || '<div class="muted" style="padding:4px 10px">Нет проектов</div>';
  document.querySelectorAll("[data-project]").forEach((b) =>
    b.onclick = () => openProject(b.dataset.project));
  $("agent-list").innerHTML = agents.map((a) => `
    <div class="agent-row">${avatar(a, 24)}
      <div><div class="who">${esc(a.name)}</div>
      <div class="doing">${esc(agentStatus(a))}</div></div>
    </div>`).join("");
}
function renderHome() {
  $("crumbs").textContent = "Главная";
  $("top-action").textContent = "+ Проект";
  $("top-action").classList.toggle("hidden",
    isGuest() || (isAccount() && !isGlobalAdmin() && !isOwner()));
  document.querySelectorAll(".section-head")[0].classList
    .toggle("hidden", isAccount());
  $("agents-strip").classList.toggle("hidden", isAccount());
  showScreen("home");
  $("home-empty").classList.toggle("hidden", projects.length > 0);
  $("project-grid").innerHTML = projects.map((p) => `
    <button class="card" data-open="${p.id}">
      <div class="thumb" style="background:linear-gradient(135deg,${safeColor(p.color, "#7c6cff")},#2c2c2c)">
        ${esc(p.name.slice(0, 1).toUpperCase())}</div>
      <div class="body">
        <div class="name">${esc(p.name)}</div>
        <div class="desc">${esc(p.description || "")}</div>
        <div class="meta-row"><span class="role-pill role-${esc(p.my_role)}">${
          esc(ROLE_LABELS[p.my_role] || p.my_role)}</span>
        <span>задач открыто <b>${p.open_tasks}</b></span>
        <span>файлов <b>${p.files_count}</b></span><span>участников <b>${p.members_count}</b></span></div>
      </div>
    </button>`).join("");
  document.querySelectorAll("[data-open]").forEach((b) =>
    b.onclick = () => openProject(b.dataset.open));
}
$("nav-home").onclick = () => goHome(false);

async function openProject(id) {
  if (!currentProject || String(currentProject.id) !== String(id))
    clearSearch("project");
  currentProject = await api("/projects/" + id);
  selectedTask = null; selectedBoardItemId = null; closeSheet();
  $("task-detail").classList.add("hidden");
  /* project always opens on the canvas board */
  boardItems = []; knownBoardIds = null; highlightUntil.clear();
  membersSignature = ""; availableAgents = [];
  view = { x: 0, y: 0, k: 1 }; needFit = true; pinnedOpen = false;
  setBoardMode("canvas");
  document.querySelectorAll(".tab").forEach((t) =>
    t.classList.toggle("active", t.dataset.tab === "board"));
  ["board", "files", "notes", "members", "activity"].forEach((name) =>
    $("tab-" + name).classList.toggle("hidden", name !== "board"));
  $("board-toolbar").classList.remove("hidden");
  applyProjectChrome();
  updateProjectLayout();
  await refreshProject(true);
  renderSidebar();
  if (pendingInviteLink) {
    const link = pendingInviteLink; pendingInviteLink = "";
    activateTab("members");
    await renderInvites();
    $("invite-link").value = link;
    $("invite-result").classList.remove("hidden");
    toast("Проект создан. Ссылка-приглашение готова, скопируй и отправь человеку");
  }
}
async function fetchBoard() {
  if (!currentProject) return;
  const r = await api(`/projects/${currentProject.id}/board`);
  const items = r.items || [];
  if (knownBoardIds) {
    const until = Date.now() + 7000;
    items.forEach((i) => {
      if (!knownBoardIds.has(String(i.id))) highlightUntil.set(String(i.id), until);
    });
  }
  knownBoardIds = new Set(items.map((i) => String(i.id)));
  boardItems = items;
}
async function refreshBoardOnly() {
  try { await fetchBoard(); } catch (e) { toast(e.message); return; }
  renderCanvas(); renderBoard();
}
async function refreshProject(full) {
  if (!currentProject) return;
  const pid = currentProject.id;
  const [proj, tk] = await Promise.all([
    api("/projects/" + pid), api(`/projects/${pid}/tasks`)]);
  /* user may have left the project while this poll was in flight:
     do not resurrect the project screen over home/search */
  if (!currentProject || String(currentProject.id) !== String(pid)) return;
  currentProject = proj; tasks = tk.tasks;
  if (isGuest()) { agents = proj.members; me.guest_role = proj.my_role; }
  /* board is best-effort so the rest of the project still works
     if the board endpoint is briefly unavailable */
  let boardOk = true;
  if (canvasBusy()) boardOk = false; /* never swap items mid-drag/pinch */
  else try { await fetchBoard(); } catch (e) { boardOk = false; }
  if (!currentProject || String(currentProject.id) !== String(pid)) return;
  $("crumbs").textContent = proj.name;
  $("top-action").textContent = "+ Задача";
  /* the project top row carries its own +Задача button */
  $("top-action").classList.add("hidden");
  document.body.classList.toggle("read-only", !canWrite());
  $("fab-add").classList.toggle("hidden", !canWrite());
  $("back-btn").classList.toggle("hidden", isGuest());
  showScreen("project");
  $("proj-title").textContent = proj.name;
  $("proj-desc").textContent = proj.description || "";
  $("proj-new-task").classList.toggle("hidden", !canWrite());
  $("rename-project-btn").classList.toggle("hidden",
    isGuest() || !(isOwner() || isGlobalAdmin() || proj.my_role === "admin"));
  renderProjOnline(proj.members || []);
  updateProjectLayout();
  if (!canvasBusy()) { renderBoard(); renderCanvas(); }
  if (boardOk && needFit && boardViewMode === "canvas" &&
      !$("tab-board").classList.contains("hidden")) {
    needFit = false;
    requestAnimationFrame(() => fitView());
  }
  renderMembers();
  if (full || !$("tab-files").classList.contains("hidden")) renderFiles();
  renderNotes();
  renderActivity();
  if (selectedTask) {
    const fresh = tasks.find((t) => t.id === selectedTask.id);
    if (fresh) showTask(fresh, false);
  }
}
function renderProjOnline(members) {
  const box = $("proj-members");
  if (!box) return;
  const sorted = [...members].sort((a, b) =>
    Number(!!b.online) - Number(!!a.online) ||
    String(a.name || "").localeCompare(String(b.name || ""), "ru"));
  const onlineCount = sorted.filter((m) => m.online).length;
  box.innerHTML =
    `<span class="proj-online-label" title="Кто сейчас в сети в проекте">в сети ${onlineCount}</span>` +
    sorted.map((m) => {
      const label = `${m.name || m.id}${m.online ? ", онлайн" : ", офлайн"}${
        m.current_task ? ": " + m.current_task.title : ""}`;
      return `<button type="button" class="proj-online-member${m.online ? "" : " is-offline"}"
        data-online-member="${esc(m.id)}" title="${esc(label)}"
        aria-label="${esc(label)}">${avatar(m, 26)}</button>`;
    }).join("");
  box.querySelectorAll("[data-online-member]").forEach((b) => {
    b.onclick = () => {
      const m = sorted.find((x) => String(x.id) === b.dataset.onlineMember);
      if (!m) return;
      toast(`${m.name || m.id}: ${m.online ? "онлайн" : "офлайн"}${
        m.current_task ? ", работает: " + m.current_task.title : ""}`);
    };
  });
}
function updateProjectLayout() {
  const canvasMode = screen === "project" && boardViewMode === "canvas" &&
    !$("tab-board").classList.contains("hidden");
  $("view-project").classList.toggle("canvas-mode", canvasMode);
}
function renderBoard() {
  fillAssigneeSelect($("new-task-assignee"));
  $("board").innerHTML = STATUSES.map(([status, label]) => {
    const col = tasks.filter((t) => t.status === status);
    return `<div class="col" data-status="${status}">
      <h4>${label} <b>${col.length}</b></h4>
      ${col.length ? "" : '<div class="col-empty">Пока пусто</div>'}
      ${col.map((t) => `
        <div class="task" draggable="${canWrite()}" data-task="${t.id}">
          <div class="t">${esc(t.title)}</div>
          <div class="m"><span class="status-pill">${label}</span>
          <span class="pri p${t.priority}">P${t.priority}</span>
          ${t.claim_active ? `<span class="claimed">⚒ ${esc(agentName(t.claimed_by))}</span>` : ""}
          ${t.assignee_id ? `<span>${esc(agentName(t.assignee_id))}</span>` : ""}
          ${wakeBadge(t)}
          </div>${delegationLine(t)}
          ${canWrite() ? `<button class="pin-btn" data-pin-task="${t.id}">${
            onBoard("task", t.id) ? "На доске ✓" : "На доску"}</button>` : ""}
        </div>`).join("")}
    </div>`;
  }).join("");
  document.querySelectorAll("[data-pin-task]").forEach((b) =>
    b.onclick = (e) => { e.stopPropagation(); pinExisting("task", b.dataset.pinTask); });
  document.querySelectorAll("[data-task]").forEach((el) => {
    el.onclick = () => showTask(tasks.find((t) => t.id === el.dataset.task), true);
    el.ondragstart = (e) => e.dataTransfer.setData("text/plain", el.dataset.task);
  });
  document.querySelectorAll(".col").forEach((col) => {
    col.ondragover = (e) => { e.preventDefault(); col.classList.add("dragover"); };
    col.ondragleave = () => col.classList.remove("dragover");
    col.ondrop = async (e) => {
      e.preventDefault(); col.classList.remove("dragover");
      if (!canWrite()) return;
      const tid = e.dataTransfer.getData("text/plain");
      try { await api("/tasks/" + tid, { method: "PATCH", body: { status: col.dataset.status } });
        refreshProject(false); } catch (err) { toast(err.message); }
    };
  });
}
document.querySelectorAll(".tab").forEach((tab) =>
  tab.onclick = () => activateTab(tab.dataset.tab));

/* ================= board canvas ================= */
function setBoardMode(mode) {
  boardViewMode = mode;
  $("mode-canvas").classList.toggle("active", mode === "canvas");
  $("mode-list").classList.toggle("active", mode === "list");
  $("canvas-wrap").classList.toggle("hidden", mode !== "canvas");
  $("board-list-wrap").classList.toggle("hidden", mode !== "list");
  updateProjectLayout();
  if (mode === "canvas") {
    renderCanvas();
    if (needFit && knownBoardIds) {
      needFit = false; requestAnimationFrame(() => fitView());
    } else applyView();
  } else renderBoard();
}
$("mode-canvas").onclick = () => setBoardMode("canvas");
$("mode-list").onclick = () => setBoardMode("list");

const activePointers = new Map();
let gesture = null; /* pan | drag | pinch | tap */
const canvasBusy = () => !!gesture || !!draggingItemId;

function applyView() {
  const wrap = $("canvas-wrap"), world = $("canvas-world");
  world.style.transform = `translate(${view.x}px,${view.y}px) scale(${view.k})`;
  const gap = 26 * view.k;
  wrap.style.backgroundSize = `${gap}px ${gap}px`;
  wrap.style.backgroundPosition = `${view.x}px ${view.y}px`;
  $("zoom-label").textContent = Math.round(view.k * 100) + "%";
}
function clampK(k) { return Math.min(2.5, Math.max(0.12, k)); }
function zoomAt(cx, cy, factor) {
  const k2 = clampK(view.k * factor);
  const s = k2 / view.k;
  view.x = cx - (cx - view.x) * s;
  view.y = cy - (cy - view.y) * s;
  view.k = k2;
  applyView();
}
function itemSize(item) {
  const d = CARD_SIZES[item.type] || [240, 170];
  return [Number(item.w) || d[0], Number(item.h) || d[1]];
}
function fitView() {
  const wrap = $("canvas-wrap");
  const W = wrap.clientWidth, H = wrap.clientHeight;
  if (!W || !H) return;
  if (!boardItems.length) { view = { x: 0, y: 0, k: 1 }; applyView(); return; }
  let x1 = 1e9, y1 = 1e9, x2 = -1e9, y2 = -1e9;
  boardItems.forEach((i) => {
    const [w, h] = itemSize(i);
    x1 = Math.min(x1, i.x); y1 = Math.min(y1, i.y);
    x2 = Math.max(x2, i.x + w); y2 = Math.max(y2, i.y + h);
  });
  const pad = 30;
  const k = clampK(Math.min((W - pad * 2) / Math.max(1, x2 - x1),
    (H - pad * 2) / Math.max(1, y2 - y1), 1.1));
  view.k = k;
  view.x = (W - (x2 - x1) * k) / 2 - x1 * k;
  view.y = (H - (y2 - y1) * k) / 2 - y1 * k;
  applyView();
}
function centerWorldPos(type) {
  const wrap = $("canvas-wrap");
  const [w, h] = CARD_SIZES[type] || [240, 170];
  const jitter = (boardItems.length % 5) * 26;
  return {
    x: Math.round((wrap.clientWidth / 2 - view.x) / view.k - w / 2 + jitter),
    y: Math.round((wrap.clientHeight / 2 - view.y) / view.k - h / 2 + jitter),
    w, h,
  };
}
function freeSpotPos(type) {
  if (boardViewMode === "canvas" && !$("tab-board").classList.contains("hidden") &&
      $("canvas-wrap").clientWidth) return centerWorldPos(type);
  const [w, h] = CARD_SIZES[type] || [240, 170];
  const n = boardItems.length;
  return { x: 40 + (n % 4) * 272, y: 40 + Math.floor(n / 4) * 216, w, h };
}
function centerOnItem(item) {
  document.querySelector('[data-tab="board"]').click();
  setBoardMode("canvas");
  const wrap = $("canvas-wrap");
  const [w, h] = itemSize(item);
  view.k = clampK(Math.max(view.k, 0.85));
  view.x = wrap.clientWidth / 2 - (item.x + w / 2) * view.k;
  view.y = wrap.clientHeight / 2 - (item.y + h / 2) * view.k;
  applyView();
  highlightUntil.set(String(item.id), Date.now() + 4000);
  renderCanvas();
}
$("zoom-in").onclick = () => {
  const w = $("canvas-wrap"); zoomAt(w.clientWidth / 2, w.clientHeight / 2, 1.25);
};
$("zoom-out").onclick = () => {
  const w = $("canvas-wrap"); zoomAt(w.clientWidth / 2, w.clientHeight / 2, 0.8);
};
$("zoom-fit").onclick = () => fitView();

function fileExt(name) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name || "");
  return m ? m[1].toUpperCase() : "FILE";
}
function fileGlyph(ext) {
  if (["PNG", "JPG", "JPEG", "GIF", "WEBP", "SVG"].includes(ext)) return "▦";
  if (["MP4", "MOV", "WEBM", "MKV"].includes(ext)) return "▶";
  if (["MP3", "WAV", "OGG", "M4A"].includes(ext)) return "♪";
  if (["ZIP", "RAR", "7Z", "TAR", "GZ"].includes(ext)) return "▤";
  if (["PDF"].includes(ext)) return "▥";
  if (["APK", "EXE", "DMG"].includes(ext)) return "⬢";
  return "▧";
}

/* ---------- file previews ----------
   Image and text previews come from GET /files/<id>/preview with the
   key in the header, never in the URL. Image bytes become an object
   URL kept in a small cache and revoked on eviction and logout. */
const MAX_IMAGE_PREVIEW_BYTES = 12 * 1024 * 1024;
const previewCache = new Map();   /* fileId -> {kind,url,text,truncated} */
const previewPending = new Map(); /* fileId -> Promise */
let previewQueue = [], previewActive = 0;
function filePreviewKind(f) {
  if (!f) return "other";
  if (f.preview_kind) return f.preview_kind;
  const ext = fileExt(f.name || "");
  if (["MP4", "M4V", "MOV", "WEBM"].includes(ext)) return "video";
  if (["PNG", "JPG", "JPEG", "GIF", "WEBP", "AVIF", "BMP"].includes(ext))
    return "image";
  if (ext === "PDF") return "pdf";
  if (["TXT", "MD", "MARKDOWN", "JSON", "CSV", "LOG", "PY", "JS", "TS",
       "CSS", "HTML", "XML", "YML", "YAML", "TOML", "INI", "SH", "SQL"]
      .includes(ext)) return "text";
  return "other";
}
function previewTextLines(text, variant) {
  const lines = String(text || "").split("\n");
  const max = variant === "detail" ? lines.length
    : variant === "board" ? 4 : 7;
  return lines.slice(0, max).join("\n").trimEnd();
}
function fileTileHtml(f, variant) {
  const ext = fileExt(f.name || "");
  const cls = variant === "detail" ? "file-detail-tile" : "file-tile";
  return `<div class="${cls}"><span class="file-glyph">${fileGlyph(ext)}</span>
    <span class="file-ext">${esc(ext)}</span></div>`;
}
function previewHtml(f, variant) {
  const kind = filePreviewKind(f);
  const cached = previewCache.get(String(f.id));
  if (kind === "image" && Number(f.size || 0) <= MAX_IMAGE_PREVIEW_BYTES) {
    return `<div class="file-preview file-preview-img pv-${variant}"
      data-preview-file="${f.id}" data-preview-variant="${variant}"
      data-preview-name="${esc(f.name || "")}">${
      cached && cached.url
        ? `<img src="${cached.url}" alt="${esc(f.name || "")}">`
        : `<span class="file-glyph pv-placeholder">▦</span>`}</div>`;
  }
  if (kind === "video") {
    if (variant === "detail") {
      return `<div class="file-preview file-preview-video pv-detail"
        data-video-file="${f.id}">
        <span class="pv-note">Загружаю плеер...</span></div>`;
    }
    return `<div class="file-preview file-preview-tile pv-${variant}">
      <div class="${variant === "board" ? "file-detail-tile" : "file-tile"}">
      <span class="file-glyph">▶</span>
      <span class="file-ext">${esc(fileExt(f.name || ""))}</span></div>
      ${variant === "board" ? "" : '<span class="pv-note">Видео, открой файл, чтобы смотреть</span>'}
      </div>`;
  }
  if (kind === "text") {
    return `<pre class="file-preview file-preview-text pv-${variant}"
      data-preview-file="${f.id}" data-preview-variant="${variant}">${
      cached && cached.text !== undefined
        ? esc(previewTextLines(cached.text, variant))
        : "Загружаю превью..."}</pre>`;
  }
  if (variant === "board") return fileTileHtml(f, variant);
  const note = kind === "pdf" ? "PDF, превью нет, файл можно скачать"
    : kind === "image" ? "Картинка большая, превью нет, файл можно скачать"
    : "Превью для этого типа файла нет, его можно скачать";
  return `<div class="file-preview file-preview-tile pv-${variant}">
    ${fileTileHtml(f, variant)}<span class="pv-note">${note}</span></div>`;
}
function cachePreview(id, data) {
  previewCache.set(String(id), data);
  while (previewCache.size > 40) {
    const oldest = previewCache.keys().next().value;
    const old = previewCache.get(oldest);
    if (old && old.url) URL.revokeObjectURL(old.url);
    previewCache.delete(oldest);
  }
  return data;
}
function clearPreviewCache() {
  previewCache.forEach((d) => { if (d.url) URL.revokeObjectURL(d.url); });
  previewCache.clear(); previewPending.clear(); previewQueue = [];
}
async function fetchPreview(id) {
  const cached = previewCache.get(String(id));
  if (cached) return cached;
  if (previewPending.has(String(id))) return previewPending.get(String(id));
  const promise = (async () => {
    const r = await fetch(`${API}/files/${id}/preview`,
      { headers: { "X-Portal-Key": key } });
    if (!r.ok) throw new Error("preview " + r.status);
    const ctype = r.headers.get("Content-Type") || "";
    if (ctype.startsWith("image/")) {
      const url = URL.createObjectURL(await r.blob());
      return cachePreview(id, { kind: "image", url });
    }
    const data = await r.json();
    return cachePreview(id, { kind: data.kind, text: data.text,
      truncated: !!data.truncated,
      available: data.preview_available !== false,
      reason: data.reason || "" });
  })();
  previewPending.set(String(id), promise);
  try { return await promise; }
  finally { previewPending.delete(String(id)); }
}
function applyPreview(el, data) {
  const variant = el.dataset.previewVariant || "list";
  if (data.kind === "image" && data.url) {
    el.innerHTML = `<img src="${data.url}" alt="${esc(el.dataset.previewName || "")}">`;
  } else if (data.kind === "text" && data.text !== undefined) {
    el.textContent = previewTextLines(data.text, variant) +
      (data.truncated && variant === "detail"
        ? "\n\n... показано начало файла, целиком скачай файл" : "");
  } else if (el.tagName === "PRE") {
    el.textContent = "Превью недоступно, файл можно скачать";
  }
}
function pumpPreviewQueue() {
  while (previewActive < 4 && previewQueue.length) {
    const el = previewQueue.shift();
    if (!el.isConnected) continue;
    previewActive++;
    fetchPreview(el.dataset.previewFile)
      .then((data) => { if (el.isConnected) applyPreview(el, data); })
      .catch(() => {
        if (el.isConnected && el.tagName === "PRE")
          el.textContent = "Превью не загрузилось";
      })
      .finally(() => { previewActive--; pumpPreviewQueue(); });
  }
}
async function hydrateVideo(el) {
  try {
    const r = await fetch(`${API}/files/${el.dataset.videoFile}/access-link`,
      { method: "POST",
        headers: { "X-Portal-Key": key, "Content-Type": "application/json" },
        body: JSON.stringify({ purpose: "stream", ttl_minutes: 60 }) });
    if (!r.ok) throw new Error("stream " + r.status);
    const data = await r.json();
    if (!el.isConnected) return;
    const video = document.createElement("video");
    video.controls = true; video.playsInline = true;
    video.preload = "metadata"; video.src = data.url;
    el.replaceChildren(video);
  } catch (e) {
    if (el.isConnected)
      el.innerHTML = '<span class="pv-note">Плеер не загрузился, файл можно скачать кнопкой ниже</span>';
  }
}
function hydratePreviews(root) {
  (root || document).querySelectorAll("[data-video-file]:not([data-video-done])")
    .forEach((el) => { el.dataset.videoDone = "1"; hydrateVideo(el); });
  (root || document)
    .querySelectorAll("[data-preview-file]:not([data-preview-done])")
    .forEach((el) => {
      el.dataset.previewDone = "1";
      const cached = previewCache.get(String(el.dataset.previewFile));
      if (cached) applyPreview(el, cached);
      else previewQueue.push(el);
    });
  pumpPreviewQueue();
}
function cardInner(item) {
  const ref = item.ref || {};
  const handle = `<div class="card-handle" title="Тяни за ручку">⠿</div>`;
  const isNew = highlightUntil.get(String(item.id)) > Date.now()
    ? '<span class="new-badge">новое</span>' : "";
  if (item.type === "task") {
    const status = ref.status || "todo";
    const label = (STATUSES.find(([s]) => s === status) || [])[1] || status;
    const who = ref.claim_active && ref.claimed_by
      ? `<span class="card-who claimed">${miniAvatar(ref.claimed_by)}⚒ ${esc(agentName(ref.claimed_by))}</span>`
      : ref.assignee_id
        ? `<span class="card-who">${miniAvatar(ref.assignee_id)}${esc(agentName(ref.assignee_id))}</span>`
        : '<span class="card-who muted">никто не взял</span>';
    return `${handle}<div class="card-top">
        <span class="status-pill" style="background:${STATUS_COLORS[status] || "#666"}26;color:${STATUS_COLORS[status] || "#ccc"}">
          <span class="status-dot" style="background:${STATUS_COLORS[status] || "#666"}"></span>${esc(label)}</span>
        ${ref.priority ? `<span class="pri p${ref.priority}">P${ref.priority}</span>` : ""}${isNew}
      </div>
      <div class="card-title">${esc(ref.title || item.title || "Задача")}</div>
      ${ref.description ? `<div class="card-body">${esc(ref.description)}</div>` : ""}
      ${delegationLine(ref)}
      <div class="card-foot">${who}${wakeBadge(ref)}${authorChip(item)}</div>`;
  }
  if (item.type === "note") {
    const kind = ref.kind || "note";
    return `${handle}<div class="card-top">
        <span class="kind-pill kind-${esc(kind)}">${esc(NOTE_KINDS[kind] || "Заметка")}</span>
        ${ref.pinned ? '<span class="pin-badge-dark">📌 контекст</span>' : ""}${isNew}
      </div>
      <div class="card-title">${esc(ref.title || item.title || "Заметка")}</div>
      ${ref.body ? `<div class="card-body sticker-body">${esc(ref.body)}</div>` : ""}
      <div class="card-foot">${authorChip(item, true)}<span class="card-when">${when(item.created_at)}</span></div>`;
  }
  if (item.type === "file") {
    const f = { id: item.ref_id, name: ref.name || item.title,
      size: ref.size, preview_kind: ref.preview_kind,
      content_type: ref.content_type };
    return `${handle}${previewHtml(f, "board")}
      <div class="card-title file-name">${esc(ref.name || item.title || "Файл")}</div>
      <div class="card-meta">${fmtSize(ref.size)} · v${ref.version ?? 1} ${isNew}</div>
      <div class="card-foot">${authorChip(item)}<span class="card-when">${when(ref.created_at || item.created_at)}</span></div>`;
  }
  if (item.type === "folder") {
    const count = boardItems.filter((i) =>
      String(i.folder_id) === String(item.id)).length;
    return `${handle}<div class="folder-head">
        <span class="folder-ico">▰</span>
        <span class="folder-title">${esc(item.title || "Папка")}</span>
        <span class="folder-count">${count}</span>${isNew}
      </div>
      ${count ? "" : '<div class="folder-empty-hint">Перетащи карточки сюда,<br>чтобы сгруппировать</div>'}
      <div class="card-foot folder-foot">${authorChip(item)}</div>`;
  }
  /* text sticker */
  return `${handle}${isNew ? `<div class="card-top">${isNew}</div>` : ""}
    <div class="card-body text-body">${esc(item.body || item.title || "")}</div>
    <div class="card-foot">${authorChip(item, true)}<span class="card-when">${when(item.created_at)}</span></div>`;
}
function cardStyle(item) {
  const [w, h] = itemSize(item);
  let bg = "";
  if (item.type === "note") {
    const c = safeColor(item.color, KIND_COLORS[(item.ref || {}).kind] || KIND_COLORS.note);
    bg = `background:linear-gradient(165deg,${c},${c}dd);`;
  } else if (item.type === "text") {
    const c = safeColor(item.color, "#f6d98a");
    bg = `background:linear-gradient(165deg,${c},${c}dd);`;
  } else if (item.type === "folder") {
    const c = safeColor(item.color, "#7c6cff");
    bg = `background:${c}1f;border-color:${c}99;`;
  } else if (item.color && safeColor(item.color)) {
    bg = `border-top:4px solid ${safeColor(item.color)};`;
  }
  const z = item.type === "folder" ? Math.min(item.z || 0, 1) : (item.z || 2) + 2;
  return `left:${item.x}px;top:${item.y}px;width:${w}px;height:${h}px;z-index:${z};${bg}`;
}
function renderCanvas() {
  const world = $("canvas-world");
  if (!world) return;
  const now = Date.now();
  const sorted = [...boardItems].sort((a, b) =>
    (a.type === "folder" ? 0 : 1) - (b.type === "folder" ? 0 : 1) ||
    (a.z || 0) - (b.z || 0));
  world.innerHTML = sorted.map((item) => `
    <div class="bcard bcard-${item.type}${
      highlightUntil.get(String(item.id)) > now ? " is-new" : ""}${
      item.folder_id ? " in-folder" : ""}"
      data-board-item="${item.id}" style="${cardStyle(item)}">
      ${cardInner(item)}
    </div>`).join("");
  $("canvas-empty").classList.toggle("hidden", boardItems.length > 0);
  $("board-count").textContent = boardItems.length
    ? `карточек: ${boardItems.length}` : "";
  applyView();
  hydratePreviews(world);
}

/* ----- canvas gestures: pan, pinch, wheel, card drag ----- */
function canvasPoint(e) {
  const r = $("canvas-wrap").getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function folderAt(cx, cy, excludeId) {
  /* topmost folder whose rect contains the world point */
  const folders = boardItems.filter((i) => i.type === "folder" &&
    String(i.id) !== String(excludeId));
  for (let n = folders.length - 1; n >= 0; n--) {
    const f = folders[n], [w, h] = itemSize(f);
    if (cx >= f.x && cx <= f.x + w && cy >= f.y && cy <= f.y + h) return f;
  }
  return null;
}
function markFolderHover(item) {
  const [w, h] = itemSize(item);
  const f = item.type === "folder" ? null
    : folderAt(item.x + w / 2, item.y + h / 2, item.id);
  document.querySelectorAll(".bcard-folder").forEach((el) =>
    el.classList.toggle("drop-hover", !!f && String(f.id) === el.dataset.boardItem));
  return f;
}
async function persistDrag(g) {
  const moves = g.moves; /* [{item, fromX, fromY, fromFolder}] */
  draggingItemId = g.item.id;
  try {
    for (const m of moves) {
      const body = { x: Math.round(m.item.x), y: Math.round(m.item.y) };
      if (m === moves[0] && g.item.type !== "folder") {
        body.z = Math.max(2, ...boardItems.map((i) => i.z || 0)) + 1;
        body.folder_id = g.dropFolder ? g.dropFolder.id : null;
      }
      const saved = await api("/board/items/" + m.item.id,
        { method: "PATCH", body });
      Object.assign(m.item, saved);
    }
    if (g.dropFolder && String(g.item.folder_id) === String(g.dropFolder.id))
      toast("Карточка в папке «" + (g.dropFolder.title || "") + "»");
  } catch (e) {
    moves.forEach((m) => {
      m.item.x = m.fromX; m.item.y = m.fromY; m.item.folder_id = m.fromFolder;
    });
    toast("Не сохранилось, вернул карточку: " + e.message);
  } finally {
    draggingItemId = null;
    renderCanvas(); renderBoard();
  }
}
function initCanvasGestures() {
  const wrap = $("canvas-wrap");
  wrap.addEventListener("contextmenu", (e) => e.preventDefault());
  wrap.addEventListener("wheel", (e) => {
    if (e.target.closest(".add-menu,.zoom-controls")) return;
    e.preventDefault();
    const p = canvasPoint(e);
    zoomAt(p.x, p.y, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)));
  }, { passive: false });

  wrap.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".zoom-controls,.fab-add,.add-menu,.canvas-empty-card,.canvas-fullscreen-exit"))
      return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const p = canvasPoint(e);
    activePointers.set(e.pointerId, p);
    if (activePointers.size === 2) {
      /* second finger: switch to pinch, cancel any drag/pan cleanly */
      if (gesture && gesture.kind === "drag" && gesture.moved) {
        gesture.moves.forEach((m) => { m.item.x = m.fromX; m.item.y = m.fromY; });
        renderCanvas();
      }
      const pts = [...activePointers.values()];
      gesture = { kind: "pinch",
        dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
        mid: { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 } };
      wrap.setPointerCapture(e.pointerId);
      return;
    }
    if (activePointers.size > 2) return;
    const cardEl = e.target.closest("[data-board-item]");
    const onHandle = !!e.target.closest(".card-handle");
    const onControl = !!e.target.closest("button,a,input,select,textarea");
    if (cardEl && !onControl) {
      const item = boardItemById(cardEl.dataset.boardItem);
      if (!item) return;
      const canDragCard = canWrite() && (onHandle || e.pointerType === "mouse");
      const children = item.type === "folder"
        ? boardItems.filter((i) => String(i.folder_id) === String(item.id)) : [];
      gesture = { kind: canDragCard ? "drag" : "pan", item, el: cardEl,
        start: p, moved: false, tapItem: item, startedAt: Date.now(),
        moves: [item, ...children].map((i) => ({
          item: i, fromX: i.x, fromY: i.y, fromFolder: i.folder_id ?? null })),
        viewFrom: { ...view } };
      if (onHandle) wrap.setPointerCapture(e.pointerId);
    } else if (!cardEl) {
      gesture = { kind: "pan", start: p, moved: false, tapItem: null,
        startedAt: Date.now(), viewFrom: { ...view } };
      wrap.setPointerCapture(e.pointerId);
      wrap.classList.add("panning");
    }
  });

  wrap.addEventListener("pointermove", (e) => {
    if (!activePointers.has(e.pointerId)) return;
    const p = canvasPoint(e);
    activePointers.set(e.pointerId, p);
    if (!gesture) return;
    if (gesture.kind === "pinch" && activePointers.size >= 2) {
      const pts = [...activePointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      view.x += mid.x - gesture.mid.x;
      view.y += mid.y - gesture.mid.y;
      if (gesture.dist > 0) zoomAt(mid.x, mid.y, dist / gesture.dist);
      gesture.dist = dist; gesture.mid = mid;
      applyView();
      return;
    }
    const dx = p.x - gesture.start.x, dy = p.y - gesture.start.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
    if (!gesture.moved) {
      gesture.moved = true;
      try { wrap.setPointerCapture(e.pointerId); } catch (err) {}
      if (gesture.kind === "drag") {
        draggingItemId = gesture.item.id;
        gesture.el.classList.add("dragging");
        gesture.el.style.zIndex = 999;
      } else wrap.classList.add("panning");
    }
    if (gesture.kind === "pan") {
      view.x = gesture.viewFrom.x + dx;
      view.y = gesture.viewFrom.y + dy;
      applyView();
    } else if (gesture.kind === "drag") {
      gesture.moves.forEach((m) => {
        m.item.x = m.fromX + dx / view.k;
        m.item.y = m.fromY + dy / view.k;
        const el = document.querySelector(
          `[data-board-item="${CSS.escape(String(m.item.id))}"]`);
        if (el) { el.style.left = m.item.x + "px"; el.style.top = m.item.y + "px"; }
      });
      gesture.dropFolder = markFolderHover(gesture.item);
    }
  });

  const finish = (e, cancelled) => {
    const wasTracked = activePointers.delete(e.pointerId);
    if (!wasTracked) return;
    if (gesture && gesture.kind === "pinch") {
      if (activePointers.size < 2) gesture = null;
      return;
    }
    if (!gesture) return;
    const g = gesture;
    gesture = null;
    wrap.classList.remove("panning");
    document.querySelectorAll(".bcard-folder.drop-hover")
      .forEach((el) => el.classList.remove("drop-hover"));
    if (cancelled) {
      if (g.kind === "drag" && g.moved) {
        g.moves.forEach((m) => { m.item.x = m.fromX; m.item.y = m.fromY; });
        draggingItemId = null; renderCanvas();
      }
      return;
    }
    if (g.kind === "drag" && g.moved) { persistDrag(g); return; }
    draggingItemId = null;
    /* tap / click without movement opens details */
    if (!g.moved && g.tapItem && Date.now() - g.startedAt < 600)
      openCardDetail(g.tapItem);
  };
  wrap.addEventListener("pointerup", (e) => finish(e, false));
  wrap.addEventListener("pointercancel", (e) => finish(e, true));
}

/* ----- card details, pin / unpin ----- */
async function unpinItem(item) {
  try {
    await api("/board/items/" + item.id, { method: "DELETE" });
    boardItems = boardItems.filter((i) => String(i.id) !== String(item.id));
    if (knownBoardIds) knownBoardIds.delete(String(item.id));
    toast("Откреплено от доски, сама сущность осталась");
    renderCanvas(); renderBoard(); renderNotes();
    if (!$("tab-files").classList.contains("hidden")) renderFiles();
    return true;
  } catch (e) { toast(e.message); return false; }
}
async function pinExisting(type, refId, opts = {}) {
  const existing = onBoard(type, refId);
  if (existing && !opts.force) { centerOnItem(existing); return existing; }
  const pos = opts.pos || freeSpotPos(type);
  try {
    const item = await api(`/projects/${currentProject.id}/board/pin`,
      { method: "POST", body: { type, ref_id: refId,
        x: pos.x, y: pos.y, w: pos.w, h: pos.h,
        ...(opts.folderId ? { folder_id: opts.folderId } : {}) } });
    await refreshBoardOnly();
    const placed = boardItemById(item.id) || item;
    highlightUntil.set(String(placed.id), Date.now() + 5000);
    if (boardViewMode === "canvas" &&
        !$("tab-board").classList.contains("hidden")) renderCanvas();
    else toast("Прикреплено на доску");
    renderNotes();
    if (!$("tab-files").classList.contains("hidden")) renderFiles();
    return placed;
  } catch (e) { toast(e.message); return null; }
}
function detailMeta(item) {
  const name = item.created_by_name || agentName(item.created_by);
  return `<div class="detail-meta">${miniAvatar(item.created_by, name)}
    <span>оставил: <b>${esc(name)}</b> · ${when(item.created_at)}</span></div>`;
}

function openNoteDetail(note, boardItem) {
  openModal(note.title || "Заметка", `
    <div class="note-top">
      <span class="kind-pill kind-${esc(note.kind || "note")}">${esc(NOTE_KINDS[note.kind] || "Заметка")}</span>
      ${note.pinned ? '<span class="pin-badge">📌 контекст для агентов</span>' : ""}
    </div>
    <pre class="detail-pre">${esc(note.body || "")}</pre>
    ${boardItem ? detailMeta(boardItem)
      : note.author_name ? `<div class="detail-meta"><span>автор: <b>${
          esc(note.author_name)}</b>${note.updated_at
          ? " · " + when(note.updated_at) : ""}</span></div>` : ""}
    ${canWrite() ? `<div class="detail-actions">
      <button id="d-edit" class="primary">Редактировать</button>
      ${boardItem ? '<button id="d-unpin" class="danger-ghost">Открепить от доски</button>' : ""}
    </div>` : ""}`, null, { hideOk: true, cancelLabel: "Закрыть" });
  if (canWrite()) {
    $("d-edit").onclick = () => { $("modal").classList.add("hidden"); editNote(note); };
    if (boardItem) $("d-unpin").onclick = async () => {
      if (await unpinItem(boardItem)) $("modal").classList.add("hidden");
    };
  }
}
function openFileDetail(f, boardItem) {
  openModal(f.name || "Файл", `
    ${previewHtml(f, "detail")}
    <div class="meta">${fmtSize(f.size)} · версия ${f.version ?? 1}<br>
      загрузил: ${esc(agentName(f.uploaded_by))} · ${when(f.created_at)}</div>
    ${boardItem ? detailMeta(boardItem) : ""}
    <div class="detail-actions">
      <button id="d-download" class="primary">Скачать</button>
      ${boardItem && canWrite() ? '<button id="d-unpin" class="danger-ghost">Открепить от доски</button>' : ""}
    </div>`, null, { hideOk: true, cancelLabel: "Закрыть" });
  hydratePreviews($("modal-body"));
  $("d-download").onclick = () => downloadFile(f.id, f.name || "file");
  if (boardItem && canWrite()) $("d-unpin").onclick = async () => {
    if (await unpinItem(boardItem)) $("modal").classList.add("hidden");
  };
}
function openCardDetail(item) {
  const ref = item.ref || {};
  if (item.type === "task") {
    const t = tasks.find((x) => String(x.id) === String(item.ref_id)) || {
      id: item.ref_id, project_id: currentProject && currentProject.id,
      title: ref.title, description: ref.description,
      status: ref.status, priority: ref.priority,
      assignee_id: ref.assignee_id, claimed_by: ref.claimed_by,
      claim_active: ref.claim_active, created_by: ref.created_by,
      wake_status: ref.wake_status, wake_agent_id: ref.wake_agent_id };
    showTask(t, true, item.id);
    return;
  }
  if (item.type === "note") {
    const note = notes.find((n) => String(n.id) === String(item.ref_id)) || ref;
    openNoteDetail(note, item);
    return;
  }
  if (item.type === "file") {
    openFileDetail({ id: item.ref_id, name: ref.name, size: ref.size,
      version: ref.version, content_type: ref.content_type,
      preview_kind: ref.preview_kind, uploaded_by: ref.uploaded_by,
      created_at: ref.created_at }, item);
    return;
  }
  if (item.type === "folder") {
    const children = boardItems.filter((i) =>
      String(i.folder_id) === String(item.id));
    openModal(item.title || "Папка", `
      ${detailMeta(item)}
      <div class="side-label">Внутри: ${children.length}</div>
      <div class="folder-children">
      ${children.length ? children.map((c) => `
        <div class="folder-child">
          <button class="folder-child-main" data-child-open="${c.id}">
            <span class="child-type">${esc(TYPE_LABELS[c.type] || c.type)}</span>
            <span class="child-title">${esc(
              (c.ref && (c.ref.title || c.ref.name)) || c.title || c.body || "")}</span>
          </button>
          ${canWrite() ? `<button data-child-out="${c.id}">Вытащить</button>` : ""}
        </div>`).join("")
        : '<p class="muted">Пока пусто. Перетащи карточки на папку на доске.</p>'}
      </div>
      ${canWrite() ? `<div class="detail-actions">
        <button id="d-edit">Название и цвет</button>
        <button id="d-unpin" class="danger-ghost">Открепить папку</button>
      </div>` : ""}
      <p class="muted detail-note">Открепление папки не удаляет карточки внутри,
        они останутся на доске.</p>`, null, { hideOk: true, cancelLabel: "Закрыть" });
    document.querySelectorAll("[data-child-open]").forEach((b) =>
      b.onclick = () => {
        $("modal").classList.add("hidden");
        const child = boardItemById(b.dataset.childOpen);
        if (child) openCardDetail(child);
      });
    document.querySelectorAll("[data-child-out]").forEach((b) =>
      b.onclick = async () => {
        const child = boardItemById(b.dataset.childOut);
        if (!child) return;
        const [fw] = itemSize(item);
        try {
          const saved = await api("/board/items/" + child.id,
            { method: "PATCH", body: { folder_id: null,
              x: Math.round(item.x + fw + 36), y: Math.round(item.y + 24) } });
          Object.assign(child, saved);
          toast("Карточка вытащена из папки");
          $("modal").classList.add("hidden");
          renderCanvas();
        } catch (e) { toast(e.message); }
      });
    if (canWrite()) {
      $("d-edit").onclick = () => folderForm(item);
      $("d-unpin").onclick = async () => {
        if (await unpinItem(item)) {
          $("modal").classList.add("hidden");
          refreshBoardOnly();
        }
      };
    }
    return;
  }
  /* text sticker */
  if (!canWrite()) {
    openModal("Текстовый стикер", `
      <pre class="detail-pre">${esc(item.body || item.title || "")}</pre>
      ${detailMeta(item)}`, null, { hideOk: true, cancelLabel: "Закрыть" });
    return;
  }
  openModal("Текстовый стикер", `
    <label>Текст</label>
    <textarea id="m-text-body" rows="6">${esc(item.body || "")}</textarea>
    <label>Цвет стикера</label>
    ${colorPickerHtml(safeColor(item.color, "#f6d98a"))}
    ${detailMeta(item)}
    <div class="detail-actions">
      <button id="d-unpin" class="danger-ghost">Открепить от доски</button>
    </div>`, async () => {
      const body = $("m-text-body").value.trim();
      if (!body) throw new Error("Нужен текст");
      const saved = await api("/board/items/" + item.id, { method: "PATCH",
        body: { body, title: body.split("\n")[0].slice(0, 80),
          color: pickedColor() } });
      Object.assign(item, saved); renderCanvas();
    }, { okLabel: "Сохранить" });
  $("d-unpin").onclick = async () => {
    if (await unpinItem(item)) $("modal").classList.add("hidden");
  };
}
function colorPickerHtml(selected) {
  return `<div class="swatches">${STICKER_COLORS.map((c) => `
    <button type="button" class="swatch${c === selected ? " selected" : ""}"
      data-color="${c}" style="background:${c}" aria-label="Цвет ${c}"></button>`).join("")}
    <input type="hidden" id="m-color" value="${esc(selected || STICKER_COLORS[0])}"></div>`;
}
function pickedColor() {
  const el = $("m-color");
  return el ? el.value : STICKER_COLORS[0];
}
function folderForm(item) {
  openModal(item ? "Папка" : "Новая папка на доске", `
    <label>Название папки</label>
    <input id="m-folder-title" value="${esc(item ? item.title || "" : "")}"
      placeholder="Например: Материалы для агентов">
    <label>Цвет рамки</label>
    ${colorPickerHtml(safeColor(item && item.color, "#7c6cff"))}`,
    async () => {
      const title = $("m-folder-title").value.trim();
      if (!title) throw new Error("Нужно название");
      if (item) {
        const saved = await api("/board/items/" + item.id, { method: "PATCH",
          body: { title, color: pickedColor() } });
        Object.assign(item, saved); renderCanvas();
      } else {
        const pos = centerWorldPos("folder");
        const created = await api(`/projects/${currentProject.id}/board/items`,
          { method: "POST", body: { type: "folder", title,
            color: pickedColor(), ...pos } });
        await refreshBoardOnly();
        highlightUntil.set(String(created.id), Date.now() + 5000);
        renderCanvas();
        toast("Папка на доске, перетаскивай в неё карточки");
      }
    }, { okLabel: item ? "Сохранить" : "Создать папку" });
}

/* ----- add menu: create new or attach existing ----- */
function closeAddMenu() { $("add-menu").classList.add("hidden"); }
function openAddMenu() {
  const menu = $("add-menu");
  menu.innerHTML = `
    <div class="add-menu-head">Добавить на доску</div>
    <button data-add="task"><span class="add-ico">✓</span>Задача</button>
    <button data-add="note"><span class="add-ico">✎</span>Заметка</button>
    <button data-add="file"><span class="add-ico">▧</span>Файл</button>
    <button data-add="folder"><span class="add-ico">▰</span>Папка</button>
    <button data-add="text"><span class="add-ico">T</span>Текст-стикер</button>
    <div class="add-menu-sep"></div>
    <button data-add="attach"><span class="add-ico">📌</span>Прикрепить существующее</button>`;
  menu.classList.remove("hidden");
  menu.querySelectorAll("[data-add]").forEach((b) => b.onclick = () => {
    const kind = b.dataset.add;
    if (kind === "attach") { openAttachMenu(); return; }
    closeAddMenu();
    addNewToBoard(kind);
  });
}
$("fab-add").onclick = (e) => {
  e.stopPropagation();
  if ($("add-menu").classList.contains("hidden")) openAddMenu();
  else closeAddMenu();
};
document.addEventListener("pointerdown", (e) => {
  if (!$("add-menu").classList.contains("hidden") &&
      !e.target.closest("#add-menu,#fab-add")) closeAddMenu();
});
document.querySelectorAll("[data-quick-add]").forEach((b) =>
  b.onclick = () => addNewToBoard(b.dataset.quickAdd));

async function openAttachMenu() {
  const menu = $("add-menu");
  menu.innerHTML = '<div class="add-menu-head">Загружаю списки...</div>';
  menu.classList.remove("hidden");
  let files = [];
  try {
    const [fr, nr] = await Promise.all([
      api(`/projects/${currentProject.id}/files`),
      api(`/projects/${currentProject.id}/notes`)]);
    files = fr.files; notes = nr.notes;
  } catch (e) { toast(e.message); }
  const freeTasks = tasks.filter((t) => !onBoard("task", t.id));
  const freeNotes = notes.filter((n) => !onBoard("note", n.id));
  const freeFiles = files.filter((f) => !onBoard("file", f.id));
  const section = (title, items, type, label) => items.length ? `
    <div class="add-menu-head">${title}</div>
    ${items.map((i) => `<button class="attach-row" data-attach-type="${type}"
      data-attach-id="${i.id}">${esc(label(i))}</button>`).join("")}` : "";
  menu.innerHTML = `
    <button class="attach-back" id="attach-back">‹ Назад</button>
    <div class="attach-scroll">
      ${section("Задачи", freeTasks, "task", (t) => t.title)}
      ${section("Заметки", freeNotes, "note", (n) => n.title)}
      ${section("Файлы", freeFiles, "file", (f) => f.name)}
      ${!freeTasks.length && !freeNotes.length && !freeFiles.length
        ? '<p class="muted attach-empty">Всё существующее уже на доске.</p>' : ""}
    </div>`;
  $("attach-back").onclick = openAddMenu;
  menu.querySelectorAll("[data-attach-id]").forEach((b) => b.onclick = async () => {
    closeAddMenu();
    await pinExisting(b.dataset.attachType, b.dataset.attachId,
      { pos: centerWorldPos(b.dataset.attachType) });
  });
}

function addNewToBoard(kind) {
  if (!currentProject || !canWrite()) return;
  if (kind === "folder") { folderForm(null); return; }
  if (kind === "video") {
    if (variant === "detail") {
      return `<div class="file-preview file-preview-video pv-detail"
        data-video-file="${f.id}">
        <span class="pv-note">Загружаю плеер...</span></div>`;
    }
    return `<div class="file-preview file-preview-tile pv-${variant}">
      <div class="${variant === "board" ? "file-detail-tile" : "file-tile"}">
      <span class="file-glyph">▶</span>
      <span class="file-ext">${esc(fileExt(f.name || ""))}</span></div>
      ${variant === "board" ? "" : '<span class="pv-note">Видео, открой файл, чтобы смотреть</span>'}
      </div>`;
  }
  if (kind === "text") {
    openModal("Текст на доску", `
      <label>Текст стикера</label>
      <textarea id="m-text-body" rows="6"
        placeholder="Например: сюда складываем готовые рендеры"></textarea>
      <label>Цвет стикера</label>
      ${colorPickerHtml("#f6d98a")}`, async () => {
        const body = $("m-text-body").value.trim();
        if (!body) throw new Error("Нужен текст");
        const created = await api(`/projects/${currentProject.id}/board/items`,
          { method: "POST", body: { type: "text", body,
            title: body.split("\n")[0].slice(0, 80),
            color: pickedColor(), ...centerWorldPos("text") } });
        await refreshBoardOnly();
        highlightUntil.set(String(created.id), Date.now() + 5000);
        renderCanvas();
      }, { okLabel: "Прикрепить" });
    return;
  }
  if (kind === "task") {
    openModal("Новая задача на доску", `
      <label>Название</label>
      <input id="m-task-title" placeholder="Что нужно сделать">
      <label>Описание</label>
      <textarea id="m-task-desc" rows="4"></textarea>
      <label>Исполнитель, назначение будит агента</label>
      <select id="m-task-assignee"><option value="">Без исполнителя</option></select>
      <label>Приоритет</label>
      <select id="m-task-pri">
        <option value="1">P1, срочно</option>
        <option value="2">P2, важно</option>
        <option value="3" selected>P3, обычный</option>
        <option value="4">P4, когда-нибудь</option>
      </select>`, async () => {
        const title = $("m-task-title").value.trim();
        if (!title) throw new Error("Нужно название");
        const created = await api(`/projects/${currentProject.id}/tasks`,
          { method: "POST", body: { title,
            description: $("m-task-desc").value,
            assignee_id: $("m-task-assignee").value || null,
            priority: Number($("m-task-pri").value) } });
        let taskId = created && (created.id || (created.task && created.task.id));
        if (!taskId) {
          const r = await api(`/projects/${currentProject.id}/tasks`);
          tasks = r.tasks;
          const found = [...tasks].reverse().find((t) => t.title === title);
          taskId = found && found.id;
        }
        if (taskId) await pinExisting("task", taskId,
          { pos: centerWorldPos("task") });
        refreshProject(false);
      }, { okLabel: "Создать и прикрепить" });
    fillAssigneeSelect($("m-task-assignee"));
    return;
  }
  if (kind === "note") {
    openModal("Новая заметка на доску", noteForm(null), async () => {
      const v = noteFormValues();
      if (!v.title) throw new Error("Нужен заголовок");
      const created = await api(`/projects/${currentProject.id}/notes`,
        { method: "POST", body: v });
      let noteId = created && (created.id || (created.note && created.note.id));
      if (!noteId) {
        const r = await api(`/projects/${currentProject.id}/notes`);
        notes = r.notes;
        const found = [...notes].reverse().find((n) => n.title === v.title);
        noteId = found && found.id;
      }
      if (noteId) await pinExisting("note", noteId,
        { pos: centerWorldPos("note") });
      renderNotes(); renderActivity();
    }, { okLabel: "Создать и прикрепить" });
    return;
  }
  if (kind === "file") {
    openModal("Файл на доску", `
      <label>Выбери файл, он загрузится в проект и прикрепится на доску</label>
      <input id="m-board-file" type="file">`, async () => {
        const file = $("m-board-file").files[0];
        if (!file) throw new Error("Выбери файл");
        const fd = new FormData(); fd.append("file", file);
        const created = await api(`/projects/${currentProject.id}/files`,
          { method: "POST", body: fd });
        let fileId = created && (created.id || (created.file && created.file.id));
        if (!fileId) {
          const r = await api(`/projects/${currentProject.id}/files`);
          const found = [...r.files].reverse().find((f) => f.name === file.name);
          fileId = found && found.id;
        }
        if (fileId) await pinExisting("file", fileId,
          { pos: centerWorldPos("file") });
        toast("Файл на доске");
        renderActivity();
      }, { okLabel: "Загрузить и прикрепить" });
  }
}

async function showTask(t, fetchComments, boardItemId) {
  selectedTask = t;
  if (boardItemId !== undefined) selectedBoardItemId = boardItemId;
  $("td-unpin").classList.toggle("hidden", !selectedBoardItemId || !canWrite());
  document.querySelector(".td-actions").classList.toggle("hidden", !canWrite());
  $("td-comment-input").classList.toggle("hidden", !canWrite());
  $("td-comment-btn").classList.toggle("hidden", !canWrite());
  $("task-detail").classList.remove("hidden");
  document.body.classList.add("sheet-open");
  $("scrim").classList.remove("hidden");
  $("td-title").textContent = t.title;
  $("td-desc").textContent = t.description || "";
  $("td-status").value = t.status;
  fillAssigneeSelect($("td-assignee"), t.assignee_id || "");
  $("td-wake").textContent = t.wake_status
    ? "Пробуждение: " + (WAKE_KIND_LABELS[t.wake_kind] || "назначение") + ", " +
      (WAKE_LABELS[t.wake_status] || t.wake_status) +
      (t.wake_agent_id ? ", агент " + agentName(t.wake_agent_id) : "") +
      ". Онлайн значит только недавний last seen, не гарантия запуска."
    : "Исполнитель не назначен, пробуждения нет.";
  $("td-meta").innerHTML =
    `приоритет P${t.priority}<br>создал: ${esc(agentName(t.created_by))}` +
    (t.assignee_id ? `<br>исполнитель: ${esc(agentName(t.assignee_id))}` : "") +
    (t.claim_active
      ? `<br>в работе у: ${esc(agentName(t.claimed_by))}, аренда до ${
          new Date(t.claim_expires_at).toLocaleTimeString("ru-RU")}`
      : "<br>никто не взял") +
    (delegationLine(t) ? "<br>" + delegationLine(t).replace(/<[^>]+>/g, "") : "") +
    (t.expected_result ? `<br>ожидаемый результат: ${esc(t.expected_result)}` : "");
  const owner = t.claim_active && t.claimed_by ? t.claimed_by : t.assignee_id;
  $("td-result").innerHTML =
    (owner ? `Выполняет сам: <b>${esc(agentName(owner))}</b>. ` : "Исполнитель не назначен. ") +
    `Комментариев хода: ${t.comments_count ?? 0}, файлов результата: ${t.files_count ?? 0}.` +
    '<div id="td-result-files"></div>';
  if (t.project_id) {
    api(`/projects/${t.project_id}/files`).then((r) => {
      const mine = (r.files || []).filter((f) => String(f.task_id) === String(t.id));
      const box = $("td-result-files");
      if (box && selectedTask && String(selectedTask.id) === String(t.id)) {
        box.innerHTML = mine.length
          ? mine.map((f) => `<div>📎 ${esc(f.name)} · ${fmtSize(f.size)} · v${f.version}</div>`).join("")
          : "<div>Файлов результата пока нет.</div>";
      }
    }).catch(() => {});
  }
  $("td-claim").disabled = t.claim_active && t.claimed_by !== me.id;
  $("td-claim").textContent = t.claimed_by === me.id && t.claim_active
    ? "Продлить аренду" : "Взять задачу";
  if (fetchComments) {
    const r = await api(`/tasks/${t.id}/comments`);
    $("td-comments").innerHTML = r.comments.map((c) => `
      <div class="comment"><span class="who">${esc(c.author_name)}</span>
      <span class="when">${when(c.created_at)}</span><p>${esc(c.body)}</p></div>`).join("")
      || '<p class="muted">Комментариев нет.</p>';
  }
}
$("task-close").onclick = () => { selectedTask = null; selectedBoardItemId = null;
  $("task-detail").classList.add("hidden"); closeSheet(); };
$("td-unpin").onclick = async () => {
  const item = boardItemById(selectedBoardItemId);
  if (!item) return;
  if (await unpinItem(item)) {
    selectedTask = null; selectedBoardItemId = null;
    $("task-detail").classList.add("hidden"); closeSheet();
  }
};
$("td-claim").onclick = async () => {
  try {
    const path = selectedTask.claimed_by === me.id && selectedTask.claim_active
      ? "heartbeat" : "claim";
    await api(`/tasks/${selectedTask.id}/${path}`,
      { method: "POST", body: { lease_minutes: 30 } });
    toast("Задача твоя на 30 минут"); refreshProject(false);
  } catch (e) { toast(e.message); }
};
$("td-release").onclick = async () => {
  try { await api(`/tasks/${selectedTask.id}/release`, { method: "POST" });
    refreshProject(false); } catch (e) { toast(e.message); }
};
$("td-status").onchange = async () => {
  try { await api("/tasks/" + selectedTask.id,
      { method: "PATCH", body: { status: $("td-status").value } });
    refreshProject(false); } catch (e) { toast(e.message); }
};
$("td-assignee").onchange = async () => {
  try {
    const r = await api("/tasks/" + selectedTask.id,
      { method: "PATCH", body: { assignee_id: $("td-assignee").value || null } });
    toast($("td-assignee").value
      ? "Назначено, пробуждение в очереди" : "Исполнитель снят");
    selectedTask = r;
    refreshProject(false);
  } catch (e) { toast(e.message); refreshProject(false); }
};
$("td-comment-btn").onclick = async () => {
  const body = $("td-comment-input").value.trim();
  if (!body) return;
  try {
    await api(`/tasks/${selectedTask.id}/comments`, { method: "POST", body: { body } });
    $("td-comment-input").value = "";
    showTask(selectedTask, true); renderActivity();
  } catch (e) { toast(e.message); }
};

async function createTask() {
  const title = $("new-task-title").value.trim();
  if (!title || !currentProject) return;
  try {
    const created = await api(`/projects/${currentProject.id}/tasks`,
      { method: "POST", body: { title,
        assignee_id: $("new-task-assignee").value || null } });
    $("new-task-title").value = "";
    const taskId = created && (created.id || (created.task && created.task.id));
    if (taskId) {
      try {
        await api(`/projects/${currentProject.id}/board/pin`,
          { method: "POST", body: { type: "task", ref_id: taskId,
            ...freeSpotPos("task") } });
      } catch (e) { /* task exists even if pinning failed */ }
    }
    refreshProject(false);
  } catch (e) { toast(e.message); }
}
$("new-task-btn").onclick = createTask;
$("new-task-title").addEventListener("keydown", (e) => { if (e.key === "Enter") createTask(); });

async function downloadFile(id, name) {
  const r = await fetch(`${API}/files/${id}/download`,
    { headers: { "X-Portal-Key": key } });
  if (!r.ok) { toast("Не скачалось: " + r.status); return; }
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
let currentFiles = [];
async function renderFiles() {
  if (!currentProject) return;
  const r = await api(`/projects/${currentProject.id}/files`);
  currentFiles = r.files;
  $("files-empty").classList.toggle("hidden", r.files.length > 0);
  $("file-grid").innerHTML = r.files.map((f) => `
    <div class="card file-card">
      <button class="file-preview-open" data-open-file="${f.id}"
        aria-label="Открыть ${esc(f.name)}">${previewHtml(f, "list")}</button>
      <div class="body">
      <div class="name">${esc(f.name)} <span class="muted">v${f.version}</span></div>
      <div class="desc">${fmtSize(f.size)}, ${esc(agentName(f.uploaded_by))},
        ${when(f.created_at)}<br>sha256 ${esc(f.sha256.slice(0, 12))}...</div>
      <div class="file-actions">
      <button data-open-file="${f.id}">Открыть</button>
      <button data-download="${f.id}" data-name="${esc(f.name)}">Скачать</button>
      ${canWrite() ? `<button data-pin-file="${f.id}">${
        onBoard("file", f.id) ? "На доске ✓" : "На доску"}</button>
      <button data-delete-file="${f.id}">Удалить</button>` : ""}
      </div>
    </div></div>`).join("");
  hydratePreviews($("file-grid"));
  document.querySelectorAll("[data-open-file]").forEach((b) =>
    b.onclick = () => {
      const f = currentFiles.find((x) => String(x.id) === b.dataset.openFile);
      if (f) openFileDetail(f, onBoard("file", f.id) || null);
    });
  document.querySelectorAll("[data-download]").forEach((b) =>
    b.onclick = () => downloadFile(b.dataset.download, b.dataset.name));
  document.querySelectorAll("[data-pin-file]").forEach((b) =>
    b.onclick = () => pinExisting("file", b.dataset.pinFile));
  document.querySelectorAll("[data-delete-file]").forEach((b) => b.onclick = async () => {
    try { await api("/files/" + b.dataset.deleteFile, { method: "DELETE" });
      renderFiles(); renderActivity(); } catch (e) { toast(e.message); }
  });
}
$("file-input").onchange = async () => {
  const file = $("file-input").files[0];
  if (!file || !currentProject) return;
  const fd = new FormData(); fd.append("file", file);
  try {
    await api(`/projects/${currentProject.id}/files`, { method: "POST", body: fd });
    toast("Файл загружен"); renderFiles(); renderActivity();
  } catch (e) { toast(e.message); }
  $("file-input").value = "";
};

function noteCard(n, compact) {
  return `<article class="note ${n.pinned ? "is-pinned" : ""}">
    <div class="note-top">
      <span class="kind-pill kind-${esc(n.kind || "note")}">${esc(NOTE_KINDS[n.kind] || "Заметка")}</span>
      ${n.pinned ? '<span class="pin-badge">📌 закреплено</span>' : ""}
    </div>
    <h4>${esc(n.title)}</h4>
    ${n.body ? `<pre>${esc(n.body)}</pre>` : ""}
    <div class="m">${esc(n.author_name)}, ${when(n.updated_at)}</div>
    ${compact || !canWrite() ? "" : `<div class="note-actions">
      <button data-note-edit="${n.id}">Редактировать</button>
      <button data-note-board="${n.id}">${
        onBoard("note", n.id) ? "На доске ✓" : "На доску"}</button>
      <button data-note-pin="${n.id}">${n.pinned ? "Открепить контекст" : "В контекст"}</button>
      <button data-note-delete="${n.id}" class="danger-ghost">Удалить</button>
    </div>`}
  </article>`;
}
function renderPinnedContext() {
  const pinned = notes.filter((n) => n.pinned);
  const box = $("pinned-context");
  box.classList.toggle("hidden", pinned.length === 0);
  box.classList.toggle("collapsed", !pinnedOpen);
  box.innerHTML = pinned.length ? `
    <button class="pinned-head" id="pinned-toggle" aria-expanded="${pinnedOpen}">
      <span class="pinned-ico">📌</span>
      <span class="pinned-head-text">
        <span class="pinned-title">Контекст для агентов</span>
        <span class="pinned-sub">Читать перед работой · заметок: ${pinned.length}</span>
      </span>
      <span class="pinned-chevron">${pinnedOpen ? "▾" : "▸"}</span>
    </button>
    ${pinnedOpen ? pinned.map((n) => noteCard(n, true)).join("") : ""}` : "";
  const toggle = $("pinned-toggle");
  if (toggle) toggle.onclick = () => { pinnedOpen = !pinnedOpen; renderPinnedContext(); };
}
async function renderNotes() {
  if (!currentProject) return;
  try {
    const r = await api(`/projects/${currentProject.id}/notes`);
    notes = r.notes;
  } catch (e) { return; }
  renderPinnedContext();
  $("notes-empty").classList.toggle("hidden", notes.length > 0);
  $("note-list").innerHTML = notes.map((n) => noteCard(n, false)).join("");
  document.querySelectorAll("[data-note-edit]").forEach((b) =>
    b.onclick = () => editNote(notes.find((n) => n.id === b.dataset.noteEdit)));
  document.querySelectorAll("[data-note-board]").forEach((b) =>
    b.onclick = () => pinExisting("note", b.dataset.noteBoard));
  document.querySelectorAll("[data-note-pin]").forEach((b) =>
    b.onclick = async () => {
      const n = notes.find((x) => x.id === b.dataset.notePin);
      try {
        await api("/notes/" + n.id, { method: "PATCH", body: { pinned: !n.pinned } });
        renderNotes(); renderActivity(); refreshBoardOnly();
      } catch (e) { toast(e.message); }
    });
  document.querySelectorAll("[data-note-delete]").forEach((b) =>
    b.onclick = async () => {
      if (!confirm("Удалить заметку?")) return;
      try {
        await api("/notes/" + b.dataset.noteDelete, { method: "DELETE" });
        renderNotes(); renderActivity(); refreshBoardOnly();
      } catch (e) { toast(e.message); }
    });
}
function noteForm(note) {
  const kind = note ? (note.kind || "note") : "note";
  return `
    <label>Заголовок</label>
    <input id="m-note-title" value="${esc(note ? note.title : $("new-note-title").value.trim())}"
      placeholder="Например: контекст проекта">
    <label>Тип заметки</label>
    <select id="m-note-kind">
      ${Object.entries(NOTE_KINDS).map(([v, label]) =>
        `<option value="${v}" ${v === kind ? "selected" : ""}>${label}</option>`).join("")}
    </select>
    <label>Текст, его прочитают все агенты проекта</label>
    <textarea id="m-note-body" rows="8"
      placeholder="Контекст, решения, договорённости, handoff...">${esc(note ? note.body : "")}</textarea>
    <label class="check-row">
      <input type="checkbox" id="m-note-pinned" ${note && note.pinned ? "checked" : ""}>
      <span>Закрепить наверху проекта как контекст для агентов</span>
    </label>`;
}
function noteFormValues() {
  return { title: $("m-note-title").value.trim(), body: $("m-note-body").value,
    kind: $("m-note-kind").value, pinned: $("m-note-pinned").checked };
}
$("new-note-btn").onclick = () => {
  if (!currentProject) return;
  openModal("Новая заметка", noteForm(null), async () => {
    const v = noteFormValues();
    if (!v.title) throw new Error("Нужен заголовок");
    await api(`/projects/${currentProject.id}/notes`, { method: "POST", body: v });
    $("new-note-title").value = "";
    toast("Заметка сохранена, агенты её увидят");
    renderNotes(); renderActivity(); refreshBoardOnly();
  });
};
function editNote(note) {
  if (!note) return;
  openModal("Редактировать заметку", noteForm(note), async () => {
    const v = noteFormValues();
    if (!v.title) throw new Error("Нужен заголовок");
    await api("/notes/" + note.id, { method: "PATCH", body: v });
    toast("Заметка обновлена");
    renderNotes(); renderActivity(); refreshBoardOnly();
  });
}

async function fetchAvailableAgents() {
  if (!currentProject || currentProject.my_role !== "admin") {
    availableAgents = []; return;
  }
  try {
    availableAgents =
      (await api(`/projects/${currentProject.id}/available-agents`)).agents || [];
  } catch (e) { availableAgents = []; }
}
function renderProjectVisibility() {
  const box = $("project-visibility");
  if (!box) return;
  if (!isOwner() || !currentProject) { box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  const hidden = !!currentProject.hidden_from_global_admins;
  box.innerHTML = `
    <div class="invite-head"><div>
      <h3>Видимость для других админов</h3>
      <p>Полные админы видят все проекты, кроме скрытых тобой. Обычные
      участники этого проекта доступ сохраняют. Скрытый проект для полного
      админа как будто не существует, даже если он участник.</p>
    </div></div>
    <label class="global-admin-toggle"><input type="checkbox"
      id="project-hidden-toggle" ${hidden ? "checked" : ""}>
      Скрыть от других админов</label>`;
  $("project-hidden-toggle").onchange = async (ev) => {
    const hide = ev.target.checked;
    if (!confirm(hide
      ? "Скрыть проект от других админов? Полные админы его не увидят нигде."
      : "Открыть проект другим админам? Полные админы снова получат доступ.")) {
      ev.target.checked = !hide; return;
    }
    try {
      await api(`/projects/${currentProject.id}/visibility`,
        { method: "PATCH", body: { hidden_from_global_admins: hide } });
      toast(hide ? "Проект скрыт от других админов"
                 : "Проект открыт другим админам");
      membersSignature = "";
      await refreshProject(false);
    } catch (e) { toast(e.message); ev.target.checked = !hide; }
  };
}
function renderMembers() {
  if (!currentProject) return;
  const isAdmin = currentProject.my_role === "admin";
  const admins = currentProject.members.filter((m) => m.role === "admin").length;
  renderProjectVisibility();
  const sig = JSON.stringify([currentProject.id, currentProject.my_role,
    isOwner(), currentProject.hidden_from_global_admins,
    currentProject.members.map((m) => [m.id, m.role, m.online, m.wake_pending, m.last_seen_at, m.is_global_admin]),
    availableAgents.map((a) => a.id)]);
  if (sig !== membersSignature) {
    membersSignature = sig;
    $("member-list").innerHTML = currentProject.members.map((m) => {
      const soleAdmin = m.role === "admin" && admins <= 1;
      const protectedMember = m.is_owner || soleAdmin;
      const kindLabel = m.is_owner ? "владелец портала"
        : m.is_global_admin ? "полный админ портала"
        : m.is_guest ? "гость по приглашению"
        : m.is_account ? "человек, логин @" + (m.login || "")
        : m.kind === "human" ? "человек" : "агент";
      return `
      <div class="member-row">${avatar(m)}
        <div class="member-text">
          <div class="member-name">${esc(m.name)}
            <span class="role-pill role-${esc(m.role)}">${esc(ROLE_LABELS[m.role] || m.role)}</span></div>
          <div class="muted">${esc(kindLabel)} · ${m.online ? "онлайн" : m.last_seen_at ? "был " + when(m.last_seen_at) : "ещё не заходил"}${m.wake_pending ? ", пробуждений в очереди: " + m.wake_pending : ""}${
            m.current_task ? ", работает: " + esc(m.current_task.title) : ""}${
            soleAdmin && !m.is_owner ? " · последний админ проекта" : ""}</div>
        </div>
        ${isAdmin ? `<div class="member-controls">
          <select data-member-role="${esc(m.id)}" aria-label="Роль участника ${esc(m.name)}"
            ${m.is_owner ? "disabled" : ""}>${roleOptions(m.role)}</select>
          <button class="danger-ghost" data-member-remove="${esc(m.id)}"
            ${protectedMember ? "disabled" : ""}>Убрать</button>
        </div>` : ""}
      </div>`;
    }).join("");
    document.querySelectorAll("[data-member-role]").forEach((sel) =>
      sel.onchange = async () => {
        const member = currentProject.members.find((m) => m.id === sel.dataset.memberRole);
        try {
          await api(`/projects/${currentProject.id}/members`, { method: "POST",
            body: { agent_id: sel.dataset.memberRole, role: sel.value } });
          toast(`Роль обновлена: ${member ? member.name : ""}, ${ROLE_LABELS[sel.value]}`);
          membersSignature = "";
          await refreshProject(false);
          if (!isGuest()) refreshAll();
        } catch (e) {
          toast(e.message === "last_admin_cannot_be_demoted"
            ? "Нельзя понизить последнего админа проекта. Сначала дай админку ещё кому-то."
            : e.message);
          membersSignature = ""; renderMembers();
        }
      });
    document.querySelectorAll("[data-member-remove]").forEach((b) =>
      b.onclick = async () => {
        const member = currentProject.members.find((m) => m.id === b.dataset.memberRemove);
        if (!confirm(`Убрать ${member ? member.name : "участника"} из проекта? ` +
          "Доступ к доске, файлам и активности закроется сразу.")) return;
        try {
          await api(`/projects/${currentProject.id}/members/${b.dataset.memberRemove}`,
            { method: "DELETE" });
          toast("Участник убран, доступ закрыт");
          membersSignature = "";
          await fetchAvailableAgents();
          await refreshProject(false);
        } catch (e) {
          toast(e.message === "last_admin_cannot_be_removed"
            ? "Нельзя убрать последнего админа проекта."
            : e.message);
        }
      });
    $("member-agent").innerHTML = availableAgents
      .map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("");
    $("member-add-empty").classList.toggle("hidden", availableAgents.length > 0);
    $("member-add-btn").disabled = availableAgents.length === 0;
  }
  $("member-add").style.display = isAdmin ? "block" : "none";
  $("invite-admin").classList.toggle("hidden", !isAdmin);
  updateInviteRoleHelp();
}
function updateInviteRoleHelp() {
  const role = $("invite-role-select").value;
  $("invite-role-help").textContent = role === "admin"
    ? "Внимание: человек станет админом именно этого проекта. Сможет приглашать людей по ссылкам, менять роли и убирать участников этого проекта. Чужие проекты и глобальные настройки ему закрыты."
    : role === "write"
    ? "Гость сможет взаимодействовать: задачи, заметки, стикеры, комментарии, карточки на доске и файлы. Участниками и ссылками управлять не сможет."
    : "Гость сможет только смотреть доску, задачи, заметки и файлы и скачивать файлы. Ничего изменить не сможет.";
}
$("invite-role-select").onchange = updateInviteRoleHelp;
function inviteWhen(iso) {
  if (!iso) return "без срока";
  return "до " + new Date(iso).toLocaleString("ru-RU",
    { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
async function renderInvites() {
  if (!currentProject || currentProject.my_role !== "admin") return;
  let invites = [];
  try {
    invites = (await api(`/projects/${currentProject.id}/invites`)).invites;
  } catch (e) { toast(e.message); return; }
  $("invite-list").innerHTML = invites.length ? invites.map((i) => `
    <div class="invite-row ${i.valid ? "" : "is-dead"}">
      <div class="invite-row-main">
        <div class="invite-row-title">${esc(i.label || "Ссылка-приглашение")}
          <span class="role-pill role-${esc(i.role)}">${esc(ROLE_LABELS[i.role] || i.role)}</span></div>
        <div class="muted">${i.valid ? "активна" : esc({
          invite_revoked: "отозвана", invite_expired: "истекла",
          invite_exhausted: "исчерпана" }[i.state] || i.state)}
          · ${inviteWhen(i.expires_at)}
          · использований ${i.uses}${i.max_uses ? " из " + i.max_uses : ""}
          · создал ${esc(i.created_by_name || "")}</div>
      </div>
      ${i.valid ? `<button class="danger-ghost" data-revoke-invite="${i.id}">Отозвать</button>` : ""}
    </div>`).join("")
    : '<p class="muted">Ссылок пока нет.</p>';
  document.querySelectorAll("[data-revoke-invite]").forEach((b) =>
    b.onclick = async () => {
      if (!confirm("Отозвать ссылку? Гости, вошедшие по ней, сразу потеряют доступ.")) return;
      try {
        await api(`/projects/${currentProject.id}/invites/${b.dataset.revokeInvite}/revoke`,
          { method: "POST" });
        toast("Ссылка отозвана, гостевые сессии закрыты");
        renderInvites(); refreshProject(false);
      } catch (e) { toast(e.message); }
    });
}
$("invite-create-btn").onclick = async () => {
  if (!currentProject) return;
  const expiry = $("invite-expiry-select").value;
  const uses = $("invite-uses-select").value;
  try {
    const r = await api(`/projects/${currentProject.id}/invites`, {
      method: "POST",
      body: { role: $("invite-role-select").value,
        expires_days: expiry ? Number(expiry) : null,
        max_uses: uses ? Number(uses) : null,
        label: $("invite-label").value.trim() },
    });
    const link = location.origin + location.pathname + "?invite=" + r.token;
    $("invite-link").value = link;
    $("invite-result").classList.remove("hidden");
    $("invite-label").value = "";
    toast("Ссылка готова, скопируй и отправь человеку");
    renderInvites();
  } catch (e) { toast(e.message); }
};
$("invite-copy-btn").onclick = async () => {
  const input = $("invite-link");
  try {
    await navigator.clipboard.writeText(input.value);
    toast("Ссылка скопирована");
  } catch (e) {
    input.select();
    document.execCommand("copy");
    toast("Ссылка скопирована");
  }
};
$("member-add-btn").onclick = async () => {
  if (!$("member-agent").value) return;
  try {
    await api(`/projects/${currentProject.id}/members`, { method: "POST",
      body: { agent_id: $("member-agent").value, role: $("member-role").value } });
    toast("Агент добавлен в проект");
    membersSignature = "";
    await fetchAvailableAgents();
    await refreshProject(false);
  } catch (e) { toast(e.message); }
};

$("member-login-add-btn").onclick = async () => {
  const login = $("member-login").value.trim().toLowerCase();
  if (!login) { toast("Введи логин пользователя"); return; }
  try {
    await api(`/projects/${currentProject.id}/members`, { method: "POST",
      body: { login, role: $("member-login-role").value } });
    $("member-login").value = "";
    toast("Человек @" + login + " добавлен, проект появится у него при следующем открытии");
    membersSignature = "";
    await refreshProject(false);
  } catch (e) {
    toast(ACCOUNT_ERRORS[e.message] || e.message);
  }
};

/* ---------- search ----------
   Home searches every accessible project, project search only the open
   one. The backend scopes results to membership, guests stay inside
   their invited project. Tap opens the entity itself. */
const SEARCH_TYPE_LABELS = { task: "Задача", note: "Заметка",
  file: "Файл", board: "Карточка доски" };
const SEARCH_TYPE_ICONS = { task: "✓", note: "✎", file: "▧", board: "▦" };
let searchSeq = { home: 0, project: 0 };
let searchTimers = { home: null, project: null };
let searchResults = { home: [], project: [] };
function searchResultHtml(r, idx, scope) {
  const thumb = r.type === "file" && filePreviewKind(r) === "image"
    && Number(r.size || 0) <= MAX_IMAGE_PREVIEW_BYTES
    ? `<span class="search-thumb" data-preview-file="${r.id}"
         data-preview-variant="search" data-preview-name="${esc(r.name || "")}">
         <span class="file-glyph pv-placeholder">▦</span></span>`
    : `<span class="search-ico-badge search-ico-${r.type}">${
        SEARCH_TYPE_ICONS[r.type] || "⌕"}</span>`;
  const meta = [SEARCH_TYPE_LABELS[r.type] || r.type,
    scope === "home" ? r.project_name : null,
    r.type === "task" && r.status
      ? (STATUSES.find(([s]) => s === r.status) || [])[1] : null,
    r.type === "note" && r.kind ? NOTE_KINDS[r.kind] : null,
    r.type === "board" && r.board_type ? TYPE_LABELS[r.board_type] : null,
    r.type === "file" ? fmtSize(r.size) : null,
    when(r.updated_at)].filter(Boolean).join(" · ");
  return `<button class="search-result" data-search-scope="${scope}"
      data-search-idx="${idx}">
    ${thumb}
    <span class="search-result-main">
      <span class="search-result-title">${esc(r.title)}</span>
      ${r.snippet ? `<span class="search-result-snippet">${esc(r.snippet)}</span>` : ""}
      <span class="search-result-meta">${esc(meta)}</span>
    </span>
    <span class="search-result-arrow">›</span>
  </button>`;
}
function renderSearchState(scope, html) {
  const box = $(scope + "-search-results");
  box.innerHTML = html;
  box.classList.toggle("hidden", !html);
  hydratePreviews(box);
  box.querySelectorAll("[data-search-idx]").forEach((b) =>
    b.onclick = () => openSearchResult(
      searchResults[scope][Number(b.dataset.searchIdx)]));
}
async function runSearch(scope) {
  const input = $(scope + "-search");
  const q = input.value.trim();
  $(scope + "-search-clear").classList.toggle("hidden", !input.value);
  const seq = ++searchSeq[scope];
  if (!q) { searchResults[scope] = []; renderSearchState(scope, ""); return; }
  if (q.length < 2) {
    renderSearchState(scope,
      '<div class="search-note">Введи хотя бы 2 символа</div>');
    return;
  }
  renderSearchState(scope, '<div class="search-note">Ищу...</div>');
  try {
    const params = new URLSearchParams({ q, limit: "50" });
    if (scope === "project" && currentProject)
      params.set("project_id", currentProject.id);
    const r = await api("/search?" + params.toString());
    if (seq !== searchSeq[scope]) return; /* a newer query won */
    searchResults[scope] = r.results || [];
    if (!searchResults[scope].length) {
      renderSearchState(scope,
        `<div class="search-note">Ничего не нашлось по запросу «${esc(q)}»${
          scope === "project" ? " в этом проекте" : ""}. ` +
        "Проверь слово или попробуй короче.</div>");
      return;
    }
    renderSearchState(scope,
      `<div class="search-count">Нашлось: ${searchResults[scope].length}</div>` +
      searchResults[scope].map((res, i) =>
        searchResultHtml(res, i, scope)).join(""));
  } catch (e) {
    if (seq !== searchSeq[scope]) return;
    renderSearchState(scope,
      `<div class="search-note">Поиск не сработал: ${esc(e.message)}</div>`);
  }
}
function setupSearch(scope) {
  const input = $(scope + "-search");
  if (!input) return;
  input.addEventListener("input", () => {
    $(scope + "-search-clear").classList.toggle("hidden", !input.value);
    clearTimeout(searchTimers[scope]);
    searchTimers[scope] = setTimeout(() => runSearch(scope), 300);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { clearTimeout(searchTimers[scope]); runSearch(scope); }
    if (e.key === "Escape") clearSearch(scope);
  });
  $(scope + "-search-clear").onclick = () => { clearSearch(scope); input.focus(); };
}
function clearSearch(scope) {
  const input = $(scope + "-search");
  if (input) input.value = "";
  searchSeq[scope]++;
  searchResults[scope] = [];
  renderSearchState(scope, "");
  const clear = $(scope + "-search-clear");
  if (clear) clear.classList.add("hidden");
}
async function openSearchResult(r) {
  if (!r) return;
  try {
    if (!currentProject || String(currentProject.id) !== String(r.project_id))
      await openProject(r.project_id);
    clearSearch("project");
    if (r.type === "task") {
      const t = tasks.find((x) => String(x.id) === String(r.id));
      if (!t) { toast("Задача не нашлась в проекте, возможно, её удалили"); return; }
      activateTab("board");
      showTask(t, true, (onBoard("task", t.id) || {}).id || null);
    } else if (r.type === "note") {
      await renderNotes();
      const n = notes.find((x) => String(x.id) === String(r.id));
      if (!n) { toast("Заметка не нашлась в проекте, возможно, её удалили"); return; }
      openNoteDetail(n, onBoard("note", n.id) || null);
    } else if (r.type === "file") {
      openFileDetail({ id: r.id, name: r.name || r.title, size: r.size,
        version: r.version, content_type: r.content_type,
        preview_kind: r.preview_kind, uploaded_by: r.uploaded_by,
        created_at: r.updated_at }, onBoard("file", r.id) || null);
    } else if (r.type === "board") {
      activateTab("board");
      setBoardMode("canvas");
      const item = boardItemById(r.id);
      if (!item) { toast("Карточка не нашлась на доске, возможно, её открепили"); return; }
      requestAnimationFrame(() => centerOnItem(item));
    }
  } catch (e) {
    toast(e.status === 403
      ? "Нет доступа к этому проекту" : "Не открылось: " + e.message);
  }
}
setupSearch("home");
setupSearch("project");

async function renderActivity() {
  try {
    const path = currentProject
      ? `/projects/${currentProject.id}/activity?limit=60` : "/activity?limit=60";
    const r = await api(path);
    const html = r.activity.map((a) => `
      <div class="act">${avatar({ id: a.agent_id, name: a.agent_name || a.agent_id,
          online: false }, 24)}
        <div><div class="msg">${esc(a.message)}${
          a.project_name && !currentProject ? ` <span class="muted">(${esc(a.project_name)})</span>` : ""}
          </div><div class="when">${when(a.created_at)}</div></div>
      </div>`).join("") || '<p class="muted">Пока пусто.</p>';
    $("activity").innerHTML = html;
    $("activity-full").innerHTML = html;
    $("activity-project").innerHTML = html;
  } catch (e) { /* best effort */ }
}

let modalAction = null;
function openModal(title, bodyHtml, action, opts = {}) {
  $("modal-title").textContent = title;
  $("modal-body").innerHTML = bodyHtml;
  modalAction = action;
  $("modal-ok").textContent = opts.okLabel || "Создать";
  $("modal-ok").classList.toggle("hidden", !!opts.hideOk || !action);
  $("modal-cancel").textContent = opts.cancelLabel || "Отмена";
  $("modal").classList.remove("hidden");
  document.querySelectorAll("#modal-body .swatch").forEach((s) =>
    s.onclick = () => {
      document.querySelectorAll("#modal-body .swatch")
        .forEach((x) => x.classList.toggle("selected", x === s));
      const hidden = $("m-color");
      if (hidden) hidden.value = s.dataset.color;
    });
  const first = $("modal-body").querySelector(
    "input:not([type=hidden]):not([type=file]),textarea");
  if (first && window.matchMedia("(pointer:fine)").matches) first.focus();
}
$("modal-cancel").onclick = () => $("modal").classList.add("hidden");
$("modal-ok").onclick = async () => {
  try { await modalAction(); $("modal").classList.add("hidden"); }
  catch (e) { toast(e.message); }
};
function newProject() {
  if (isGuest()) { toast("Гости не создают проекты, только работают в своём"); return; }
  const order = { theia: 0, elektronik: 1, "claude-code": 2, codex: 3 };
  const candidates = agents.filter((a) => a.id !== "danny" && !a.is_guest)
    .sort((a, b) => (order[a.id] ?? 9) - (order[b.id] ?? 9));
  const colors = ["#7c6cff", "#0d99ff", "#14ae5c", "#e07b39", "#f24822", "#ffb224"];
  openModal("Новый проект", `
    <p class="modal-note">Отдельное пространство со своим канвасом, задачами,
      заметками, файлами и участниками. Кто не добавлен, проект не видит.</p>
    <label>Название</label>
    <input id="m-proj-name" placeholder="Например: Общие проекты" maxlength="120">
    <label>Описание</label>
    <textarea id="m-proj-desc" rows="3" placeholder="О чём этот проект, для команды"></textarea>
    <label>Цвет проекта</label>
    <div class="swatches">${colors.map((c, i) =>
      `<button type="button" class="swatch${i === 0 ? " selected" : ""}"
        data-color="${c}" style="background:${c}" aria-label="Цвет ${c}"></button>`).join("")}
    </div>
    <input type="hidden" id="m-color" value="${colors[0]}">
    <label>Участники-агенты и их роли</label>
    <div class="participant-list">
      ${candidates.length ? candidates.map((a) => `
        <div class="participant-row">
          <label class="check-row participant-check">
            <input type="checkbox" data-participant="${esc(a.id)}"
              ${a.id === "theia" ? "checked" : ""}>
            <span>${esc(a.name)}</span>
          </label>
          <select data-participant-role="${esc(a.id)}" aria-label="Роль ${esc(a.name)}">
            ${roleOptions("write")}
          </select>
        </div>`).join("")
      : '<p class="muted">Агенты подгрузятся после входа, участников можно добавить позже во вкладке «Участники».</p>'}
    </div>
    <p class="modal-note">Ты, Danny, всегда админ и владелец. Роли: только смотреть
      ничего не меняет, взаимодействовать работает с контентом, админ проекта
      управляет участниками и ссылками этого проекта.</p>
    <label class="check-row">
      <input type="checkbox" id="m-proj-invite">
      <span>Сразу создать ссылку-приглашение для человека</span>
    </label>
    <div id="m-proj-invite-box" class="hidden">
      <label>Роль человека по ссылке</label>
      <select id="m-proj-invite-role">${roleOptions("write")}</select>
      <p class="invite-role-help" id="m-proj-invite-help"></p>
    </div>`,
    async () => {
      const name = $("m-proj-name").value.trim();
      if (!name) throw new Error("Нужно название проекта");
      const members = [...document.querySelectorAll("[data-participant]:checked")]
        .map((cb) => ({ agent_id: cb.dataset.participant,
          role: document.querySelector(
            `[data-participant-role="${cb.dataset.participant}"]`).value }));
      const invite = $("m-proj-invite").checked
        ? { role: $("m-proj-invite-role").value, expires_days: 7,
            max_uses: 1, label: "" }
        : null;
      const p = await api("/projects", { method: "POST", body: {
        name, description: $("m-proj-desc").value.trim(),
        color: $("m-color").value, members, invite } });
      if (p.invite && p.invite.token)
        pendingInviteLink = location.origin + location.pathname +
          "?invite=" + p.invite.token;
      await refreshAll();
      await openProject(p.id);
      if (!pendingInviteLink)
        toast("Проект создан, это его отдельный канвас");
    }, { okLabel: "Создать проект" });
  const inviteBox = $("m-proj-invite-box");
  const inviteHelp = () => {
    const role = $("m-proj-invite-role").value;
    $("m-proj-invite-help").textContent = role === "admin"
      ? "Внимание: человек станет админом этого проекта, сможет приглашать людей и менять роли участников."
      : ROLE_HELP[role] + ". Ссылка на одного человека, срок 7 дней.";
  };
  $("m-proj-invite").onchange = (e) => {
    inviteBox.classList.toggle("hidden", !e.target.checked); inviteHelp();
  };
  $("m-proj-invite-role").onchange = inviteHelp;
  inviteHelp();
}
$("new-project-btn").onclick = newProject;
$("top-action").onclick = () => {
  if ((isGuest() || isAccount()) && !currentProject) return;
  if (isGuest() && !canWrite()) return;
  if (currentProject) {
    document.querySelector('[data-tab="board"]').click();
    setBoardMode("canvas");
    addNewToBoard("task");
  } else newProject();
};

$("toggle-proj-head").onclick = () => {
  projHeadCollapsed = !projHeadCollapsed;
  saveUiPref("portal_proj_head_collapsed", projHeadCollapsed);
  applyProjectChrome();
};
$("toggle-activity").onclick = () => {
  activityHidden = !activityHidden;
  saveUiPref("portal_activity_hidden", activityHidden);
  applyProjectChrome();
};
$("proj-new-task").onclick = () => {
  if (!currentProject || !canWrite()) return;
  document.querySelector('[data-tab="board"]').click();
  setBoardMode("canvas");
  addNewToBoard("task");
};
applyProjectChrome();

$("rename-project-btn").onclick = () => {
  if (!currentProject) return;
  const oldName = currentProject.name || "";
  openModal("Переименовать проект", `
    <label>Новое название</label>
    <input id="m-rename-project" maxlength="120" value="${esc(oldName)}"
      placeholder="Название проекта">`, async () => {
    const name = $("m-rename-project").value.trim();
    if (!name) throw new Error("Название не должно быть пустым");
    if (name === oldName) return;
    await api("/projects/" + currentProject.id,
      { method: "PATCH", body: { name } });
    currentProject.name = name;
    $("proj-title").textContent = name;
    $("crumbs").textContent = name;
    toast("Проект переименован");
    await refreshAll();
  }, { okLabel: "Сохранить" });
  const input = $("m-rename-project");
  input.focus(); input.select();
  input.onkeydown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("modal-ok").click(); }
  };
};

/* Canvas fullscreen: native Fullscreen API where available, otherwise a
   maximal in-page mode. Header and activity are out of the way either
   way because only the canvas element goes fullscreen. */
let canvasMaxFallback = false;
function syncCanvasFullscreenUi() {
  const active = !!document.fullscreenElement || canvasMaxFallback;
  document.body.classList.toggle("canvas-fullscreen", active);
  document.body.classList.toggle("canvas-max-fallback", canvasMaxFallback);
  $("canvas-fullscreen-exit").classList.toggle("hidden", !active);
  const btn = $("canvas-fullscreen");
  btn.title = active ? "Выйти из полноэкранного канваса" : "Канвас на весь экран";
  btn.setAttribute("aria-label", btn.title);
  requestAnimationFrame(() => applyView());
}
async function toggleCanvasFullscreen() {
  const wrap = $("canvas-wrap");
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (canvasMaxFallback) {
      canvasMaxFallback = false;
    } else if (wrap.requestFullscreen) {
      await wrap.requestFullscreen();
    } else {
      canvasMaxFallback = true;
    }
  } catch (e) {
    canvasMaxFallback = !canvasMaxFallback;
  }
  syncCanvasFullscreenUi();
}
$("canvas-fullscreen").onclick = toggleCanvasFullscreen;
$("canvas-fullscreen-exit").onclick = toggleCanvasFullscreen;
document.addEventListener("fullscreenchange", syncCanvasFullscreenUi);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && canvasMaxFallback) {
    canvasMaxFallback = false;
    syncCanvasFullscreenUi();
  }
});

initCanvasGestures();
window.addEventListener("resize", () => applyView());
boot();
