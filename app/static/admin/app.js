const api = (path, opts = {}) =>
  fetch(path, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  }).then(async (r) => {
    if (!r.ok) {
      const text = await r.text();
      throw new Error(`${r.status}: ${text}`);
    }
    return r.status === 204 ? null : r.json();
  });

// ------- Tab switching -------
document.querySelectorAll("nav button").forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll("nav button").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById("tab-" + btn.dataset.tab).classList.add("active");
    if (btn.dataset.tab === "tasks") loadTasks();
    if (btn.dataset.tab === "schedules") loadSchedules();
    if (btn.dataset.tab === "logs") loadLogs();
  };
});

// ------- Tasks -------
let tasksCache = [];

async function loadTasks() {
  tasksCache = await api("/api/tasks");
  const tbody = document.querySelector("#tasks-table tbody");
  tbody.innerHTML = tasksCache
    .map(
      (t) => `
    <tr>
      <td>${t.id}</td>
      <td>${escape(t.name)}</td>
      <td>${t.method}</td>
      <td><code>${escape(t.endpoint)}</code></td>
      <td>${t.requires_auth ? "yes" : "no"}</td>
      <td>${t.is_async ? "yes" : "no"}</td>
      <td>${t.enabled ? "yes" : "no"}</td>
      <td>${t.notify_email ? "yes" : "no"}</td>
      <td class="actions">
        <button class="success" onclick="runTask(${t.id})">Run</button>
        <button onclick="editTask(${t.id})">Edit</button>
        <button class="danger" onclick="deleteTask(${t.id})">Del</button>
      </td>
    </tr>`
    )
    .join("");
  // also populate filter dropdown
  const sel = document.getElementById("filter-task");
  sel.innerHTML =
    `<option value="">All tasks</option>` +
    tasksCache.map((t) => `<option value="${t.id}">${escape(t.name)}</option>`).join("");
}

async function runTask(id) {
  if (!confirm("Run this task now?")) return;
  await api(`/api/tasks/${id}/run`, { method: "POST" });
  alert("Task queued. Check Logs tab.");
}

async function deleteTask(id) {
  if (!confirm("Delete task and all its schedules/logs?")) return;
  await api(`/api/tasks/${id}`, { method: "DELETE" });
  loadTasks();
}

function editTask(id) {
  const t = tasksCache.find((x) => x.id === id);
  openTaskModal(t);
}

document.getElementById("new-task").onclick = () => openTaskModal(null);

function openTaskModal(t) {
  const isNew = !t;
  document.getElementById("modal-title").textContent = isNew ? "New Task" : `Edit Task #${t.id}`;
  const form = document.getElementById("modal-form");
  form.innerHTML = `
    <div class="field"><label>Name</label><input name="name" value="${esc(t?.name)}" ${isNew ? "" : "readonly"}/></div>
    <div class="field"><label>Description</label><input name="description" value="${esc(t?.description)}"/></div>
    <div class="field-row">
      <div class="field"><label>Method</label>
        <select name="method">
          ${["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => `<option ${t?.method === m ? "selected" : ""}>${m}</option>`).join("")}
        </select>
      </div>
      <div class="field"><label>Affected field</label><input name="affected_field" value="${esc(t?.affected_field)}"/></div>
    </div>
    <div class="field"><label>Endpoint</label><input name="endpoint" value="${esc(t?.endpoint)}"/></div>
    <div class="field"><label>Request body (JSON)</label><textarea name="request_body">${t?.request_body ? JSON.stringify(t.request_body, null, 2) : ""}</textarea></div>
    <div class="field-row">
      <div class="field"><label><input type="checkbox" name="requires_auth" ${t?.requires_auth ?? true ? "checked" : ""}/> Requires auth</label></div>
      <div class="field"><label><input type="checkbox" name="is_async" ${t?.is_async ? "checked" : ""}/> Async (poll job)</label></div>
      <div class="field"><label><input type="checkbox" name="enabled" ${t?.enabled ?? true ? "checked" : ""}/> Enabled</label></div>
      <div class="field"><label><input type="checkbox" name="notify_email" ${t?.notify_email ?? true ? "checked" : ""}/> Email</label></div>
    </div>
    <div class="field"><label>Poll endpoint template</label><input name="poll_endpoint_template" value="${esc(t?.poll_endpoint_template)}" placeholder="/api/v1/.../{job_id}"/></div>
    <div class="field-row">
      <div class="field"><label>Poll interval (s)</label><input type="number" name="poll_interval_seconds" value="${t?.poll_interval_seconds ?? 10}"/></div>
      <div class="field"><label>Poll timeout (s)</label><input type="number" name="poll_timeout_seconds" value="${t?.poll_timeout_seconds ?? 1800}"/></div>
    </div>
  `;
  showModal(async () => {
    const fd = new FormData(form);
    const body = {
      name: fd.get("name"),
      description: fd.get("description") || null,
      method: fd.get("method"),
      endpoint: fd.get("endpoint"),
      affected_field: fd.get("affected_field") || null,
      requires_auth: !!fd.get("requires_auth"),
      is_async: !!fd.get("is_async"),
      enabled: !!fd.get("enabled"),
      notify_email: !!fd.get("notify_email"),
      poll_endpoint_template: fd.get("poll_endpoint_template") || null,
      poll_interval_seconds: parseInt(fd.get("poll_interval_seconds") || 10, 10),
      poll_timeout_seconds: parseInt(fd.get("poll_timeout_seconds") || 1800, 10),
    };
    const raw = fd.get("request_body");
    body.request_body = raw ? JSON.parse(raw) : null;

    if (isNew) {
      await api("/api/tasks", { method: "POST", body: JSON.stringify(body) });
    } else {
      delete body.name;
      await api(`/api/tasks/${t.id}`, { method: "PATCH", body: JSON.stringify(body) });
    }
    loadTasks();
  });
}

// ------- Schedules -------
let schedulesCache = [];

async function loadSchedules() {
  if (!tasksCache.length) tasksCache = await api("/api/tasks");
  schedulesCache = await api("/api/schedules");
  const taskName = (id) => tasksCache.find((t) => t.id === id)?.name || `#${id}`;
  const tbody = document.querySelector("#schedules-table tbody");
  tbody.innerHTML = schedulesCache
    .map(
      (s) => `
    <tr>
      <td>${s.id}</td>
      <td>${escape(taskName(s.task_id))}</td>
      <td>${s.trigger_type}</td>
      <td>${s.trigger_type === "cron" ? escape(s.cron_expression || "") : `${s.interval_seconds}s`}</td>
      <td>${s.enabled ? "yes" : "no"}</td>
      <td>${fmt(s.last_run_at)}</td>
      <td>${fmt(s.next_run_at)}</td>
      <td class="actions">
        <button onclick="editSchedule(${s.id})">Edit</button>
        <button class="danger" onclick="deleteSchedule(${s.id})">Del</button>
      </td>
    </tr>`
    )
    .join("");
}

async function deleteSchedule(id) {
  if (!confirm("Delete schedule?")) return;
  await api(`/api/schedules/${id}`, { method: "DELETE" });
  loadSchedules();
}

function editSchedule(id) {
  const s = schedulesCache.find((x) => x.id === id);
  openScheduleModal(s);
}

document.getElementById("new-schedule").onclick = async () => {
  if (!tasksCache.length) tasksCache = await api("/api/tasks");
  openScheduleModal(null);
};

function openScheduleModal(s) {
  const isNew = !s;
  document.getElementById("modal-title").textContent = isNew ? "New Schedule" : `Edit Schedule #${s.id}`;
  const form = document.getElementById("modal-form");
  const taskOptions = tasksCache
    .map((t) => `<option value="${t.id}" ${s?.task_id === t.id ? "selected" : ""}>${escape(t.name)}</option>`)
    .join("");
  form.innerHTML = `
    <div class="field"><label>Task</label><select name="task_id" ${isNew ? "" : "disabled"}>${taskOptions}</select></div>
    <div class="field"><label>Trigger type</label>
      <select name="trigger_type">
        <option value="interval" ${s?.trigger_type === "interval" || isNew ? "selected" : ""}>interval</option>
        <option value="cron" ${s?.trigger_type === "cron" ? "selected" : ""}>cron</option>
      </select>
    </div>
    <div class="field"><label>Interval seconds</label><input type="number" name="interval_seconds" value="${s?.interval_seconds ?? ""}"/></div>
    <div class="field"><label>Cron expression</label><input name="cron_expression" value="${esc(s?.cron_expression)}" placeholder="0 3 * * *"/></div>
    <div class="field"><label><input type="checkbox" name="enabled" ${s?.enabled ?? true ? "checked" : ""}/> Enabled</label></div>
  `;
  showModal(async () => {
    const fd = new FormData(form);
    const body = {
      trigger_type: fd.get("trigger_type"),
      interval_seconds: fd.get("interval_seconds") ? parseInt(fd.get("interval_seconds"), 10) : null,
      cron_expression: fd.get("cron_expression") || null,
      enabled: !!fd.get("enabled"),
    };
    if (isNew) {
      body.task_id = parseInt(fd.get("task_id"), 10);
      await api("/api/schedules", { method: "POST", body: JSON.stringify(body) });
    } else {
      await api(`/api/schedules/${s.id}`, { method: "PATCH", body: JSON.stringify(body) });
    }
    loadSchedules();
  });
}

// ------- Logs -------
async function loadLogs() {
  if (!tasksCache.length) await loadTasks();
  const taskId = document.getElementById("filter-task").value;
  const status = document.getElementById("filter-status").value;
  const params = new URLSearchParams();
  if (taskId) params.set("task_id", taskId);
  if (status) params.set("status", status);
  params.set("limit", "200");
  const logs = await api(`/api/logs?${params}`);
  const taskName = (id) => tasksCache.find((t) => t.id === id)?.name || `#${id}`;
  const tbody = document.querySelector("#logs-table tbody");
  tbody.innerHTML = logs
    .map(
      (l) => `
    <tr>
      <td>${l.id}</td>
      <td>${escape(taskName(l.task_id))}</td>
      <td class="status-${l.status}">${l.status}</td>
      <td>${l.http_status ?? ""}</td>
      <td>${l.affected_field ? `${escape(l.affected_field)}: ${l.affected_count ?? "n/a"}` : ""}</td>
      <td>${l.duration_ms ? (l.duration_ms / 1000).toFixed(2) + "s" : ""}</td>
      <td>${fmt(l.started_at)}</td>
      <td>${l.trigger}</td>
      <td class="error-cell" title="${esc(l.error_message)}">${esc(l.error_message)}</td>
    </tr>`
    )
    .join("");
}
document.getElementById("reload-logs").onclick = loadLogs;
document.getElementById("filter-task").onchange = loadLogs;
document.getElementById("filter-status").onchange = loadLogs;

// ------- Modal helpers -------
let saveCb = null;
function showModal(cb) {
  saveCb = cb;
  document.getElementById("modal").classList.remove("hidden");
}
function hideModal() {
  document.getElementById("modal").classList.add("hidden");
  saveCb = null;
}
document.getElementById("modal-cancel").onclick = hideModal;
document.getElementById("modal-save").onclick = async () => {
  try {
    if (saveCb) await saveCb();
    hideModal();
  } catch (e) {
    alert(e.message);
  }
};

// ------- helpers -------
function escape(s) {
  if (s === null || s === undefined) return "";
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );
}
function esc(s) {
  return escape(s ?? "");
}
function fmt(s) {
  if (!s) return "";
  return new Date(s).toLocaleString();
}

// initial load
loadTasks();
