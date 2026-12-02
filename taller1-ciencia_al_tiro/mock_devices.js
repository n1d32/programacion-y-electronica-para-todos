#!/usr/bin/env node
/*
 * mock_devices.js — 4 ESP32 falsos para ensayar el hub sin placas.
 * Cada uno mide una temperatura que sube sola y baja con el ventilador,
 * calcula el bulbo húmedo con la humedad que le manda el panel y aplica el
 * estado deseado que recibe. Mismo cálculo que casa_hub.ino y app.js.
 *
 *   node mock_devices.js
 *   HUB_URL=http://192.168.0.50:8080 node mock_devices.js
 *   COUNT=2 INTERVAL=500 node mock_devices.js
 */

const HUB_URL = (process.env.HUB_URL || "http://localhost:8080").replace(/\/+$/, "");
const COUNT = Math.max(1, Math.min(8, Number(process.env.COUNT || 4)));
const INTERVAL = Math.max(200, Number(process.env.INTERVAL || 1000));
const HYSTERESIS = 1.0;
const DEFAULT_HUMIDITY = 60;

const TW_MIN_C = 25;
const TW_MAX_C = 31;
const RH_DRY = 20;
const RH_WET = 90;

// Límite de compensabilidad (igual que criticalTwC() en casa_hub.ino).
function criticalTw(humidity) {
  const limit = TW_MIN_C + ((TW_MAX_C - TW_MIN_C) * (humidity - RH_DRY)) / (RH_WET - RH_DRY);
  return Math.min(TW_MAX_C, Math.max(TW_MIN_C, limit));
}

// Bulbo húmedo (Stull 2011), con el tope Tw ≤ T de la fórmula.
function wetBulb(tAir, humidity) {
  const R = Math.min(100, Math.max(1, humidity));
  const tw = tAir * Math.atan(0.151977 * Math.sqrt(R + 8.313659))
    + Math.atan(tAir + R)
    - Math.atan(R - 1.676331)
    + 0.00391838 * Math.pow(R, 1.5) * Math.atan(0.023101 * R)
    - 4.686035;
  return Math.min(tw, tAir);
}

const devices = Array.from({ length: COUNT }, (_, index) => ({
  id: `casa${index + 1}`,
  temp: 21.5 + index * 0.7,
  target: 34.5 + (index % 2) * 1.2,   // aire caliente de verdad: así se llega al límite
  fan: false,
  fanMode: "auto",
  humidity: DEFAULT_HUMIDITY,
  applied: 0,
}));

function step(device, dt) {
  const target = device.fan ? device.target - 6 : device.target;
  const rate = device.fan ? 0.5 : 0.18;
  device.temp += (target - device.temp) * rate * dt;
  device.temp += (Math.random() - 0.5) * 0.12;
  device.temp = Math.max(12, Math.min(38, device.temp));

  device.tw = wetBulb(device.temp, device.humidity);
  const limit = criticalTw(device.humidity);

  if (device.fanMode === "on") {
    device.fan = true;
  } else if (device.fanMode === "off") {
    device.fan = false;
  } else if (!device.fan && device.tw >= limit) {
    device.fan = true;
  } else if (device.fan && device.tw <= limit - HYSTERESIS) {
    device.fan = false;
  }
}

function parseReply(text) {
  const out = {};
  for (const line of text.split("\n")) {
    const [key, value] = line.split("=");
    if (key && value !== undefined) out[key.trim()] = value.trim();
  }
  return out;
}

function applyDesired(device, reply) {
  const version = Number.parseInt(reply.ver, 10);
  if (!Number.isFinite(version) || version === device.applied) return;
  device.applied = version;

  const fanMode = ["auto", "on", "off"].includes(reply.fan) ? reply.fan : "auto";
  const humidity = Number.parseFloat(reply.hum);
  if (Number.isFinite(humidity)) device.humidity = Math.min(100, Math.max(30, humidity));

  device.fanMode = fanMode;
  device.tw = wetBulb(device.temp, device.humidity);
  console.log(
    `[${device.id}] ver=${version} · ventilador=${fanMode} · fan=${device.fan ? "ON" : "off"} · humedad=${device.humidity} % · Tw=${device.tw.toFixed(1)} C (límite ${criticalTw(device.humidity).toFixed(1)})`,
  );
}

async function tick(device, dt) {
  step(device, dt);
  const body = new URLSearchParams({
    t: device.temp.toFixed(1),
    tw: device.tw.toFixed(1),
    fan: device.fan ? "1" : "0",
    ver: String(device.applied),
  });

  try {
    const response = await fetch(`${HUB_URL}/api/dev/${device.id}/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (!response.ok) {
      console.warn(`[${device.id}] hub respondió ${response.status}`);
      return;
    }
    applyDesired(device, parseReply(await response.text()));
  } catch (error) {
    console.warn(`[${device.id}] sin hub: ${error.message}`);
  }
}

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min((now - lastTick) / 1000, 2);
  lastTick = now;
  for (const device of devices) tick(device, dt);
}, INTERVAL);

console.log(`Simulando ${COUNT} casa(s) contra ${HUB_URL} cada ${INTERVAL} ms. Ctrl+C para terminar.`);
