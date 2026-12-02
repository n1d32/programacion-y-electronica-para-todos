/*
 * Casa Sustentable — casa conectada al hub (sesión 5)
 * ===================================================
 * El ESP32 ya no es servidor, es cliente:
 *
 *   LM35 ──► ESP32 ──► ventilador + LED RGB
 *               │
 *               └─ cada segundo ──POST──► hub (Node) ──► tablets
 *                          ◄── fan/hum/ver ──┘
 *
 * Solo necesita la URL del hub (una dirección para las 4 casas) y su
 * DEVICE_ID (casa1, casa2, …). Si el hub se cae, sigue regulando solo con
 * la última humedad que recibió.
 *
 * La casa mide temperatura del aire (LM35) y el panel manda la humedad del
 * escenario. Con las dos se calcula el BULBO HÚMEDO (Tw), que es lo que
 * decide el color del LED: el límite del cuerpo humano no es la temperatura
 * del aire sino el bulbo húmedo (ver README, "Bulbo húmedo y compensabilidad").
 *
 * Cableado (el que está funcionando en las placas): LM35 en GPIO32,
 * ventilador en GPIO4, LED RGB en R=26 G=25 B=33 (ánodo común) y LED de
 * estado en GPIO2. GPIO34/35/36/39 son solo entrada: no sirven para el RGB.
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <math.h>

#if __has_include("hub_config.h")
  #include "hub_config.h"
#else
  #error "Falta hub_config.h: copia hub_config.example.h y completa ssid/password/HUB_URL/DEVICE_ID"
#endif

#ifndef DEVICE_ID
  #error "Falta DEVICE_ID en hub_config.h: casa1, casa2, casa3 o casa4 (igual que devices.json)"
#endif

// ── SENSOR (LM35) ─────────────────────────────────────────
const int lm35_pin = 32;          // ADC1_CH4 · nunca en GPIO14 (ADC2 muere con WiFi)

// ── ACTUADORES ────────────────────────────────────────────
const int fan_pin  = 4;
const int led_pin  = 2;
const int ledR_pin = 26;
const int ledG_pin = 25;
const int ledB_pin = 33;

const int RGB_ON  = LOW;    // LED RGB de ánodo común
const int RGB_OFF = HIGH;

// ── PROCESAMIENTO ─────────────────────────────────────────
const float FILTER_ALPHA  = 0.15;
const float HYSTERESIS_C  = 1.0;   // histéresis del ventilador: no se apaga de golpe
const float WARN_BAND_C   = 3.0;   // franja de aviso (amarillo) bajo el límite

// Límite de compensabilidad (Tw crítica) según la humedad del escenario:
// 25 °C con aire seco, 31 °C con aire saturado, lineal entre 20 % y 90 % HR.
// Fuentes y porqué de cada número: README, "Bulbo húmedo y compensabilidad".
const float TW_MIN_C   = 25.0;   // aire caliente y seco (PSU HEAT: 25–28)
const float TW_MAX_C   = 31.0;   // aire cálido y húmedo (PSU HEAT: 30–31)
const float RH_DRY_PCT = 20.0;
const float RH_WET_PCT = 90.0;
const float TW_CEILING_C = 35.0; // Sherwood & Huber (2010): referencia teórica

// La humedad no se mide: el taller no tiene sensor de humedad, la manda el
// panel como escenario ("hoy hay 70 % de humedad").
const float MIN_HUMIDITY     = 30.0;
const float MAX_HUMIDITY     = 100.0;
const float DEFAULT_HUMIDITY = 60.0;

const unsigned long SAMPLE_INTERVAL_MS = 50;
const unsigned long REPORT_INTERVAL_MS = 1000;

// ── ESTADO ────────────────────────────────────────────────
// Orden del panel: 0 = automático por límite · 1 = encendido a mano · 2 = apagado a mano
enum FanMode { FAN_AUTO, FAN_ON, FAN_OFF };

float temperatureC  = NAN;                  // aire, lo que mide el LM35
float twC           = NAN;                  // bulbo húmedo, lo que ve el panel
float humidityPct   = DEFAULT_HUMIDITY;     // escenario que manda el panel
bool  sensorValid   = false;
bool  fanOn         = false;
FanMode fanMode     = FAN_AUTO;
long  appliedVersion = 0;

unsigned long lastSampleMs = 0;
unsigned long lastReportMs = 0;

// ── SENSING ───────────────────────────────────────────────
void sampleTemperature() {
  float mv = analogReadMilliVolts(lm35_pin);   // el core ya calibra el ADC
  sensorValid = (mv > 20.0 && mv < 1500.0);
  if (!sensorValid) return;

  float reading = mv / 10.0;                   // LM35: 10 mV = 1 °C
  if (isnan(temperatureC)) {
    temperatureC = reading;
  } else {
    temperatureC += FILTER_ALPHA * (reading - temperatureC);
  }
}

// ── ESCALA DEL CUERPO HUMANO (bulbo húmedo) ──────────────
// Límite de compensabilidad: el Tw a partir del cual el cuerpo ya no logra
// perder el calor que produce. Es más bajo en aire seco (25 °C) que en aire
// húmedo (31 °C). Entre 20 % y 90 % de humedad se interpola lineal.
float criticalTwC(float rh) {
  float t = TW_MIN_C + (TW_MAX_C - TW_MIN_C) * (rh - RH_DRY_PCT) / (RH_WET_PCT - RH_DRY_PCT);
  return constrain(t, TW_MIN_C, TW_MAX_C);
}

// Bulbo húmedo (Stull 2011, válido de 5 % a 99 % de humedad y −20 a 50 °C).
// Es el mismo cálculo que hacen el panel y el simulador: si cambia acá,
// cambiarlo también en hub/public/app.js y mock_devices.js.
float wetBulbC(float tAir, float rh) {
  if (isnan(tAir) || isnan(rh)) return NAN;

  float R  = constrain(rh, 1.0, 100.0);
  float tw = tAir * atan(0.151977 * sqrt(R + 8.313659))
           + atan(tAir + R)
           - atan(R - 1.676331)
           + 0.00391838 * pow(R, 1.5) * atan(0.023101 * R)
           - 4.686035;

  if (tw > tAir) tw = tAir;     // a 100 % de humedad la fórmula se pasa un pelo
  return tw;
}

// ── ACTUATORS ─────────────────────────────────────────────
void setRGB(bool red, bool green, bool blue) {
  digitalWrite(ledR_pin, red   ? RGB_ON : RGB_OFF);
  digitalWrite(ledG_pin, green ? RGB_ON : RGB_OFF);
  digitalWrite(ledB_pin, blue  ? RGB_ON : RGB_OFF);
}

void updateOutputs() {
  float critical = criticalTwC(humidityPct);
  twC = sensorValid ? wetBulbC(temperatureC, humidityPct) : NAN;

  if (fanMode == FAN_ON) {
    fanOn = true;                                     // lo pidió el panel
  } else if (fanMode == FAN_OFF) {
    fanOn = false;                                    // lo pidió el panel
  } else if (!sensorValid) {
    fanOn = false;                                    // sin sensor no regulamos
  } else if (fanOn) {
    fanOn = twC > critical - HYSTERESIS_C;            // sigue hasta enfriar
  } else {
    fanOn = twC >= critical;                          // automático por límite
  }

  digitalWrite(fan_pin, fanOn ? HIGH : LOW);
  digitalWrite(led_pin, fanOn ? HIGH : LOW);

  // verde = seguro · amarillo = aviso (3 °C antes del límite) · rojo = límite
  if (!sensorValid) {
    setRGB(false, false, false);
  } else if (twC >= critical) {
    setRGB(true, false, false);                       // rojo
  } else if (twC >= critical - WARN_BAND_C) {
    setRGB(true, true, false);                        // amarillo = rojo + verde
  } else {
    setRGB(false, true, false);                       // verde
  }
}

// ── CANAL CON EL HUB ──────────────────────────────────────
const char *fanModeName(int mode) {
  if (mode == FAN_ON)  return "on";
  if (mode == FAN_OFF) return "off";
  return "auto";
}

void applyDesired(int version, int desiredFanMode, float desiredHumidity) {
  if (version <= appliedVersion) return;   // ya aplicamos esa versión

  appliedVersion = version;
  fanMode = (FanMode)desiredFanMode;
  humidityPct = constrain(desiredHumidity, MIN_HUMIDITY, MAX_HUMIDITY);

  updateOutputs();
  Serial.print("Hub -> ver=");
  Serial.print(version);
  Serial.print("  modo=");
  Serial.print(fanModeName(fanMode));
  Serial.print("  fan=");
  Serial.print(fanOn ? "ON" : "off");
  Serial.print("  humedad=");
  Serial.print(humidityPct, 0);
  Serial.print(" %  limite Tw=");
  Serial.print(criticalTwC(humidityPct), 1);
  Serial.println(" C");
}

// Envía el estado y aplica la respuesta del hub: fan / hum / ver.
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
  body += "&tw=";
  body += (sensorValid && !isnan(twC)) ? String(twC, 1) : String("");
  body += "&fan=";
  body += fanOn ? "1" : "0";
  body += "&ver=";
  body += String(appliedVersion);

  int code = http.POST(body);
  if (code == 200) {
    String reply = http.getString();
    int version = -1;
    int fan     = -1;
    float hum   = NAN;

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
        else if (key == "fan") {
          if (value == "on") fan = FAN_ON;
          else if (value == "off") fan = FAN_OFF;
          else if (value == "auto") fan = FAN_AUTO;
        }
        else if (key == "hum") hum = value.toFloat();
      }
      start = end + 1;
    }

    if (version >= 0 && fan >= 0 && !isnan(hum)) {
      applyDesired(version, fan, hum);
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
  Serial.print("Limite Tw: ");
  Serial.print(TW_MIN_C, 0);
  Serial.print(" C (aire seco) a ");
  Serial.print(TW_MAX_C, 0);
  Serial.print(" C (aire humedo) · techo teorico ");
  Serial.print(TW_CEILING_C, 0);
  Serial.println(" C");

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
