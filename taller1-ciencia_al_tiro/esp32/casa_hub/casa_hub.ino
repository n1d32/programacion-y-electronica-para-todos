/*
 * Casa Sustentable — casa conectada al hub (sesión 5)
 * ===================================================
 * El ESP32 ya no es servidor, es cliente:
 *
 *   LM35 ──► ESP32 ──► ventilador + LED RGB
 *               │
 *               └─ cada segundo ──POST──► hub (Node) ──► tablets
 *                          ◄── mode/fan/thr/ver ──┘
 *
 * Solo necesita la URL del hub (una dirección para las 4 casas) y su
 * DEVICE_ID (casa1, casa2, …). Si el hub se cae, sigue regulando solo.
 *
 * Cableado (igual que la sesión 2): LM35 en GPIO34, ventilador en GPIO4,
 * LED RGB en 32/33/25 (ánodo común), LED de estado en GPIO2.
 */

#include <WiFi.h>
#include <HTTPClient.h>

#if __has_include("hub_config.h")
  #include "hub_config.h"
#else
  #error "Falta hub_config.h: copia hub_config.example.h y completa ssid/password/HUB_URL/DEVICE_ID"
#endif

#ifndef DEVICE_ID
  #define DEVICE_ID "casa"
#endif

// ── SENSOR (LM35) ─────────────────────────────────────────
const int lm35_pin = 34;          // ADC1_CH6 · nunca en GPIO14 (ADC2 muere con WiFi)

// ── ACTUADORES ────────────────────────────────────────────
const int fan_pin  = 4;
const int led_pin  = 2;
const int ledR_pin = 32;
const int ledG_pin = 33;
const int ledB_pin = 25;

const int RGB_ON  = LOW;    // LED RGB de ánodo común
const int RGB_OFF = HIGH;

// ── PROCESAMIENTO ─────────────────────────────────────────
const float TEMP_OFFSET_C = 0.0;
const float FILTER_ALPHA  = 0.15;
const float HYSTERESIS_C  = 1.0;
const float MIN_THRESHOLD = 15.0;
const float MAX_THRESHOLD = 35.0;

const unsigned long SAMPLE_INTERVAL_MS = 50;
const unsigned long REPORT_INTERVAL_MS = 1000;

// ── ESTADO ────────────────────────────────────────────────
float temperatureC  = NAN;
float thresholdC    = 24.0;
bool  sensorValid   = false;
bool  fanOn         = false;
bool  autoMode      = true;
bool  manualFanOn   = false;
long  appliedVersion = 0;

unsigned long lastSampleMs = 0;
unsigned long lastReportMs = 0;

// ── SENSING ───────────────────────────────────────────────
float readSensorMillivolts() {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 2
  return analogReadMilliVolts(lm35_pin);
#else
  return analogRead(lm35_pin) * (3300.0 / 4095.0);
#endif
}

void setRGB(bool red, bool green, bool blue) {
  digitalWrite(ledR_pin, red   ? RGB_ON : RGB_OFF);
  digitalWrite(ledG_pin, green ? RGB_ON : RGB_OFF);
  digitalWrite(ledB_pin, blue  ? RGB_ON : RGB_OFF);
}

void sampleTemperature() {
  float mv = readSensorMillivolts();
  sensorValid = (mv > 20.0 && mv < 1500.0);
  if (!sensorValid) return;

  float reading = (mv / 10.0) + TEMP_OFFSET_C;
  if (isnan(temperatureC)) {
    temperatureC = reading;
  } else {
    temperatureC += FILTER_ALPHA * (reading - temperatureC);
  }
}

// ── ACTUATORS ─────────────────────────────────────────────
void updateOutputs() {
  if (autoMode) {
    if (sensorValid) {
      if (!fanOn && temperatureC >= thresholdC) {
        fanOn = true;
      } else if (fanOn && temperatureC <= thresholdC - HYSTERESIS_C) {
        fanOn = false;
      }
    } else {
      fanOn = false;
    }
  } else {
    fanOn = manualFanOn;
  }

  digitalWrite(fan_pin, fanOn ? HIGH : LOW);
  digitalWrite(led_pin, fanOn ? HIGH : LOW);

  // verde = fresco · azul = templado · rojo = sobre el umbral
  if (!sensorValid) {
    setRGB(false, false, false);
  } else if (temperatureC >= thresholdC) {
    setRGB(true, false, false);
  } else if (temperatureC >= thresholdC - 2.0) {
    setRGB(false, false, true);
  } else {
    setRGB(false, true, false);
  }
}

// ── CANAL CON EL HUB ──────────────────────────────────────
void applyDesired(int version, bool manual, bool desiredFan, float desiredThreshold) {
  if (version <= appliedVersion) return;   // ya aplicamos esa versión

  appliedVersion = version;
  autoMode = !manual;
  thresholdC = constrain(desiredThreshold, MIN_THRESHOLD, MAX_THRESHOLD);
  if (!autoMode) manualFanOn = desiredFan;

  updateOutputs();
  Serial.print("Hub -> ver=");
  Serial.print(version);
  Serial.print("  modo=");
  Serial.print(autoMode ? "auto" : "manual");
  Serial.print("  fan=");
  Serial.print(fanOn ? "ON" : "off");
  Serial.print("  umbral=");
  Serial.print(thresholdC, 1);
  Serial.println(" C");
}

// Envía el estado y aplica la respuesta del hub: mode / fan / thr / ver.
void reportToHub() {
  if (WiFi.status() != WL_CONNECTED) return;

  WiFiClient client;
  HTTPClient http;
  String url = String(HUB_URL) + "/api/dev/" + DEVICE_ID + "/telemetry";
  if (!http.begin(client, url)) return;

  http.setTimeout(1500);
  http.addHeader("Content-Type", "application/x-www-form-urlencoded");

  String body = "t=";
  body += sensorValid ? String(temperatureC, 1) : String("");
  body += "&valid=";
  body += sensorValid ? "1" : "0";
  body += "&fan=";
  body += fanOn ? "1" : "0";
  body += "&mode=";
  body += autoMode ? "auto" : "manual";
  body += "&ver=";
  body += String(appliedVersion);

  int code = http.POST(body);
  if (code == 200) {
    String reply = http.getString();
    int version = -1;
    int manual  = -1;
    int fan     = -1;
    float thr   = NAN;

    int start = 0;
    while (start < (int)reply.length()) {
      int end = reply.indexOf('\n', start);
      if (end < 0) end = reply.length();
      String line = reply.substring(start, end);
      line.trim();
      int eq = line.indexOf('=');
      if (eq > 0) {
        String key = line.substring(0, eq);
        String value = line.substring(eq + 1);
        if (key == "ver") version = value.toInt();
        else if (key == "mode") manual = (value == "manual") ? 1 : 0;
        else if (key == "fan") fan = value.toInt();
        else if (key == "thr") thr = value.toFloat();
      }
      start = end + 1;
    }

    if (version >= 0 && manual >= 0 && fan >= 0 && !isnan(thr)) {
      applyDesired(version, manual == 1, fan == 1, thr);
    }
  } else if (code > 0) {
    Serial.print("El hub respondió ");
    Serial.println(code);
  }
  http.end();
}

// ── WiFi ──────────────────────────────────────────────────
void connectWiFi() {
  Serial.print("Conectando a WiFi: ");
  Serial.println(ssid);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(ssid, password);

  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 20000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    WiFi.setSleep(false);
    Serial.print("WiFi OK · IP: ");
    Serial.println(WiFi.localIP());
    Serial.print("Hub: ");
    Serial.println(HUB_URL);
  } else {
    Serial.println("Sin WiFi: se reintenta en segundo plano.");
  }
}

// ── SETUP / LOOP ──────────────────────────────────────────
void setup() {
  pinMode(fan_pin, OUTPUT);
  pinMode(led_pin, OUTPUT);
  pinMode(ledR_pin, OUTPUT);
  pinMode(ledG_pin, OUTPUT);
  pinMode(ledB_pin, OUTPUT);

  digitalWrite(fan_pin, LOW);
  digitalWrite(led_pin, LOW);
  setRGB(false, false, false);

  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("=== Casa Sustentable · casa conectada al hub ===");
  Serial.print("DEVICE_ID: ");
  Serial.println(DEVICE_ID);

  connectWiFi();
  sampleTemperature();
  updateOutputs();

  lastReportMs = millis();
  reportToHub();   // primer contacto con el hub
}

void loop() {
  unsigned long now = millis();

  if (now - lastSampleMs >= SAMPLE_INTERVAL_MS) {
    lastSampleMs = now;
    sampleTemperature();
    updateOutputs();
  }

  if (now - lastReportMs >= REPORT_INTERVAL_MS) {
    lastReportMs = now;
    reportToHub();
  }

  delay(2);
}
