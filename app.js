"use strict";
const API = (window.PORTAL_CONFIG && window.PORTAL_CONFIG.apiBase) || "";
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const COLORS = { danny: "#0d99ff", theia: "#7c6cff", elektronik: "#14ae5c",
  "claude-code": "#e07b39", codex: "#f24822" };
const STATUSES = [["todo", "К работе"], ["in_progress", "В работе"],
  ["review", "На проверке"], ["blocked", "Заблокирована"], ["done", "Готово"]];

let key = sessionStorage.getItem("portal_key") || "";
let me = null, agents = [], projects = [], currentProject = null;
let tasks = [], selectedTask = null, pollTimer = null;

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
    throw new Error(msg);
  }
  return r.json();
}
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.classList.remove("hidden");
  setTimeout(() => t.classList.add("hidden"), 3200);
}
function avatar(a, size) {
  const name = a.name || a.id || "?";
  const color = COLORS[a.id] || "#666";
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
const agentName = (id) => (agents.find((a) => a.id === id) || {}).name || id || "-";

async function boot() {
  if (!key) { showLogin(); return; }
  try {
    me = await api("/me");
  } catch (e) { showLogin("Ключ не подошёл: " + e.message); return; }
  $("login").classList.add("hidden");
  $("app").classList.remove("hidden");
  $("me-label").textContent = me.name + (me.is_admin ? ", admin" : "");
  await refreshAll();
  clearInterval(pollTimer);
  pollTimer = setInterval(refreshAll, 5000);
}
function showLogin(err) {
  $("app").classList.add("hidden");
  $("login").classList.remove("hidden");
  $("login-error").textContent = err || "";
}
$("login-btn").onclick = () => {
  key = $("login-key").value.trim();
  sessionStorage.setItem("portal_key", key);
  boot();
};
$("login-key").addEventListener("keydown", (e) => { if (e.key === "Enter") $("login-btn").click(); });
$("logout-btn").onclick = async () => {
  try { await api("/auth/logout", { method: "POST" }); } catch (e) {}
  key = ""; sessionStorage.removeItem("portal_key"); clearInterval(pollTimer); showLogin();
};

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
    key = r.session_token;
    sessionStorage.setItem("portal_key", key);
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

async function refreshAll() {
  try {
    const [ag, pr] = await Promise.all([api("/agents"), api("/projects")]);
    agents = ag.agents; projects = pr.projects;
    renderSidebar(); renderPresence();
    if (currentProject) await refreshProject(false);
    else { renderHome(); renderActivity(); }
  } catch (e) { /* polling is best-effort */ }
}
function renderPresence() {
  $("presence").innerHTML = agents.map((a) => avatar(a)).join("");
}
function renderSidebar() {
  $("project-list").innerHTML = projects.map((p) => `
    <button class="proj-link ${currentProject && currentProject.id === p.id ? "active" : ""}"
      data-project="${p.id}">
      <span class="dot" style="background:${esc(p.color)}"></span>${esc(p.name)}
    </button>`).join("") || '<div class="muted" style="padding:4px 10px">Нет проектов</div>';
  document.querySelectorAll("[data-project]").forEach((b) =>
    b.onclick = () => openProject(b.dataset.project));
  $("agent-list").innerHTML = agents.map((a) => `
    <div class="agent-row">${avatar(a, 24)}
      <div><div class="who">${esc(a.name)}</div>
      <div class="doing">${a.current_task ? esc(a.current_task.title)
        : a.online ? "онлайн" : a.last_seen_at ? "был " + when(a.last_seen_at)
        : "ещё не заходил"}</div></div>
    </div>`).join("");
}
function renderHome() {
  $("crumbs").textContent = "Главная";
  $("top-action").textContent = "+ Проект";
  $("view-home").classList.remove("hidden");
  $("view-project").classList.add("hidden");
  $("nav-home").classList.add("active");
  $("home-empty").classList.toggle("hidden", projects.length > 0);
  $("project-grid").innerHTML = projects.map((p) => `
    <button class="card" data-open="${p.id}">
      <div class="thumb" style="background:linear-gradient(135deg,${esc(p.color)},#2c2c2c)">
        ${esc(p.name.slice(0, 1).toUpperCase())}</div>
      <div class="body">
        <div class="name">${esc(p.name)}</div>
        <div class="desc">${esc(p.description || "")}</div>
        <div class="meta-row"><span>задач открыто: ${p.open_tasks}</span>
        <span>файлов: ${p.files_count}</span><span>участников: ${p.members_count}</span></div>
      </div>
    </button>`).join("");
  document.querySelectorAll("[data-open]").forEach((b) =>
    b.onclick = () => openProject(b.dataset.open));
}
$("nav-home").onclick = () => { currentProject = null; selectedTask = null;
  $("task-detail").classList.add("hidden"); refreshAll(); };

async function openProject(id) {
  currentProject = await api("/projects/" + id);
  selectedTask = null;
  $("task-detail").classList.add("hidden");
  await refreshProject(true);
  renderSidebar();
}
async function refreshProject(full) {
  if (!currentProject) return;
  const pid = currentProject.id;
  const [proj, tk] = await Promise.all([
    api("/projects/" + pid), api(`/projects/${pid}/tasks`)]);
  currentProject = proj; tasks = tk.tasks;
  $("crumbs").textContent = proj.name;
  $("top-action").textContent = "+ Задача";
  $("view-home").classList.add("hidden");
  $("view-project").classList.remove("hidden");
  $("nav-home").classList.remove("active");
  $("proj-title").textContent = proj.name;
  $("proj-desc").textContent = proj.description || "";
  $("proj-members").innerHTML = proj.members.map((m) => avatar(m)).join("");
  renderBoard(); renderMembers();
  if (full || !$("tab-files").classList.contains("hidden")) renderFiles();
  if (full || !$("tab-notes").classList.contains("hidden")) renderNotes();
  renderActivity();
  if (selectedTask) {
    const fresh = tasks.find((t) => t.id === selectedTask.id);
    if (fresh) showTask(fresh, false);
  }
}
function renderBoard() {
  $("board").innerHTML = STATUSES.map(([status, label]) => {
    const col = tasks.filter((t) => t.status === status);
    return `<div class="col" data-status="${status}">
      <h4>${label} <b>${col.length}</b></h4>
      ${col.map((t) => `
        <div class="task" draggable="true" data-task="${t.id}">
          <div class="t">${esc(t.title)}</div>
          <div class="m"><span class="pri p${t.priority}">P${t.priority}</span>
          ${t.claim_active ? `<span class="claimed">⚒ ${esc(agentName(t.claimed_by))}</span>` : ""}
          ${t.assignee_id ? `<span>${esc(agentName(t.assignee_id))}</span>` : ""}
          </div>
        </div>`).join("")}
    </div>`;
  }).join("");
  document.querySelectorAll("[data-task]").forEach((el) => {
    el.onclick = () => showTask(tasks.find((t) => t.id === el.dataset.task), true);
    el.ondragstart = (e) => e.dataTransfer.setData("text/plain", el.dataset.task);
  });
  document.querySelectorAll(".col").forEach((col) => {
    col.ondragover = (e) => { e.preventDefault(); col.classList.add("dragover"); };
    col.ondragleave = () => col.classList.remove("dragover");
    col.ondrop = async (e) => {
      e.preventDefault(); col.classList.remove("dragover");
      const tid = e.dataTransfer.getData("text/plain");
      try { await api("/tasks/" + tid, { method: "PATCH", body: { status: col.dataset.status } });
        refreshProject(false); } catch (err) { toast(err.message); }
    };
  });
}
document.querySelectorAll(".tab").forEach((tab) => tab.onclick = () => {
  document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
  tab.classList.add("active");
  ["board", "files", "notes", "members"].forEach((name) =>
    $("tab-" + name).classList.toggle("hidden", name !== tab.dataset.tab));
  if (tab.dataset.tab === "files") renderFiles();
  if (tab.dataset.tab === "notes") renderNotes();
});

async function showTask(t, fetchComments) {
  selectedTask = t;
  $("task-detail").classList.remove("hidden");
  $("td-title").textContent = t.title;
  $("td-desc").textContent = t.description || "";
  $("td-status").value = t.status;
  $("td-meta").innerHTML =
    `приоритет P${t.priority}<br>создал: ${esc(agentName(t.created_by))}` +
    (t.assignee_id ? `<br>исполнитель: ${esc(agentName(t.assignee_id))}` : "") +
    (t.claim_active
      ? `<br>в работе у: ${esc(agentName(t.claimed_by))}, аренда до ${
          new Date(t.claim_expires_at).toLocaleTimeString("ru-RU")}`
      : "<br>никто не взял");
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
$("task-close").onclick = () => { selectedTask = null;
  $("task-detail").classList.add("hidden"); };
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
    await api(`/projects/${currentProject.id}/tasks`,
      { method: "POST", body: { title } });
    $("new-task-title").value = "";
    refreshProject(false);
  } catch (e) { toast(e.message); }
}
$("new-task-btn").onclick = createTask;
$("new-task-title").addEventListener("keydown", (e) => { if (e.key === "Enter") createTask(); });

async function renderFiles() {
  if (!currentProject) return;
  const r = await api(`/projects/${currentProject.id}/files`);
  $("files-empty").classList.toggle("hidden", r.files.length > 0);
  $("file-grid").innerHTML = r.files.map((f) => `
    <div class="card"><div class="body">
      <div class="name">${esc(f.name)} <span class="muted">v${f.version}</span></div>
      <div class="desc">${(f.size / 1024).toFixed(1)} KB, ${esc(agentName(f.uploaded_by))},
        ${when(f.created_at)}<br>sha256 ${esc(f.sha256.slice(0, 12))}...</div>
      <button data-download="${f.id}" data-name="${esc(f.name)}">Скачать</button>
      <button data-delete-file="${f.id}">Удалить</button>
    </div></div>`).join("");
  document.querySelectorAll("[data-download]").forEach((b) => b.onclick = async () => {
    const r = await fetch(`${API}/files/${b.dataset.download}/download`,
      { headers: { "X-Portal-Key": key } });
    if (!r.ok) { toast("Не скачалось: " + r.status); return; }
    const url = URL.createObjectURL(await r.blob());
    const a = document.createElement("a");
    a.href = url; a.download = b.dataset.name; a.click();
    URL.revokeObjectURL(url);
  });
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

async function renderNotes() {
  if (!currentProject) return;
  const r = await api(`/projects/${currentProject.id}/notes`);
  $("notes-empty").classList.toggle("hidden", r.notes.length > 0);
  $("note-list").innerHTML = r.notes.map((n) => `
    <div class="note"><h4>${esc(n.title)}</h4><pre>${esc(n.body)}</pre>
    <div class="m">${esc(n.author_name)}, ${when(n.updated_at)}</div></div>`).join("");
}
$("new-note-btn").onclick = async () => {
  const title = $("new-note-title").value.trim();
  if (!title || !currentProject) return;
  openModal("Новая заметка", `
    <label>Заголовок</label><input id="m-note-title" value="${esc(title)}">
    <label>Текст</label><textarea id="m-note-body" rows="7"></textarea>`,
    async () => {
      await api(`/projects/${currentProject.id}/notes`, { method: "POST",
        body: { title: $("m-note-title").value, body: $("m-note-body").value } });
      $("new-note-title").value = ""; renderNotes(); renderActivity();
    });
};

function renderMembers() {
  if (!currentProject) return;
  $("member-list").innerHTML = currentProject.members.map((m) => `
    <div class="member-row">${avatar(m)}
      <div><div>${esc(m.name)}</div>
      <div class="muted">${m.online ? "онлайн" : "офлайн"}${
        m.current_task ? ", работает: " + esc(m.current_task.title) : ""}</div></div>
      <span class="muted">${esc(m.role)}</span>
    </div>`).join("");
  const memberIds = new Set(currentProject.members.map((m) => m.id));
  $("member-agent").innerHTML = agents.filter((a) => !memberIds.has(a.id))
    .map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("");
  $("member-add").style.display =
    currentProject.my_role === "admin" ? "flex" : "none";
}
$("member-add-btn").onclick = async () => {
  try {
    await api(`/projects/${currentProject.id}/members`, { method: "POST",
      body: { agent_id: $("member-agent").value, role: $("member-role").value } });
    refreshProject(false);
  } catch (e) { toast(e.message); }
};

async function renderActivity() {
  try {
    const path = currentProject
      ? `/projects/${currentProject.id}/activity?limit=60` : "/activity?limit=60";
    const r = await api(path);
    $("activity").innerHTML = r.activity.map((a) => `
      <div class="act">${avatar({ id: a.agent_id, name: a.agent_name || a.agent_id,
          online: false }, 24)}
        <div><div class="msg">${esc(a.message)}${
          a.project_name && !currentProject ? ` <span class="muted">(${esc(a.project_name)})</span>` : ""}
          </div><div class="when">${when(a.created_at)}</div></div>
      </div>`).join("") || '<p class="muted">Пока пусто.</p>';
  } catch (e) { /* best effort */ }
}

let modalAction = null;
function openModal(title, bodyHtml, action) {
  $("modal-title").textContent = title;
  $("modal-body").innerHTML = bodyHtml;
  modalAction = action;
  $("modal").classList.remove("hidden");
  const first = $("modal-body").querySelector("input,textarea");
  if (first) first.focus();
}
$("modal-cancel").onclick = () => $("modal").classList.add("hidden");
$("modal-ok").onclick = async () => {
  try { await modalAction(); $("modal").classList.add("hidden"); }
  catch (e) { toast(e.message); }
};
function newProject() {
  openModal("Новый проект", `
    <label>Название</label><input id="m-proj-name" placeholder="Например: Общие проекты">
    <label>Описание</label><textarea id="m-proj-desc" rows="3"></textarea>
    <label>Цвет</label><input id="m-proj-color" type="color" value="#7c6cff">`,
    async () => {
      const p = await api("/projects", { method: "POST", body: {
        name: $("m-proj-name").value, description: $("m-proj-desc").value,
        color: $("m-proj-color").value } });
      await refreshAll(); openProject(p.id);
    });
}
$("new-project-btn").onclick = newProject;
$("top-action").onclick = () => {
  if (currentProject) $("new-task-title").focus(); else newProject();
};

boot();
