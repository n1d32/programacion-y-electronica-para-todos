# Taller 1 · Ciencia Al Tiro

Panel único para las **4 casas** del taller. El ESP32 deja de ser servidor y pasa
a ser cliente: cada casa reporta su temperatura cada segundo al **hub** (un
proceso Node que corre en el notebook) y el hub sirve el panel a las tablets.

```
  LM35 ──► ESP32 ──► ventilador + LED RGB
              │
              └── POST /api/dev/<id>/telemetry ──►  HUB (Node)  ──►  tablets
                        ◄── fan / thr / ver ──┘
```

Una sola dirección para todo el aula, sin IPs por grupo. Si el hub se cae, cada
casa sigue regulando sola con su último umbral.

## Contenido

```
taller1-ciencia_al_tiro/
├── hub/
│   ├── server.js              el hub (Node, sin dependencias)
│   ├── devices.json           nombres y colores de las casas
│   ├── public/                el panel de las tablets
│   └── data/telemetry.csv     historial (se genera al correr el hub)
├── mock_devices.js            4 ESP32 falsos para probar sin placas
└── esp32/casa_hub/
    ├── casa_hub.ino           firmware: la casa como cliente del hub
    └── hub_config.example.h   plantilla de configuración
```

## Puesta en marcha rápida (sin placas, 2 minutos)

Requiere **Node 18 o más** (`node --version`). No hay `npm install`.

```bash
# terminal 1 — el hub
cd taller1-ciencia_al_tiro/hub
node server.js            # imprime la IP del aula, ej. http://192.168.0.50:8080

# terminal 2 — 4 casas simuladas
cd taller1-ciencia_al_tiro
node mock_devices.js      # postean a http://localhost:8080
```

Abrir `http://localhost:8080` en el notebook y `http://<IP-del-notebook>:8080`
en cada tablet (misma red WiFi).

Opciones del hub:

| Variable | Por defecto | Para qué sirve |
|---|---|---|
| `PORT` | `8080` | puerto del panel y de la API |
| `HOST` | `0.0.0.0` | dejarlo así para que entren las tablets |

Opciones del simulador:

| Variable | Por defecto | Para qué sirve |
|---|---|---|
| `HUB_URL` | `http://localhost:8080` | a qué hub postear |
| `COUNT` | `4` | cuántas casas simular (1–8) |
| `INTERVAL` | `1000` | cada cuántos ms reportan |

## El panel

- Una tarjeta por casa con termómetro, ventilador animado y hace cuánto reportó.
- Color de estado como el LED RGB de la maqueta: verde = fresco, **amarillo** =
  templado (los 3 °C antes del umbral), rojo = sobre el umbral; el marcador de la
  barra indica dónde está el umbral.
- Controles por casa: **Automático / Encender / Apagar** el ventilador y
  **umbral** (10–50 °C).
- Bitácora del taller: quién cambió qué y cuándo una casa se conecta o se cae.
  Botón **Historial CSV** para bajar los datos al final.
- Los cambios aparecen al instante en todas las tablets (SSE).

## Identidad de cada casa

Cada placa se identifica por su `DEVICE_ID` (`casa1`…`casa4`), definido en
`hub_config.h` al flashear y que debe coincidir con un `id` de `hub/devices.json`.
Los nombres y colores visibles se cambian editando `devices.json`.

## Protocolo casa ↔ hub

La casa hace `POST /api/dev/<id>/telemetry` cada segundo con:

| Campo | Ejemplo | Significado |
|---|---|---|
| `t` | `26.4` | temperatura en °C (vacío si el sensor falla) |
| `fan` | `0` | estado **real** del ventilador |
| `ver` | `3` | última versión del estado deseado que aplicó |

El hub responde con el estado deseado (texto plano):

```
fan=auto
thr=24.0
ver=3
```

`fan` es la orden del panel y tiene tres valores: `auto` (se enciende al pasar el
umbral), `on` (encendido a mano) y `off` (apagado a mano). El panel muestra la
orden elegida y, al lado, lo que la casa está haciendo de verdad.

`ver` es la confirmación: cada cambio del panel sube la versión, y el panel
muestra **aplicando…** hasta que la casa reporta el mismo número.

> ⚠️ Si actualizas este proyecto con placas ya flasheadas, **vuelve a subir el
> firmware de las 4 casas**: el protocolo anterior llevaba un campo `mode` que ya
> no existe, y una placa con el firmware viejo no aplica las órdenes nuevas.

## Firmware de la casa

```bash
cd taller1-ciencia_al_tiro/esp32/casa_hub
cp hub_config.example.h hub_config.h   # completar ssid, password, HUB_URL y DEVICE_ID
```

`hub_config.h` está en `.gitignore` (tus datos no se suben al repo). Antes de
compilar, tres datos que cuestan un flash cada uno:

- **`ssid`**: el nombre exacto de la red **2.4 GHz**. Un `-` por un `_` y la placa
  contesta `Sin WiFi: se reintenta en segundo plano`. Verificar con
  `nmcli -f SSID dev wifi list`.
- **`HUB_URL`**: la IP que imprime `node server.js` al arrancar
  (`Panel: http://192.168.x.x:8080`), sin `/` al final. También sirve
  `hostname -I`. Si cambia la IP de la notebook hay que recompilar y volver a subir.
- **`DEVICE_ID`**: `casa1` … `casa4`, distinto en cada placa y con el mismo
  `id` que figura en `hub/devices.json`.

### Con Arduino IDE

1. Archivo → Preferencias → URLs de tarjetas adicionales:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`.
2. Herramientas → Placa → Gestor de placas → buscar **esp32 by Espressif** → instalar.
3. Herramientas → Placa → **ESP32 Dev Module**; elegir el puerto USB.
4. Abrir `casa_hub.ino`, compilar y subir. Monitor serial a **115200**.

### Por consola (arduino-cli)

> **El snap de Ubuntu no sirve para este taller.** Con el `arduino-cli` del snap el
> compilador muere con `libstdc++.so.6: cannot open shared object file` (core
> 2.0.6 + gcc 8.4.0), el monitor con
> `listen tcp 127.0.0.1:0: listen: operation not permitted`, y su índice arrastra
> un `- ' '` que produce `Get "%20": unsupported protocol scheme`. Si lo tienes
> instalado: `sudo snap remove arduino-cli` (o simplemente no lo uses).

Binario oficial **1.6.0** (la versión con la que está probado), una sola vez:

```bash
mkdir -p ~/.local/bin      # el instalador exige que la carpeta ya exista
curl -fsSL https://raw.githubusercontent.com/arduino/arduino-cli/master/install.sh \
  | BINDIR=$HOME/.local/bin sh -s 1.6.0
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
exec bash                  # o abrir una terminal nueva
```

Verificar **antes de seguir**: si `which` muestra `/snap/bin/arduino-cli`, esa
terminal tiene el `PATH` viejo (`exec bash`, o `hash -r` si acaba de editar `.bashrc`).

```bash
which arduino-cli          # /home/<tu_usuario>/.local/bin/arduino-cli
arduino-cli version        # 1.6.0
```

Después la configuración, que queda en `~/.arduino15/arduino-cli.yaml`:

```bash
arduino-cli config init           # si dice "already exists", está bien: sigue
arduino-cli config add board_manager.additional_urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
arduino-cli config dump           # verificar: UNA sola URL, sin "- ' '"
arduino-cli core update-index
arduino-cli core install esp32:esp32@3.2.0      # versión con la que está probado
```

Si `config dump` muestra una entrada `- ' '`, es la que produce
`Get "%20": unsupported protocol scheme`: bórrala del yaml, o
`arduino-cli config remove board_manager.additional_urls ' '`.

Flashear (los comandos exactos con los que se probó la placa):

```bash
cd esp32/casa_hub
arduino-cli board list                     # /dev/ttyUSB0 (ttyUSB1 si ya hay otra placa)
arduino-cli compile --fqbn esp32:esp32:esp32 .
arduino-cli upload  -p /dev/ttyUSB0 --fqbn esp32:esp32:esp32 .
arduino-cli monitor -p /dev/ttyUSB0 -c baudrate=115200     # Ctrl+C para salir
```

El `upload` tiene que terminar con `Hash of data verified.` y
`Hard resetting via RTS pin...`. Atajo equivalente en un solo paso:
`arduino-cli compile -u -p /dev/ttyUSB0 --fqbn esp32:esp32:esp32 .`

Que `board list` muestre `Board Name: Unknown` es normal en el ESP32: lo que
importa es el puerto. En el arranque el firmware imprime este banner:

```
=== Casa Sustentable · casa conectada al hub ===
DEVICE_ID: casa1
Conectando a WiFi: <red>
.....
WiFi OK · IP: 192.168.x.x
Hub: http://192.168.x.x:8080
```

Pero el banner sólo se ve si el monitor ya estaba abierto cuando la placa
arranca, y en varias placas clonadas el UART0 ni siquiera llega al puerto USB
(el monitor queda mudo o tira basura). **Monitor mudo no significa flash
fallido.** La verificación que siempre funciona es el hub:

```bash
curl -s localhost:8080/api/devices | head -c 200
# {"now":...,"online":1,"total":4,"devices":[{"id":"casa1",...,"online":true,
#  "temperature":24.1,"fan":false,"fanMode":"auto",...
```

### Flashear la segunda casa

0. `which arduino-cli` tiene que seguir diciendo `~/.local/bin/arduino-cli`
   y `arduino-cli version` → `1.6.0` (si dice 1.3.0 es el snap: `exec bash`).
1. En `hub_config.h` cambiar **solo** `#define DEVICE_ID "casa2"`.
2. Mirar el puerto: con las dos placas conectadas la nueva aparece como
   `/dev/ttyUSB1`. Los dos puentes CP2102 reportan el mismo serial USB (`0001`),
   así que `board list` es la única forma segura de distinguirlas; si hay dudas,
   deja una sola placa conectada por vez.
3. `arduino-cli compile -u -p /dev/ttyUSB1 --fqbn esp32:esp32:esp32 .`
4. En el panel tiene que aparecer **Casa 2** en línea.

Si dos placas quedan con el mismo `DEVICE_ID`, la tarjeta del panel parpadea
entre *en línea* y *sin conexión*: cada reporte pisa al de la otra.

### Cableado de la casa

Son los pines que están funcionando hoy en las placas:

| Componente | GPIO | Nota |
|---|---|---|
| LM35 (señal) | **32** | ADC1_CH4 · nunca GPIO14, que es ADC2 y muere con WiFi |
| Ventilador | **4** | a través del transistor |
| LED RGB rojo | **26** | ánodo común (`RGB_ON = LOW`) |
| LED RGB verde | **25** | |
| LED RGB azul | **33** | ya no se usa: el estado templado ahora es amarillo |
| LED de estado | **2** | se enciende junto con el ventilador |

El LED RGB cuenta el estado con tres colores: **verde** = fresco,
**amarillo** (rojo + verde) = templado, es decir los 3 °C antes del umbral, y
**rojo** = sobre el umbral. Si el sensor no da lectura, queda apagado.

⚠️ GPIO34, 35, 36 y 39 son **solo entrada**: no sirven para el LED RGB (por eso
una versión anterior dejó el rojo muerto).

## API del hub

| Método | Ruta | Qué hace |
|---|---|---|
| POST | `/api/dev/<id>/telemetry` | la casa reporta y recibe el estado deseado |
| GET | `/api/devices` | estado completo del aula |
| POST | `/api/devices/<id>/state` | cambia `fan` (`auto`/`on`/`off`) y/o `threshold` |
| GET | `/api/events` | stream SSE para las tablets |
| GET | `/api/health` | `{ok, online, total}` |
| GET | `/api/log.csv` | descarga el historial |

```bash
curl -s localhost:8080/api/health
curl -s -X POST localhost:8080/api/devices/casa1/state -d 'threshold=22.5'
curl -s -X POST localhost:8080/api/devices/casa1/state -d 'fan=on'    # encender a mano
curl -s -X POST localhost:8080/api/devices/casa1/state -d 'fan=auto'  # volver al umbral
```

## Historial

`hub/data/telemetry.csv` se escribe a medida que llegan los reportes. Columnas:
`timestamp,device,temperature,fan,threshold`. Sirve para graficar al final y
comparar casas. Para repetir el taller desde cero: borrar `hub/data/telemetry.csv`
y el contenido de `desired` en `hub/devices.json`.

## Problemas frecuentes

| Síntoma | Causa habitual |
|---|---|
| Panel carga pero todo "sin señal" | firewall del notebook bloqueando el puerto 8080 |
| Tablet no abre `http://IP:8080` | están en redes distintas (evitar la red "invitados") |
| Una casa no aparece | su `DEVICE_ID` no coincide con `devices.json`, o `HUB_URL` apunta a otra IP |
| La tarjeta parpadea entre en línea y sin conexión | dos placas flasheadas con el mismo `DEVICE_ID` |
| Monitor: `Sin WiFi: se reintenta en segundo plano` | SSID o clave mal (cuidado con `-` vs `_`); comparar con `nmcli -f SSID dev wifi list` |
| `Permission denied: /dev/ttyUSB0` | falta el grupo `dialout` (`sudo usermod -aG dialout $USER` y volver a entrar) o es el snap sin `serial-port` |
| `could not open port … Device or resource busy` | el Monitor Serie del IDE, u otro `monitor`, tiene el puerto tomado |
| El monitor no imprime nada | cerrar el IDE y apretar **EN** en la placa |
| El monitor queda mudo o tira basura (`00 80 00 00`) y la placa anda | en varias placas el UART0 no llega al USB: verificar con `curl -s localhost:8080/api/devices` |
| `Get "%20": unsupported protocol scheme` | hay una entrada `- ' '` en `additional_urls` (`config dump`): borrarla del yaml |
| `libstdc++.so.6: cannot open shared object file` + `exit status 127` | es el `arduino-cli` del snap: usar el binario de `~/.local/bin` |
| `listen tcp 127.0.0.1:0: listen: operation not permitted` | monitor del snap (confinado): usar el binario de `~/.local/bin` |
| Compila con la versión 2.0.6 y falla | el snap tiene su propio `packages/`: `which arduino-cli` antes de todo |
| Cambio queda en "aplicando…" | la placa está apagada o sin WiFi; se aplica al reconectar |
| Cambio queda en "aplicando…" justo después de actualizar el proyecto | la placa tiene el firmware viejo: reflashear las 4 casas y reiniciar el hub |
| Temperatura en 0 o rara | LM35 en otro pin (va en **GPIO32**) o GND flojo; GPIO14 no sirve con WiFi |
| Puerto ocupado | `PORT=8090 node server.js` |
