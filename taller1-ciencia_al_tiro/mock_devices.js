#!/usr/bin/env node
/*
 * mock_devices.js — 4 ESP32 falsos para ensayar el hub sin placas.
 * Cada uno mide una temperatura que sube sola y baja con el ventilador,
 * postea su estado al hub y aplica el estado deseado que recibe.
 *
 *   node mock_devices.js
 *   HUB_URL=http://192.168.0.50:8080 node mock_devices.js
 *   COUNT=2 INTERVAL=500 node mock_devices.js
 */

const HUB_URL = (process.env.HUB_URL || "http://localhost:8080").replace(/\/+$/, "");
const COUNT = Math.max(1, Math.min(8, Number(process.env.COUNT || 4)));
const INTERVAL = Math.max(200, Number(process.env.INTERVAL || 1000));
const HYSTERESIS = 1.0;

const devices = Array.from({ length: COUNT }, (_, index) => ({
  id: `casa${index + 1}`,
  temp: 21.5 + index * 0.7,
  target: 27.5 + (index % 2) * 1.5,
  fan: false,
  fanMode: "auto",
  threshold: 24.0,
  applied: 0,
}));

function step(device, dt) {
  const target = device.fan ? device.target - 6 : device.target;
  const rate = device.fan ? 0.5 : 0.18;
  device.temp += (target - device.temp) * rate * dt;
  device.temp += (Math.random() - 0.5) * 0.12;
  device.temp = Math.max(12, Math.min(38, device.temp));

  if (device.fanMode === "on") {
    device.fan = true;
  } else if (device.fanMode === "off") {
    device.fan = false;
  } else if (!device.fan && device.temp >= device.threshold) {
    device.fan = true;
  } else if (device.fan && device.temp <= device.threshold - HYSTERESIS) {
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
  const threshold = Number.parseFloat(reply.thr);
  if (Number.isFinite(threshold)) device.threshold = threshold;

  device.fanMode = fanMode;
  console.log(`[${device.id}] ver=${version} · ventilador=${fanMode} · fan=${device.fan ? "ON" : "off"} · umbral=${device.threshold} C`);
}

async function tick(device, dt) {
  step(device, dt);
  const body = new URLSearchParams({
    t: device.temp.toFixed(1),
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
