/* Panel del hub — sin frameworks. Recibe el estado por SSE y manda órdenes por POST. */
"use strict";
(function () {
  const MIN_T = 15;
  const MAX_T = 35;

  const $ = (selector, root = document) => root.querySelector(selector);

  const els = {
    grid: $("#grid"),
    banner: $("#banner"),
    toast: $("#toast"),
    hubName: $("#hub-name"),
    hubSub: $("#hub-sub"),
    linkState: $("#link-state"),
    onlineCount: $("#online-count"),
    logList: $("#log-list"),
    logEmpty: $("#log-empty"),
  };

  const state = {
    devices: new Map(),
    cards: new Map(),
    lastLogSeq: 0,
    link: "idle",
    skew: 0,
  };

  // ── Utilidades ─────────────────────────────────────────────
  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (char) => {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  function pct(value) {
    return Math.max(0, Math.min(100, ((value - MIN_T) / (MAX_T - MIN_T)) * 100));
  }

  function fmtAge(ms) {
    if (ms == null) return "—";
    const seconds = Math.round(ms / 1000);
    if (seconds < 2) return "1 s";
    if (seconds < 60) return `${seconds} s`;
    return `${Math.floor(seconds / 60)} min`;
  }

  function ageOf(device) {
    if (!device.lastSeen) return null;
    return Math.max(0, Date.now() - state.skew - device.lastSeen);
  }

  function setField(root, field, value) {
    const node = root.querySelector(`[data-field="${field}"]`);
    if (node && node.textContent !== value) node.textContent = value;
  }

  let toastTimer = null;
  function toast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 3000);
  }

  // ── Tarjeta de cada casa ───────────────────────────────────
  function cardHtml(device) {
    return `
      <article class="card" data-id="${escapeHtml(device.id)}" style="--accent:${escapeHtml(device.color || "#667eea")}">
        <header class="card__head">
          <span class="card__dot" aria-hidden="true"></span>
          <h2 class="card__name">${escapeHtml(device.name)}</h2>
          <span class="chip" data-field="chip">sin datos</span>
        </header>
        <div class="readout">
          <div class="temp"><span class="temp__value" data-field="temp">—</span><span class="temp__unit">°C</span></div>
          <p class="temp__label" data-field="label">esperando la primera lectura</p>
        </div>
        <div class="gauge" aria-hidden="true">
          <div class="gauge__fill" data-field="fill"></div>
          <div class="gauge__mark" data-field="mark"></div>
        </div>
        <div class="gauge__scale" aria-hidden="true"><span>15 °C</span><span>35 °C</span></div>
        <div class="fan" data-field="fan">
          <div class="fan__rotor" aria-hidden="true"><i></i><i></i><i></i><b></b></div>
          <p class="fan__copy">
            <span data-field="fancopy">Ventilador apagado</span>
            <small data-field="fansub">modo automático</small>
          </p>
        </div>
        <div class="controls">
          <div class="segmented" role="group" aria-label="Modo de control">
            <button type="button" data-action="mode" data-value="auto">Automático</button>
            <button type="button" data-action="mode" data-value="manual">Manual</button>
          </div>
          <div class="fanbtns">
            <button type="button" data-action="fan" data-value="1">Encender</button>
            <button type="button" data-action="fan" data-value="0">Apagar</button>
          </div>
          <label class="threshold">
            <span>Umbral <b data-field="thr">24.0 °C</b></span>
            <input type="range" min="${MIN_T}" max="${MAX_T}" step="0.5" value="24" data-action="threshold" aria-label="Umbral de temperatura">
          </label>
          <p class="hint" data-field="hint">En automático el ventilador se enciende solo al pasar el umbral.</p>
        </div>
        <footer class="card__foot">
          <span class="sync" data-field="sync">—</span>
          <span class="age" data-field="age">—</span>
        </footer>
      </article>`;
  }

  function bindCard(card, id) {
    card.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-action]");
      if (!button) return;
      if (button.dataset.action === "mode") {
        sendOrder(id, { mode: button.dataset.value });
      } else if (button.dataset.action === "fan") {
        sendOrder(id, { fan: button.dataset.value === "1" });
      }
    });

    const slider = card.querySelector('input[data-action="threshold"]');
    slider.addEventListener("input", () => {
      const value = Number(slider.value);
      setField(card, "thr", `${value.toFixed(1)} °C`);
      card.querySelector('[data-field="mark"]').style.left = `${pct(value)}%`;
    });
    slider.addEventListener("change", () => {
      sendOrder(id, { threshold: Number(slider.value) });
    });
  }

  function toneOf(temperature, threshold) {
    if (temperature == null) return "none";
    if (temperature >= threshold) return "hot";
    if (temperature >= threshold - 2) return "warm";
    return "cold";
  }

  function toneLabel(temperature, threshold, online) {
    if (temperature == null) return online ? "leyendo el sensor…" : "sin datos";
    if (!online) return "última lectura";
    if (temperature >= threshold) return "sobre el umbral · enfriando";
    if (temperature >= threshold - 2) return "templado";
    return "fresco";
  }

  function renderCard(device) {
    const card = state.cards.get(device.id);
    if (!card) return;

    const online = Boolean(device.online);
    const temperature = typeof device.temperature === "number" ? device.temperature : null;
    const threshold = Number.isFinite(device.threshold) ? device.threshold : 24;
    const age = ageOf(device);

    card.style.setProperty("--accent", device.color || "#667eea");
    card.classList.toggle("is-offline", !online);
    card.classList.toggle("is-live", online);
    card.dataset.tone = toneOf(temperature, threshold);

    setField(card, "chip", online ? "en línea" : "sin conexión");
    setField(card, "temp", temperature == null ? "—" : temperature.toFixed(1));
    setField(card, "label", toneLabel(temperature, threshold, online));

    card.querySelector('[data-field="fill"]').style.width = temperature == null ? "0%" : `${pct(temperature)}%`;
    card.querySelector('[data-field="mark"]').style.left = `${pct(threshold)}%`;

    card.querySelector('[data-field="fan"]').classList.toggle("is-on", Boolean(device.fan));
    setField(card, "fancopy", device.fan ? "Ventilador encendido" : "Ventilador apagado");
    setField(card, "fansub", !online ? "sin conexión" : device.mode === "auto" ? "modo automático" : "modo manual");

    card.querySelectorAll('[data-action="mode"]').forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.value === device.mode));
    });
    card.querySelectorAll('[data-action="fan"]').forEach((button) => {
      const wantsOn = button.dataset.value === "1";
      button.classList.toggle("is-active", device.mode === "manual" && Boolean(device.fan) === wantsOn);
    });

    setField(card, "thr", `${threshold.toFixed(1)} °C`);
    const slider = card.querySelector('input[data-action="threshold"]');
    if (document.activeElement !== slider) slider.value = String(threshold);

    setField(
      card,
      "hint",
      device.mode === "auto"
        ? "En automático el ventilador se enciende solo al pasar el umbral."
        : "En manual el ventilador obedece a estos botones; el umbral queda de referencia.",
    );

    const sync = card.querySelector('[data-field="sync"]');
    let text = "aplicado ✓";
    let cssClass = "is-ok";
    if (!online) {
      text = age == null ? "nunca conectada" : `sin señal hace ${fmtAge(age)}`;
      cssClass = "is-off";
    } else if (device.pending) {
      text = "aplicando…";
      cssClass = "is-pending";
    }
    sync.textContent = text;
    sync.className = `sync ${cssClass}`;

    setField(card, "age", online ? `actualizado hace ${fmtAge(age == null ? 0 : age)}` : "—");
  }

  async function sendOrder(id, payload) {
    try {
      const response = await fetch(`/api/devices/${encodeURIComponent(id)}/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const info = await response.json().catch(() => ({}));
        throw new Error(info.error || `HTTP ${response.status}`);
      }
    } catch (error) {
      toast(`No se pudo enviar la orden: ${error.message}`);
    }
  }

  function renderHeader(snapshot) {
    els.hubName.textContent = snapshot.hubName || "Casa Sustentable";
    els.onlineCount.textContent = `${snapshot.online}/${snapshot.total} en línea`;
    const clock = new Date().toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit" });
    els.hubSub.textContent = `${snapshot.total} casas en vivo · ${clock}`;
  }

  function ensureCard(device) {
    let card = state.cards.get(device.id);
    if (card) return card;
    const holder = document.createElement("div");
    holder.innerHTML = cardHtml(device).trim();
    card = holder.firstElementChild;
    bindCard(card, device.id);
    els.grid.appendChild(card);
    state.cards.set(device.id, card);
    return card;
  }

  function render(snapshot) {
    state.skew = Date.now() - snapshot.now;
    renderHeader(snapshot);

    const order = [];
    for (const device of snapshot.devices) {
      ensureCard(device);
      state.devices.set(device.id, device);
      order.push(device.id);
    }
    for (const [id, card] of state.cards) {
      if (!state.devices.has(id)) {
        card.remove();
        state.cards.delete(id);
      }
    }
    const current = Array.from(els.grid.children).map((node) => node.dataset.id);
    if (current.join("|") !== order.join("|")) {
      for (const id of order) els.grid.appendChild(state.cards.get(id));
    }

    for (const device of snapshot.devices) renderCard(device);
    renderLog(snapshot.events || []);
  }

  function renderLog(events) {
    if (!events.length) return;
    const fresh = events.filter((event) => event.seq > state.lastLogSeq).sort((a, b) => a.seq - b.seq);
    if (!fresh.length) return;
    for (const event of fresh) {
      const item = document.createElement("li");
      const time = document.createElement("time");
      const date = new Date(event.at);
      time.textContent = date.toLocaleTimeString("es-CL", { hour12: false });
      const text = document.createElement("span");
      text.textContent = event.text;
      item.append(time, text);
      els.logList.prepend(item);
    }
    state.lastLogSeq = fresh[fresh.length - 1].seq;
    while (els.logList.children.length > 20) els.logList.lastElementChild.remove();
    els.logEmpty.hidden = true;
  }

  function setLink(mode) {
    if (state.link === mode) return;
    state.link = mode;
    const ok = mode === "ok";
    els.linkState.classList.toggle("is-ok", ok);
    els.linkState.classList.toggle("is-warn", !ok);
    const label = els.linkState.querySelector('[data-field="link"]');
    if (label) label.textContent = ok ? "hub conectado" : "reconectando…";
    els.banner.hidden = ok;
  }

  function connect() {
    const source = new EventSource("/api/events");
    source.addEventListener("open", () => setLink("ok"));
    source.addEventListener("state", (event) => {
      setLink("ok");
      try {
        render(JSON.parse(event.data));
      } catch {
        /* frame incompleto: llega el siguiente */
      }
    });
    source.addEventListener("error", () => setLink("down"));
  }

  connect();

  // Los "hace X s" se refrescan aunque no lleguen datos nuevos.
  setInterval(() => {
    for (const device of state.devices.values()) renderCard(device);
  }, 1000);
})();

