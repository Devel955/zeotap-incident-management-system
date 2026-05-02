import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile, appendFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { URL } from "node:url";

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "backend", "data");
const QUEUE_LIMIT = Number(process.env.QUEUE_LIMIT || 25000);
const DEBOUNCE_MS = Number(process.env.DEBOUNCE_MS || 10000);
const RATE_LIMIT_PER_SEC = Number(process.env.RATE_LIMIT_PER_SEC || 500);
const BATCH_SIZE = Number(process.env.BATCH_SIZE || 500);

const severityRank = { P0: 0, P1: 1, P2: 2, P3: 3 };
const allowedTransitions = {
  OPEN: ["INVESTIGATING"],
  INVESTIGATING: ["RESOLVED"],
  RESOLVED: ["CLOSED", "INVESTIGATING"],
  CLOSED: []
};

const files = {
  raw: path.join(DATA_DIR, "raw-signals.jsonl"),
  workItems: path.join(DATA_DIR, "work-items.json"),
  rcas: path.join(DATA_DIR, "rcas.json"),
  aggregations: path.join(DATA_DIR, "aggregations.jsonl")
};

const state = {
  workItems: new Map(),
  rcas: new Map(),
  rawByWorkItem: new Map(),
  dashboardCache: [],
  debounceByComponent: new Map(),
  queue: [],
  rateBuckets: new Map(),
  metrics: {
    accepted: 0,
    processed: 0,
    rejected: 0,
    dropped: 0,
    lastProcessed: 0,
    lastLoggedAt: Date.now()
  },
  writeLock: Promise.resolve()
};

let workersStarted = false;
let workersStopping = false;

export function isCompleteRca(rca) {
  return Boolean(
    rca &&
      rca.startTime &&
      rca.endTime &&
      rca.rootCauseCategory &&
      rca.fixApplied &&
      rca.preventionSteps
  );
}

export function alertFor(componentType = "UNKNOWN") {
  const key = String(componentType).toUpperCase();
  if (["RDBMS", "DATABASE", "POSTGRES", "MYSQL"].includes(key)) {
    return { severity: "P0", channel: "pager", responderGroup: "database-oncall" };
  }
  if (["API", "MCP", "QUEUE"].includes(key)) {
    return { severity: "P1", channel: "pager", responderGroup: "platform-oncall" };
  }
  if (["CACHE", "REDIS"].includes(key)) {
    return { severity: "P2", channel: "slack", responderGroup: "cache-oncall" };
  }
  return { severity: "P3", channel: "email", responderGroup: "sre-triage" };
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
    "cache-control": "no-store"
  });
  res.end(payload);
}

function notFound(res) {
  json(res, 404, { error: "not_found" });
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function ensureDataDir() {
  await mkdir(DATA_DIR, { recursive: true });
  await Promise.all([
    ensureJson(files.workItems, []),
    ensureJson(files.rcas, []),
    ensureFile(files.raw),
    ensureFile(files.aggregations)
  ]);
}

async function ensureJson(file, fallback) {
  if (!existsSync(file)) await writeFile(file, JSON.stringify(fallback, null, 2));
}

async function ensureFile(file) {
  if (!existsSync(file)) await writeFile(file, "");
}

async function loadState() {
  const [workItems, rcas, rawText] = await Promise.all([
    readJson(files.workItems, []),
    readJson(files.rcas, []),
    readFile(files.raw, "utf8")
  ]);
  state.workItems = new Map(workItems.map((item) => [item.id, item]));
  state.rcas = new Map(rcas.map((rca) => [rca.workItemId, rca]));
  state.rawByWorkItem = new Map();
  for (const line of rawText.split(/\r?\n/).filter(Boolean)) {
    const signal = JSON.parse(line);
    if (!signal.workItemId) continue;
    if (!state.rawByWorkItem.has(signal.workItemId)) state.rawByWorkItem.set(signal.workItemId, []);
    state.rawByWorkItem.get(signal.workItemId).push(signal);
  }
  refreshDashboardCache();
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

function withWriteLock(task) {
  state.writeLock = state.writeLock.then(task, task);
  return state.writeLock;
}

async function retryWrite(label, task, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 50));
    }
  }
  throw new Error(`${label} failed after retries: ${lastError.message}`);
}

async function atomicJsonWrite(file, value) {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2));
  await rename(temp, file);
}

async function persistWorkItems() {
  await retryWrite("work item write", () =>
    atomicJsonWrite(files.workItems, [...state.workItems.values()])
  );
}

async function persistRcas() {
  await retryWrite("rca write", () => atomicJsonWrite(files.rcas, [...state.rcas.values()]));
}

function refreshDashboardCache() {
  state.dashboardCache = [...state.workItems.values()]
    .filter((item) => item.status !== "CLOSED")
    .sort((a, b) => {
      const bySeverity = severityRank[a.severity] - severityRank[b.severity];
      return bySeverity || new Date(a.startTime) - new Date(b.startTime);
    });
}

function rateLimit(ip) {
  const now = Date.now();
  const bucket = state.rateBuckets.get(ip) || { tokens: RATE_LIMIT_PER_SEC, updatedAt: now };
  const elapsed = (now - bucket.updatedAt) / 1000;
  bucket.tokens = Math.min(RATE_LIMIT_PER_SEC, bucket.tokens + elapsed * RATE_LIMIT_PER_SEC);
  bucket.updatedAt = now;
  if (bucket.tokens < 1) {
    state.rateBuckets.set(ip, bucket);
    return false;
  }
  bucket.tokens -= 1;
  state.rateBuckets.set(ip, bucket);
  return true;
}

function normalizeSignals(body) {
  const signals = Array.isArray(body) ? body : body.signals || [body];
  return signals.map((signal) => ({
    id: signal.id || randomUUID(),
    componentId: signal.componentId,
    componentType: signal.componentType || "UNKNOWN",
    message: signal.message || "No message supplied",
    observedAt: signal.observedAt || new Date().toISOString(),
    payload: signal.payload || {},
    source: signal.source || "ingestion-api"
  }));
}

function validateSignal(signal) {
  return signal.componentId && signal.componentType && signal.observedAt;
}

function getOrCreateWorkItem(signal) {
  const now = Date.now();
  const bucket = state.debounceByComponent.get(signal.componentId);
  if (bucket && bucket.expiresAt > now) return state.workItems.get(bucket.workItemId);

  const alert = alertFor(signal.componentType);
  const item = {
    id: randomUUID(),
    componentId: signal.componentId,
    componentType: signal.componentType,
    status: "OPEN",
    severity: alert.severity,
    alert,
    startTime: signal.observedAt,
    endTime: null,
    signalCount: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  state.workItems.set(item.id, item);
  state.debounceByComponent.set(signal.componentId, {
    workItemId: item.id,
    expiresAt: now + DEBOUNCE_MS
  });
  return item;
}

async function processSignalsBatch(batch) {
  await withWriteLock(async () => {
    const rawLines = [];
    const aggregation = {};

    for (const signal of batch) {
      const item = getOrCreateWorkItem(signal);
      item.signalCount += 1;
      item.updatedAt = new Date().toISOString();
      const storedSignal = { ...signal, workItemId: item.id };
      rawLines.push(`${JSON.stringify(storedSignal)}\n`);
      if (!state.rawByWorkItem.has(item.id)) state.rawByWorkItem.set(item.id, []);
      state.rawByWorkItem.get(item.id).push(storedSignal);

      const minute = signal.observedAt.slice(0, 16);
      const key = `${minute}|${signal.componentType}|${item.severity}`;
      aggregation[key] = (aggregation[key] || 0) + 1;
    }

    await retryWrite("raw signal append", () => appendFile(files.raw, rawLines.join("")));
    if (Object.keys(aggregation).length) {
      const rows = Object.entries(aggregation)
        .map(([key, count]) => {
          const [minute, componentType, severity] = key.split("|");
          return JSON.stringify({ minute, componentType, severity, count });
        })
        .join("\n");
      await retryWrite("aggregation append", () => appendFile(files.aggregations, `${rows}\n`));
    }
    await persistWorkItems();
    refreshDashboardCache();
    state.metrics.processed += batch.length;
  });
}

async function queueWorker() {
  while (!workersStopping) {
    const batch = state.queue.splice(0, BATCH_SIZE);
    if (batch.length) {
      try {
        await processSignalsBatch(batch);
      } catch (error) {
        console.error("signal batch failed", error);
        state.queue.unshift(...batch);
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } else {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

export function startBackgroundWorkers() {
  if (workersStarted) return;
  workersStarted = true;
  workersStopping = false;
  queueWorker();
  setInterval(logMetrics, 5000).unref();
}

export function stopBackgroundWorkers() {
  workersStopping = true;
  workersStarted = false;
}

function logMetrics() {
  const now = Date.now();
  const delta = Math.max(1, (now - state.metrics.lastLoggedAt) / 1000);
  const processedDelta = state.metrics.processed - state.metrics.lastProcessed;
  const rate = (processedDelta / delta).toFixed(2);
  console.log(
    `[metrics] signals/sec=${rate} queue=${state.queue.length} accepted=${state.metrics.accepted} processed=${state.metrics.processed} rejected=${state.metrics.rejected} dropped=${state.metrics.dropped}`
  );
  state.metrics.lastLoggedAt = now;
  state.metrics.lastProcessed = state.metrics.processed;
}

async function handleIngest(req, res) {
  const ip = req.socket.remoteAddress || "unknown";
  if (!rateLimit(ip)) {
    state.metrics.rejected += 1;
    return json(res, 429, { error: "rate_limited" });
  }

  let signals;
  try {
    signals = normalizeSignals(await readBody(req));
  } catch {
    state.metrics.rejected += 1;
    return json(res, 400, { error: "invalid_json" });
  }

  const invalid = signals.filter((signal) => !validateSignal(signal));
  if (invalid.length) {
    state.metrics.rejected += invalid.length;
    return json(res, 400, { error: "invalid_signal", required: ["componentId", "componentType"] });
  }

  if (state.queue.length + signals.length > QUEUE_LIMIT) {
    state.metrics.dropped += signals.length;
    return json(res, 503, { error: "backpressure", queueDepth: state.queue.length });
  }

  state.queue.push(...signals);
  state.metrics.accepted += signals.length;
  return json(res, 202, { accepted: signals.length, queueDepth: state.queue.length });
}

async function handleStateChange(req, res, id) {
  const body = await readBody(req);
  const next = String(body.status || "").toUpperCase();
  const item = state.workItems.get(id);
  if (!item) return notFound(res);
  if (!allowedTransitions[item.status]?.includes(next)) {
    return json(res, 409, { error: "invalid_transition", current: item.status, requested: next });
  }
  if (next === "CLOSED" && !isCompleteRca(state.rcas.get(id))) {
    return json(res, 422, { error: "rca_required", message: "Complete RCA is mandatory before CLOSED" });
  }

  await withWriteLock(async () => {
    item.status = next;
    item.updatedAt = new Date().toISOString();
    if (next === "CLOSED") item.endTime = state.rcas.get(id).endTime;
    await persistWorkItems();
    refreshDashboardCache();
  });
  return json(res, 200, item);
}

async function handleRca(req, res, id) {
  const item = state.workItems.get(id);
  if (!item) return notFound(res);
  const body = await readBody(req);
  const rca = {
    workItemId: id,
    startTime: body.startTime || item.startTime,
    endTime: body.endTime || new Date().toISOString(),
    rootCauseCategory: body.rootCauseCategory,
    fixApplied: body.fixApplied,
    preventionSteps: body.preventionSteps,
    submittedAt: new Date().toISOString()
  };
  if (!isCompleteRca(rca)) {
    return json(res, 422, { error: "incomplete_rca" });
  }
  const mttrMs = new Date(rca.endTime) - new Date(rca.startTime);
  rca.mttrSeconds = Math.max(0, Math.round(mttrMs / 1000));

  await withWriteLock(async () => {
    state.rcas.set(id, rca);
    item.endTime = rca.endTime;
    item.updatedAt = new Date().toISOString();
    await persistRcas();
    await persistWorkItems();
  });
  return json(res, 201, rca);
}

async function router(req, res) {
  if (req.method === "OPTIONS") return json(res, 204, {});
  const url = new URL(req.url, `http://${req.headers.host}`);
  const parts = url.pathname.split("/").filter(Boolean);

  try {
    if (req.method === "GET" && url.pathname === "/health") {
      return json(res, 200, {
        status: "ok",
        queueDepth: state.queue.length,
        activeIncidents: state.dashboardCache.length,
        metrics: state.metrics
      });
    }
    if (req.method === "POST" && url.pathname === "/api/signals") return handleIngest(req, res);
    if (req.method === "GET" && url.pathname === "/api/incidents") {
      return json(res, 200, { incidents: state.dashboardCache });
    }
    if (parts[0] === "api" && parts[1] === "incidents" && parts[2]) {
      const item = state.workItems.get(parts[2]);
      if (!item) return notFound(res);
      if (req.method === "GET" && parts.length === 3) {
        return json(res, 200, {
          incident: item,
          rca: state.rcas.get(item.id) || null,
          signals: state.rawByWorkItem.get(item.id) || []
        });
      }
      if (req.method === "POST" && parts[3] === "state") return handleStateChange(req, res, parts[2]);
      if (req.method === "POST" && parts[3] === "rca") return handleRca(req, res, parts[2]);
    }
    if (req.method === "GET" && url.pathname === "/api/metrics") {
      return json(res, 200, {
        metrics: state.metrics,
        activeBySeverity: state.dashboardCache.reduce((acc, item) => {
          acc[item.severity] = (acc[item.severity] || 0) + 1;
          return acc;
        }, {})
      });
    }
    return notFound(res);
  } catch (error) {
    console.error(error);
    return json(res, 500, { error: "internal_error", message: error.message });
  }
}

export async function createApp() {
  await ensureDataDir();
  await loadState();
  return createServer(router);
}

if (path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  const server = await createApp();
  server.listen(PORT, () => {
    console.log(`IMS backend listening on http://localhost:${PORT}`);
    startBackgroundWorkers();
  });
}
