const incidentList = document.querySelector("#incidentList");
const detail = document.querySelector("#detail");
const metrics = document.querySelector("#metrics");
const health = document.querySelector("#health");
const simulateBtn = document.querySelector("#simulateBtn");

let selectedId = null;

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    ...options
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.message || body.error || "Request failed");
  }
  return body;
}

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : "Pending";
}

function localInputValue(value) {
  const date = value ? new Date(value) : new Date();
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function refresh() {
  const [healthData, metricData, feed] = await Promise.all([
    api("/health"),
    api("/api/metrics"),
    api("/api/incidents")
  ]);
  health.textContent = `Healthy, queue ${healthData.queueDepth}`;
  metrics.innerHTML = [
    ["Accepted", metricData.metrics.accepted],
    ["Processed", metricData.metrics.processed],
    ["Queue Depth", healthData.queueDepth],
    ["Active Incidents", healthData.activeIncidents]
  ]
    .map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`)
    .join("");
  renderFeed(feed.incidents);
  if (selectedId) await loadDetail(selectedId, false);
}

function renderFeed(incidents) {
  if (!incidents.length) {
    incidentList.innerHTML = '<div class="empty-state">No active incidents. Simulate a failure to begin.</div>';
    return;
  }
  incidentList.innerHTML = incidents
    .map(
      (item) => `
        <button class="incident ${item.id === selectedId ? "active" : ""}" data-id="${item.id}" data-severity="${item.severity}">
          <div class="row">
            <span class="badge">${item.severity}</span>
            <span class="badge">${item.status}</span>
            <strong>${escapeHtml(item.componentId)}</strong>
          </div>
          <span>${escapeHtml(item.componentType)} · ${item.signalCount} linked signals</span>
          <small>${formatDate(item.startTime)}</small>
        </button>
      `
    )
    .join("");
  for (const button of incidentList.querySelectorAll(".incident")) {
    button.addEventListener("click", () => loadDetail(button.dataset.id));
  }
}

async function loadDetail(id, markSelected = true) {
  const data = await api(`/api/incidents/${id}`);
  if (markSelected) selectedId = id;
  const { incident, rca, signals } = data;
  detail.innerHTML = `
    <div class="detail-grid">
      <div>
        <div class="row">
          <span class="badge">${incident.severity}</span>
          <span class="badge">${incident.status}</span>
          <span class="badge">${incident.alert.responderGroup}</span>
        </div>
        <h2>${escapeHtml(incident.componentId)}</h2>
        <p>${escapeHtml(incident.componentType)} incident opened ${formatDate(incident.startTime)}.</p>
        <div class="status-actions">
          ${stateButton(incident.status, "INVESTIGATING")}
          ${stateButton(incident.status, "RESOLVED")}
          ${stateButton(incident.status, "CLOSED")}
        </div>
        <div class="panel">
          <h3>Raw Signals</h3>
          ${signals.map(renderSignal).join("") || "<p>No signals have been persisted yet.</p>"}
        </div>
      </div>
      <div>
        <h3>Root Cause Analysis</h3>
        ${rca ? renderRca(rca) : renderRcaForm(incident)}
        <div class="toast" id="toast"></div>
      </div>
    </div>
  `;
  for (const button of detail.querySelectorAll("[data-next-status]")) {
    button.addEventListener("click", () => changeState(incident.id, button.dataset.nextStatus));
  }
  const form = detail.querySelector("form");
  if (form) form.addEventListener("submit", (event) => submitRca(event, incident.id));
}

function stateButton(current, next) {
  const enabled =
    (current === "OPEN" && next === "INVESTIGATING") ||
    (current === "INVESTIGATING" && next === "RESOLVED") ||
    (current === "RESOLVED" && next === "CLOSED");
  return `<button class="${enabled ? "" : "secondary"}" ${enabled ? "" : "disabled"} data-next-status="${next}" type="button">${next}</button>`;
}

function renderSignal(signal) {
  return `
    <article class="signal">
      <strong>${escapeHtml(signal.message)}</strong>
      <p>${formatDate(signal.observedAt)} · ${escapeHtml(signal.source)}</p>
      <pre>${escapeHtml(JSON.stringify(signal.payload, null, 2))}</pre>
    </article>
  `;
}

function renderRca(rca) {
  return `
    <div class="signal">
      <p><strong>Category:</strong> ${escapeHtml(rca.rootCauseCategory)}</p>
      <p><strong>MTTR:</strong> ${Math.round(rca.mttrSeconds / 60)} minutes</p>
      <p><strong>Fix:</strong> ${escapeHtml(rca.fixApplied)}</p>
      <p><strong>Prevention:</strong> ${escapeHtml(rca.preventionSteps)}</p>
    </div>
  `;
}

function renderRcaForm(incident) {
  return `
    <form>
      <label>Incident Start
        <input name="startTime" type="datetime-local" value="${localInputValue(incident.startTime)}" required />
      </label>
      <label>Incident End
        <input name="endTime" type="datetime-local" value="${localInputValue()}" required />
      </label>
      <label>Root Cause Category
        <select name="rootCauseCategory" required>
          <option value="">Select category</option>
          <option>Capacity</option>
          <option>Dependency Failure</option>
          <option>Deployment Regression</option>
          <option>Configuration Drift</option>
          <option>Unknown</option>
        </select>
      </label>
      <label>Fix Applied
        <textarea name="fixApplied" required></textarea>
      </label>
      <label>Prevention Steps
        <textarea name="preventionSteps" required></textarea>
      </label>
      <button type="submit">Submit RCA</button>
    </form>
  `;
}

async function changeState(id, status) {
  try {
    await api(`/api/incidents/${id}/state`, {
      method: "POST",
      body: JSON.stringify({ status })
    });
    await refresh();
  } catch (error) {
    document.querySelector("#toast").textContent = error.message;
  }
}

async function submitRca(event, id) {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.target).entries());
  values.startTime = new Date(values.startTime).toISOString();
  values.endTime = new Date(values.endTime).toISOString();
  try {
    await api(`/api/incidents/${id}/rca`, {
      method: "POST",
      body: JSON.stringify(values)
    });
    await loadDetail(id);
  } catch (error) {
    document.querySelector("#toast").textContent = error.message;
  }
}

simulateBtn.addEventListener("click", async () => {
  const now = new Date();
  const signals = Array.from({ length: 120 }, (_, index) => ({
    componentId: "RDBMS_PRIMARY_01",
    componentType: "RDBMS",
    message: index % 2 ? "Write timeout" : "Connection pool exhausted",
    observedAt: new Date(now.getTime() + index * 10).toISOString(),
    payload: { latencyMs: 5000 + index, errorRate: 0.35, sample: index }
  }));
  signals.push({
    componentId: "MCP_HOST_07",
    componentType: "MCP",
    message: "MCP host unavailable after DB retries",
    observedAt: new Date(now.getTime() + 1600).toISOString(),
    payload: { dependency: "RDBMS_PRIMARY_01", retryCount: 5 }
  });
  await api("/api/signals", { method: "POST", body: JSON.stringify({ signals }) });
  setTimeout(refresh, 300);
});

refresh().catch((error) => {
  health.textContent = error.message;
});
setInterval(() => refresh().catch(() => {}), 5000);
