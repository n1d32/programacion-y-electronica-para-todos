#!/usr/bin/env node
/*
 * server.js — hub del taller "Casa Sustentable"
 * =============================================
 * Las casas (ESP32) son clientes: reportan su estado y reciben el estado
 * deseado. El hub sirve el panel a las tablets y les empuja los cambios.
 *
 *   ESP32 ──POST /api/dev/<id>/telemetry──► hub ──SSE──► tablets
 *         ◄──── mode/fan/thr/ver ─────────┘
 *
 * Uso:
 *   node server.js          → http://0.0.0.0:8080
 *   PORT=3000 node server.js
 *
 * Sin dependencias npm. Identidad de cada casa = DEVICE_ID del firmware
 * (casa1, casa2, …), que debe coincidir con hub/devices.json.
 */

const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || "0.0.0.0";
const OFFLINE_MS = 5000;
const MIN_THRESHOLD = 15;
const MAX_THRESHOLD = 35;

const PUBLIC_DIR = path.join(__dirname, "public");
const CONFIG_PATH = path.join(__dirname, "devices.json");
const DATA_DIR = path.join(__dirname, "data");
const CSV_PATH = path.join(DATA_DIR, "telemetry.csv");

// ── Configuración (devices.json) ───────────────────────────────────
const DEFAULT_DEVICES = [
  { id: "casa1", name: "Casa 1", color: "#38bdf8" },
  { id: "casa2", name: "Casa 2", color: "#a78bfa" },
  { id: "casa3", name: "Casa 3", color: "#fbbf24" },
  { id: "casa4", name: "Casa 4", color: "#34d399" },
];

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  } catch {
    return {};   // si no existe o está roto, usamos los valores por defecto
  }
}

const config = loadConfig();
const hubName = typeof config.hubName === "string" && config.hubName.trim()
  ? config.hubName.trim()
  : "Taller Casa Sustentable";
const thresholdDefault = Number.isFinite(Number(config.thresholdDefault))
  ? Math.round(Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, Number(config.thresholdDefault))) * 10) / 10
  : 24;
const deviceList = Array.isArray(config.devices) && config.devices.length
  ? config.devices
  : DEFAULT_DEVICES;
const savedDesired = config.desired && typeof config.desired === "object" ? config.desired : {};

// ── Estado en memoria ──────────────────────────────────────────────
const devices = new Map();

for (const entry of deviceList) {
  const saved = savedDesired[entry.id] || {};
  devices.set(entry.id, {
    id: entry.id,
    name: entry.name || entry.id,
    color: /^#[0-9a-f]{6}$/i.test(entry.color || "") ? entry.color : "#667eea",
    online: false,
    lastSeen: 0,
    telemetry: null,
    desired: {
      mode: saved.mode === "manual" ? "manual" : "auto",
      fan: saved.fan === true,
      threshold: Number.isFinite(Number(saved.threshold)) ? Number(saved.threshold) : thresholdDefault,
      version: Number.isFinite(Number(saved.version)) ? Number(saved.version) : 1,
    },
  });
}

// ── Bitácora (lo que ve el panel y la consola) ─────────────────────
const events = [];
let eventSeq = 0;

function logEvent(text) {
  events.unshift({ seq: ++eventSeq, at: Date.now(), text });
  if (events.length > 50) events.pop();
  console.log(text);
}

// ── Persistencia de "desired" (no perder el estado al reiniciar) ────
function writeConfigNow() {
  const out = {
    hubName,
    thresholdDefault,
    devices: deviceList,
    desired: Object.fromEntries([...devices.values()].map((d) => [d.id, d.desired])),
  };
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(out, null, 2)}\n`);
}

let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeConfigNow, 500);
}

// ── Historial CSV ──────────────────────────────────────────────────
let csvBuffer = [];

function flushCsv() {
  if (!csvBuffer.length) return;
  const chunk = `${csvBuffer.join("\n")}\n`;
  csvBuffer = [];
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(CSV_PATH)) {
    fs.writeFileSync(CSV_PATH, "timestamp,device,temperature,fan,threshold\n");
  }
  fs.appendFileSync(CSV_PATH, chunk);
}
setInterval(flushCsv, 5000).unref();

function appendCsv(device) {
  const t = device.telemetry;
  csvBuffer.push(
    [new Date().toISOString(), device.id, t.temperature == null ? "" : t.temperature, t.fan ? 1 : 0, device.desired.threshold.toFixed(1)].join(","),
  );
  if (csvBuffer.length > 400) flushCsv();
}

// ── Foto del estado para el panel ──────────────────────────────────
function snapshot() {
  const now = Date.now();
  const list = [...devices.values()].map((device) => {
    const t = device.telemetry;
    return {
      id: device.id,
      name: device.name,
      color: device.color,
      online: device.online,
      lastSeen: device.lastSeen || null,
      temperature: t ? t.temperature : null,
      valid: t ? t.valid : false,
      fan: t ? t.fan : false,
      mode: device.desired.mode,
      threshold: device.desired.threshold,
      version: device.desired.version,
      appliedVersion: t ? t.appliedVersion : 0,
      pending: Boolean(t && t.appliedVersion < device.desired.version),
    };
  });
  return {
    now,
    hubName,
    online: list.filter((item) => item.online).length,
    total: list.length,
    devices: list,
    events: events.slice(0, 12),
  };
}

// ── Server-Sent Events (empuja el estado a las tablets) ────────────
const sseClients = new Set();

function broadcast() {
  if (!sseClients.size) return;
  const frame = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

// ── Utilidades HTTP ────────────────────────────────────────────────
function send(res, code, type, body) {
  res.writeHead(code, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendJson(res, code, payload) {
  send(res, code, "application/json; charset=utf-8", JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 4096) req.destroy();
    });
    req.on("end", () => resolve(data));
  });
}

function toBool(value) {
  return value === "1" || value === "true";
}

// ── Canal de las casas: telemetría ⇄ estado deseado ────────────────
async function handleTelemetry(req, res, id) {
  const device = devices.get(id);
  if (!device) {
    sendJson(res, 404, { error: "casa no encontrada" });
    return;
  }

  const form = new URLSearchParams(await readBody(req));
  const temperature = Number.parseFloat(form.get("t"));
  const wasOnline = device.online;

  device.online = true;
  device.lastSeen = Date.now();
  device.telemetry = {
    temperature: Number.isFinite(temperature) ? Math.round(temperature * 10) / 10 : null,
    valid: Number.isFinite(temperature) && (form.get("valid") === null || toBool(form.get("valid"))),
    fan: toBool(form.get("fan")),
    appliedVersion: Number.parseInt(form.get("ver"), 10) || 0,
  };

  if (!wasOnline) logEvent(`${device.name} en línea`);
  appendCsv(device);
  broadcast();

  const desired = device.desired;
  send(
    res,
    200,
    "text/plain; charset=utf-8",
    `mode=${desired.mode}\nfan=${desired.fan ? 1 : 0}\nthr=${desired.threshold.toFixed(1)}\nver=${desired.version}\n`,
  );
}

// ── Canal de las tablets: órdenes del panel ────────────────────────
async function handleState(req, res, id) {
  const device = devices.get(id);
  if (!device) {
    sendJson(res, 404, { error: "casa no encontrada" });
    return;
  }

  const raw = await readBody(req);
  let payload = {};
  if (raw.trim().startsWith("{")) {
    try {
      payload = JSON.parse(raw);
    } catch {
      sendJson(res, 400, { error: "JSON inválido" });
      return;
    }
  } else {
    payload = Object.fromEntries(new URLSearchParams(raw));
  }

  const changes = [];

  if (payload.mode !== undefined) {
    const mode = String(payload.mode).toLowerCase();
    if (mode !== "auto" && mode !== "manual") {
      sendJson(res, 400, { error: "mode debe ser auto o manual" });
      return;
    }
    if (device.desired.mode !== mode) changes.push(`modo ${mode}`);
    device.desired.mode = mode;
  }

  if (payload.fan !== undefined) {
    const fan = toBool(payload.fan);
    if (device.desired.fan !== fan) changes.push(`ventilador ${fan ? "ON" : "off"}`);
    device.desired.fan = fan;
    // Tocar el ventilador implica modo manual (misma regla que el firmware).
    if (payload.mode === undefined && device.desired.mode !== "manual") {
      changes.push("modo manual");
      device.desired.mode = "manual";
    }
  }

  if (payload.threshold !== undefined) {
    const value = Number.parseFloat(payload.threshold);
    if (!Number.isFinite(value) || value < MIN_THRESHOLD || value > MAX_THRESHOLD) {
      sendJson(res, 400, { error: `threshold fuera de rango (${MIN_THRESHOLD} a ${MAX_THRESHOLD})` });
      return;
    }
    const rounded = Math.round(value * 10) / 10;
    if (Math.abs(device.desired.threshold - rounded) > 0.001) {
      changes.push(`umbral ${rounded.toFixed(1)} C`);
      device.desired.threshold = rounded;
    }
  }

  if (!changes.length) {
    sendJson(res, 200, { ok: true, changed: false, version: device.desired.version });
    return;
  }

  device.desired.version += 1;
  persist();
  logEvent(`${device.name} → ${changes.join(", ")}`);
  broadcast();
  sendJson(res, 200, { ok: true, changed: true, version: device.desired.version });
}

// ── Canal de las tablets: SSE ──────────────────────────────────────
function handleEvents(req, res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.write("retry: 2000\n\n");
  sseClients.add(res);
  res.write(`event: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
  req.on("close", () => sseClients.delete(res));
}

// ── Archivos estáticos (el panel) ──────────────────────────────────
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function serveStatic(res, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const filePath = path.join(PUBLIC_DIR, relative);
  fs.readFile(filePath, (error, data) => {
    if (error) {
      send(res, 404, "text/plain; charset=utf-8", "archivo no encontrado");
      return;
    }
    send(res, 200, MIME[path.extname(filePath)] || "application/octet-stream", data);
  });
}

// ── Router ─────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "hub"}`);
  const pathname = decodeURIComponent(url.pathname);
  const method = req.method || "GET";

  const telemetry = pathname.match(/^\/api\/dev\/([^/]+)\/telemetry$/);
  if (telemetry && method === "POST") {
    await handleTelemetry(req, res, telemetry[1]);
    return;
  }

  if (pathname === "/api/events" && method === "GET") {
    handleEvents(req, res);
    return;
  }

  if (pathname === "/api/devices" && method === "GET") {
    sendJson(res, 200, snapshot());
    return;
  }

  if (pathname === "/api/health" && method === "GET") {
    const state = snapshot();
    sendJson(res, 200, { ok: true, online: state.online, total: state.total });
    return;
  }

  const stateRoute = pathname.match(/^\/api\/devices\/([^/]+)\/state$/);
  if (stateRoute && method === "POST") {
    await handleState(req, res, stateRoute[1]);
    return;
  }

  if (pathname === "/api/log.csv" && method === "GET") {
    if (!fs.existsSync(CSV_PATH)) {
      sendJson(res, 404, { error: "todavía no hay historial" });
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="telemetry.csv"',
      "Cache-Control": "no-store",
    });
    fs.createReadStream(CSV_PATH).pipe(res);
    return;
  }

  if (pathname.startsWith("/api/")) {
    sendJson(res, 404, { error: "ruta no encontrada" });
    return;
  }

  serveStatic(res, pathname);
});

// ── Vigilante de conexión ──────────────────────────────────────────
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const device of devices.values()) {
    if (device.online && now - device.lastSeen > OFFLINE_MS) {
      device.online = false;
      logEvent(`${device.name} sin conexión`);
      changed = true;
    }
  }
  if (changed) broadcast();
}, 1000).unref();

// ── Arranque y cierre ──────────────────────────────────────────────
function shutdown() {
  flushCsv();
  try {
    writeConfigNow();
  } catch {
    /* no importa al salir */
  }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.listen(PORT, HOST, () => {
  console.log(`Hub "${hubName}" · puerto ${PORT}`);
  for (const iface of Object.keys(os.networkInterfaces())) {
    for (const net of os.networkInterfaces()[iface] || []) {
      if (net.family === "IPv4" && !net.internal) {
        console.log(`  Panel: http://${net.address}:${PORT}`);
      }
    }
  }
  console.log(`  Casas: ${[...devices.values()].map((d) => d.name).join(" · ")}`);
});
