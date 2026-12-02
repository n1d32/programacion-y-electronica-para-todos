/* Panel del hub — sin frameworks. Recibe el estado por SSE y manda órdenes por POST. */
"use strict";
(function () {
  // Escala del gauge: bulbo húmedo en °C.
  const TW_SCALE_MIN = 10;
  const TW_SCALE_MAX = 40;
  const TW_CEILING = 35;   // Sherwood & Huber (2010): referencia teórica, nunca dispara nada
  const WARN_BAND = 3;     // franja de aviso: límite − 3 °C (igual que el firmware)

  // Humedad: rango del deslizador (igual que MIN/MAX_HUMIDITY del hub y del firmware).
  const RH_MIN = 30;
  const RH_MAX = 100;
  const RH_STEP = 5;
  const RH_DEFAULT = 60;

  // Límite de compensabilidad: 25 °C en aire seco, 31 °C en aire saturado.
  // Copia exacta de criticalTwC() del firmware (casa_hub.ino).
  const TW_MIN_C = 25;
  const TW_MAX_C = 31;
  const RH_DRY = 20;
  const RH_WET = 90;

  const FAN_MODES = [
    { value: "auto", label: "Automático" },
    { value: "on", label: "Encender" },
    { value: "off", label: "Apagar" },
  ];
  const FAN_SUB = { auto: "automático por Tw", on: "encendido a mano", off: "apagado a mano" };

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

  function numOrNull(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  function pct(value, min = TW_SCALE_MIN, max = TW_SCALE_MAX) {
    return Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
  }

  // Mismo cálculo que criticalTwC() en casa_hub.ino y mock_devices.js.
  function criticalTw(humidity) {
    const rh = Number.isFinite(humidity) ? humidity : RH_DEFAULT;
    const limit = TW_MIN_C + ((TW_MAX_C - TW_MIN_C) * (rh - RH_DRY)) / (RH_WET - RH_DRY);
    return Math.min(TW_MAX_C, Math.max(TW_MIN_C, limit));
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
        <p class="temp__sub" data-field="sub">bulbo húmedo · esperando el sensor</p>
        <div class="gauge" aria-hidden="true">
          <div class="gauge__zones" data-field="zones"></div>
          <div class="gauge__ceiling" data-field="ceiling"></div>
          <div class="gauge__mark" data-field="mark"></div>
          <div class="gauge__needle" data-field="needle"></div>
        </div>
        <div class="gauge__scale"><span>${TW_SCALE_MIN} °C</span><span data-field="limit">límite —</span><span>${TW_SCALE_MAX} °C</span></div>
        <div class="fan" data-field="fan">
          <div class="fan__rotor" aria-hidden="true"><i></i><i></i><i></i><b></b></div>
          <p class="fan__copy">
            <span data-field="fancopy">Ventilador apagado</span>
            <small data-field="fansub">automático por Tw</small>
          </p>
        </div>
        <div class="controls">
          <div class="segmented" role="group" aria-label="Ventilador">
            ${FAN_MODES.map(
              (mode) => `<button type="button" data-action="fan" data-value="${mode.value}">${mode.label}</button>`,
            ).join("")}
          </div>
          <label class="humidity">
            <span>Humedad <b data-field="hum">${RH_DEFAULT} %</b> <em>simulada</em></span>
            <input type="range" min="${RH_MIN}" max="${RH_MAX}" step="${RH_STEP}" value="${RH_DEFAULT}" data-action="humidity" aria-label="Humedad relativa simulada">
          </label>
          <p class="hint">La humedad es simulada: al subirla el límite del cuerpo humano se corre hacia arriba. Automático enciende el ventilador al llegar al límite; Encender y Apagar lo fuerzan a mano.</p>
        </div>
        <footer class="card__foot">
          <span class="sync" data-field="sync">—</span>
          <span class="age" data-field="age">—</span>
        </footer>
      </article>`;
  }

  function bindCard(card, id) {
    card.addEventListener("click", (event) => {
      const button = event.target.closest('button[data-action="fan"]');
      if (!button) return;
      sendOrder(id, { fan: button.dataset.value });
    });

    const slider = card.querySelector('input[data-action="humidity"]');
    // Al mover el deslizador la tarjeta responde al instante: el límite, la
    // franja amarilla y el color se recalculan antes de que conteste el hub.
    slider.addEventListener("input", () => {
      const device = state.devices.get(id) || {};
      paintReadout(card, numOrNull(device.tw), numOrNull(device.temperature), Number(slider.value), Boolean(device.online));
    });
    slider.addEventListener("change", () => {
      sendOrder(id, { humidity: Number(slider.value) });
    });
  }

  // ── Zonas: seguro · aviso · sin compensación ───────────────
  function toneOf(tw, humidity) {
    if (tw == null) return "none";
    const limit = criticalTw(humidity);
    if (tw >= limit) return "hot";
    if (tw >= limit - WARN_BAND) return "warn";
    return "safe";
  }

  function toneLabel(tw, humidity, online) {
    if (tw == null) return online ? "leyendo el sensor…" : "sin datos";
    if (!online) return "última lectura";
    const limit = criticalTw(humidity);
    if (tw >= limit) return "sin compensación";
    if (tw >= limit - WARN_BAND) return "estrés inminente";
    return "zona segura";
  }

  function paintReadout(card, tw, temperature, humidity, online) {
    const limit = criticalTw(humidity);
    const warnEdge = limit - WARN_BAND;

    card.dataset.tone = toneOf(tw, humidity);
    setField(card, "temp", tw == null ? "—" : tw.toFixed(1));
    setField(card, "label", toneLabel(tw, humidity, online));
    setField(card, "limit", `límite ${limit.toFixed(1)} °C`);
    setField(card, "hum", `${Math.round(humidity)} %`);
    setField(
      card,
      "sub",
      temperature == null
        ? "bulbo húmedo · esperando el sensor"
        : `bulbo húmedo · aire ${temperature.toFixed(1)} °C · humedad ${Math.round(humidity)} %`,
    );

    // Las franjas del gauge salen del límite, así que se corren con la humedad.
    card.querySelector('[data-field="zones"]').style.background =
      `linear-gradient(90deg,#34d399 0 ${pct(warnEdge)}%,#fbbf24 ${pct(warnEdge)}% ${pct(limit)}%,#f87171 ${pct(limit)}% 100%)`;
    card.querySelector('[data-field="mark"]').style.left = `${pct(limit)}%`;
    card.querySelector('[data-field="ceiling"]').style.left = `${pct(TW_CEILING)}%`;

    const needle = card.querySelector('[data-field="needle"]');
    needle.hidden = tw == null;
    needle.style.left = `${pct(tw == null ? TW_SCALE_MIN : tw)}%`;

    const slider = card.querySelector('input[data-action="humidity"]');
    if (document.activeElement !== slider) slider.value = String(Math.round(humidity));
  }

  function renderCard(device) {
    const card = state.cards.get(device.id);
    if (!card) return;

    const online = Boolean(device.online);
    const temperature = numOrNull(device.temperature);
    const tw = numOrNull(device.tw);
    const fanMode = FAN_SUB[device.fanMode] ? device.fanMode : "auto";
    const age = ageOf(device);

    // Si el dedo está en el deslizador manda el deslizador, no el último estado.
    const slider = card.querySelector('input[data-action="humidity"]');
    const savedHumidity = numOrNull(device.humidity);
    const humidity = document.activeElement === slider
      ? Number(slider.value)
      : (savedHumidity == null ? RH_DEFAULT : savedHumidity);

    card.style.setProperty("--accent", device.color || "#667eea");
    card.classList.toggle("is-offline", !online);
    card.classList.toggle("is-live", online);

    setField(card, "chip", online ? "en línea" : "sin conexión");
    paintReadout(card, tw, temperature, humidity, online);

    card.querySelector('[data-field="fan"]').classList.toggle("is-on", Boolean(device.fan));
    setField(card, "fancopy", device.fan ? "Ventilador encendido" : "Ventilador apagado");
    setField(card, "fansub", online ? FAN_SUB[fanMode] : "sin conexión");

    card.querySelectorAll('button[data-action="fan"]').forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.value === fanMode));
    });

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

  function setLink(next) {
    if (state.link === next) return;
    state.link = next;
    const ok = next === "ok";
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

