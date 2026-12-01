/*
 * hub_config.example.h
 * --------------------
 * 1. Copia este archivo como "hub_config.h" (en esta misma carpeta).
 * 2. Completa ssid/password, la URL del hub y el DEVICE_ID.
 * 3. "hub_config.h" está en .gitignore: tus datos no se suben al repo.
 */
#pragma once

// ⚠ Nombre EXACTO de la red 2.4 GHz: un "-" por un "_" y la placa no conecta.
//   Verificar con:  nmcli -f SSID dev wifi list
const char* ssid     = "NOMBRE_DE_LA_RED";
const char* password = "CLAVE_DE_LA_RED";

// ⚠ Reemplazar por la IP de la notebook: la imprime "node server.js" al
//   arrancar, en la línea "Panel: http://192.168.x.x:8080". Sin "/" al final.
//   Si cambia la IP del notebook, recompilar y volver a subir.
#define HUB_URL "http://192.168.0.50:8080"

// Identidad de esta casa: casa1, casa2, casa3 o casa4.
// Debe coincidir con un "id" de hub/devices.json y ser distinta en cada placa.
#define DEVICE_ID "casa1"
