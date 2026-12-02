# Taller 1 · Ciencia Al Tiro

Panel único para las **4 casas** del taller. El ESP32 deja de ser servidor y pasa
a ser cliente: cada casa reporta su temperatura (y el bulbo húmedo que calcula)
cada segundo al **hub** (un proceso Node que corre en el notebook) y el hub sirve
el panel a las tablets.

```
  LM35 ──► ESP32 ──► ventilador + LED RGB
              │
              └── POST /api/dev/<id>/telemetry ──►  HUB (Node)  ──►  tablets
                        ◄── fan / hum / ver ──┘
```

La pregunta del taller no es "¿hace calor?", sino **"¿el cuerpo todavía puede
enfriarse?"**. Eso no lo dice la temperatura del aire: lo dice el **bulbo
húmedo** (Tw). Por eso el panel muestra Tw y no la temperatura del aire, y por eso
el límite verde/amarillo/rojo **se mueve con la humedad**. Como las maquetas no
tienen sensor de humedad, la humedad la elige el panel: es un escenario
("hoy hay 70 % de humedad"). Ver [Bulbo húmedo y
compensabilidad](#bulbo-húmedo-tw-y-el-límite-de-compensabilidad).

Una sola dirección para todo el aula, sin IPs por grupo. Si el hub se cae, cada
casa sigue regulando sola con la última humedad que recibió.

## Contenido

```
taller1-ciencia_al_tiro/
├── hub/
│   ├── server.js              el hub (Node, sin dependencias)
│   ├── devices.json           nombres, colores y humedad por defecto de las casas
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
en cada tablet (misma red WiFi). Con el simulador andando se puede jugar con el
deslizador **Humedad (simulada)** de cada tarjeta: el límite verde/amarillo/rojo
se mueve solo y el ventilador arranca cuando el bulbo húmedo lo alcanza, sin
tener ninguna placa conectada.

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

- Una tarjeta por casa con el **bulbo húmedo** en grande, la temperatura del aire
  y la humedad en chico, ventilador animado y hace cuánto reportó.
- Barra con tres franjas que **se mueven con la humedad**: verde = seguro,
  **amarillo** = los 3 °C antes del límite, rojo = límite alcanzado. La aguja
  blanca es Tw; la línea oscura es el límite; la punteada, el techo teórico de
  35 °C (sólo referencia, nunca dispara nada).
- Color de estado igual que el LED RGB de la maqueta: verde = seguro,
  **amarillo** = estrés térmico inminente, rojo = el cuerpo ya no alcanza a
  perder calor ("sin compensación").
- Controles por casa: **Automático / Encender / Apagar** el ventilador y
  **Humedad (simulada)** de 30 a 100 % en pasos de 5.
- Bitácora del taller: quién cambió qué y cuándo una casa se conecta o se cae.
  Botón **Historial CSV** para bajar los datos al final.
- Los cambios aparecen al instante en todas las tablets (SSE).

## Bulbo húmedo (Tw) y el límite de compensabilidad

El cuerpo humano se enfría sudando: el sudor se evapora y se lleva calor. Cuanto
más húmedo está el aire, menos se evapora, y hay un punto en que **sudar ya no
alcanza**. Ese punto se mide con el **bulbo húmedo** (Tw): la temperatura más baja
a la que el aire puede enfriarse evaporando agua. Tw ≤ T siempre, y en aire seco
está muy por debajo de la temperatura del aire.

Las referencias del taller:

| Fuente | Qué aporta |
|---|---|
| Sherwood & Huber (2010) | **35 °C de Tw** es el techo teórico de un humano en reposo: a esa Tw ni el sudor máximo alcanza. |
| PSU HEAT (Penn State) | Con aire seco el límite de compensabilidad es **25–28 °C** de Tw; en aire cálido y húmedo sube a **30–31 °C**. El límite depende de la humedad. |
| Lu & Romps (2023) | Con personas mayores o en movimiento el límite es más bajo todavía; 35 °C es un techo, no una meta. |

De ahí sale la escala que usan el firmware y el panel, **lineal entre 20 % y 90 %
de humedad** (fuera de ese rango queda clavada en 25 o en 31):

| Humedad | Límite Tw | Franja amarilla desde |
|---|---|---|
| 30 % | 25,9 °C | 22,9 °C |
| 50 % | 27,6 °C | 24,6 °C |
| 60 % | 28,4 °C | 25,4 °C |
| 70 % | 29,3 °C | 26,3 °C |
| 80 % | 30,1 °C | 27,1 °C |
| 90–100 % | 31,0 °C | 28,0 °C |

```
criticalTw(RH) = clamp(25 + 6 · (RH − 20) / (90 − 20), 25, 31)
```

**Por qué la humedad es simulada.** La maqueta sólo tiene el LM35, que mide
temperatura del aire. No hay sensor de humedad, así que la humedad es una
**variable de escenario** que se elige en el panel: la misma casa se puede probar
"en el desierto" (30 %) o "en la costa" (90 %) sin tocar el hardware, y toda la
clase discute por qué el mismo ventilador deja de alcanzar. El día que se quiera
medir de verdad, el upgrade es un **DHT11/22** en un GPIO libre — ya hay un
ejemplo de lectura en `sesion4_procesando-informacion/src/ejemplo_basico.ino`, y
bastaría reemplazar la humedad que llega del panel por la del sensor.

El Tw se calcula con la fórmula de **Stull (2011)** (válida de 5 % a 99 % de
humedad y de −20 a 50 °C, error típico ±0,3 °C):

```
Tw = T·atan(0.151977·√(RH+8.313659)) + atan(T+RH) − atan(RH−1.676331)
   + 0.00391838·RH^1.5·atan(0.023101·RH) − 4.686035
```

A 100 % de humedad la fórmula se pasa unas centésimas por arriba de T, así que
siempre se recorta a `Tw ≤ T`. Está implementada **igual en tres lugares** y no
en más: `criticalTwC()` + `wetBulbC()` en `casa_hub.ino` (que es quien decide el
color del LED de la maqueta), `criticalTw()` en `hub/public/app.js` y
`wetBulb()` en `mock_devices.js`. El hub no calcula nada: sólo retransmite.

**Hasta dónde llega el hardware del taller.** En las maquetas el calentador lleva
el aire a ~34–36 °C. Traducido a "cuándo se pone rojo", con la escala de arriba:

| Humedad del escenario | Aire necesario para entrar en rojo |
|---|---|
| 30 % | 39,9 °C |
| 40 % | 37,7 °C |
| 50 % | 36,1 °C |
| 60 % | 34,9 °C |
| 70 % | 34,0 °C |
| 80 % | 33,1 °C |
| 90–100 % | 32,4 °C |

O sea: **en seco la maqueta no alcanza el rojo** (por eso el ámbar es el estado
normal de "casi"), y **subiendo la humedad el mismo calor se vuelve peligroso**.
Ese es exactamente el aprendizaje del taller, y es físico, no un truco de
programación. Si se quiere ver el rojo sí o sí en un aula de 20 °C, la palanca es
la humedad, no el ventilador.

## Identidad de cada casa

Cada placa se identifica por su `DEVICE_ID` (`casa1`…`casa4`), definido en
`hub_config.h` al flashear y que debe coincidir con un `id` de `hub/devices.json`.
Los nombres, los colores y la humedad por defecto (`humidityDefault`, 60 %) se
cambian editando `devices.json`. El hub guarda en ese mismo archivo la última
orden de cada casa (`desired`): al reiniciarlo, cada tarjeta vuelve a su
ventilador y su humedad anteriores en vez de arrancar de cero.

## Protocolo casa ↔ hub

La casa hace `POST /api/dev/<id>/telemetry` cada segundo con:

| Campo | Ejemplo | Significado |
|---|---|---|
| `t` | `26.4` | temperatura del aire en °C (vacío si el sensor falla) |
| `tw` | `20.1` | bulbo húmedo en °C, ya calculado en la placa (vacío si el sensor falla) |
| `fan` | `0` | estado **real** del ventilador |
| `ver` | `3` | última versión del estado deseado que aplicó |

El hub responde con el estado deseado (texto plano):

```
fan=auto
hum=60
ver=3
```

`fan` es la orden del panel y tiene tres valores: `auto` (se enciende cuando Tw
llega al límite), `on` (encendido a mano) y `off` (apagado a mano). El panel
muestra la orden elegida y, al lado, lo que la casa está haciendo de verdad.

`hum` es la humedad del escenario en % (30 a 100, entero). La casa la guarda en
RAM: si el hub se cae, sigue calculando Tw y regulando con la última que recibió.

`ver` es la confirmación: cada cambio del panel sube la versión, y el panel
muestra **aplicando…** hasta que la casa reporta el mismo número.

> ⚠️ Si actualizas este proyecto con placas ya flasheadas, **vuelve a subir el
> firmware de las 4 casas**: esta versión cambió el campo `thr` del protocolo por
> `hum`, y una placa con el firmware viejo no aplica las órdenes nuevas (se queda
> en *aplicando…* y no manda `tw`, así que en el panel aparece `—`).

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
Limite Tw: 25 C (aire seco) a 31 C (aire humedo) · techo teorico 35 C
Conectando a WiFi: <red>
.....
WiFi OK · IP: 192.168.x.x
Hub: http://192.168.x.x:8080
```

Y cada cambio que llega del panel se ve así (con la humedad y el límite que
implica, para poder auditar en el aula):

```
Hub -> ver=154  modo=auto  fan=ON  humedad=70 %  limite Tw=29.3 C
```

Pero el banner sólo se ve si el monitor ya estaba abierto cuando la placa
arranca, y en varias placas clonadas el UART0 ni siquiera llega al puerto USB
(el monitor queda mudo o tira basura). **Monitor mudo no significa flash
fallido.** La verificación que siempre funciona es el hub:

```bash
curl -s localhost:8080/api/devices | head -c 240
# {"now":...,"online":1,"total":4,"devices":[{"id":"casa1",...,"online":true,
#  "temperature":32.4,"tw":26.5,"fan":false,"fanMode":"auto","humidity":60,...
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
| LED RGB azul | **33** | ya no se usa: el estado de aviso ahora es amarillo |
| LED de estado | **2** | se enciende junto con el ventilador |

El LED RGB cuenta el estado con tres colores: **verde** = Tw en zona segura,
**amarillo** (rojo + verde) = estrés térmico inminente, es decir los 3 °C antes
del límite, y **rojo** = Tw llegó al límite de compensabilidad (el cuerpo ya no
puede enfriarse). Ese límite depende de la humedad (25 a 31 °C de Tw): el LED
decide con Tw, nunca con la temperatura del aire. Si el sensor no da lectura,
queda apagado.

⚠️ GPIO34, 35, 36 y 39 son **solo entrada**: no sirven para el LED RGB (por eso
una versión anterior dejó el rojo muerto).

## API del hub

| Método | Ruta | Qué hace |
|---|---|---|
| POST | `/api/dev/<id>/telemetry` | la casa reporta y recibe el estado deseado |
| GET | `/api/devices` | estado completo del aula |
| POST | `/api/devices/<id>/state` | cambia `fan` (`auto`/`on`/`off`) y/o `humidity` (30–100 %) |
| GET | `/api/events` | stream SSE para las tablets |
| GET | `/api/health` | `{ok, online, total}` |
| GET | `/api/log.csv` | descarga el historial |

```bash
curl -s localhost:8080/api/health
curl -s -X POST localhost:8080/api/devices/casa1/state -d 'humidity=70'   # escenario húmedo
curl -s -X POST localhost:8080/api/devices/casa1/state -d 'humidity=30'   # escenario seco
curl -s -X POST localhost:8080/api/devices/casa1/state -d 'fan=on'        # encender a mano
curl -s -X POST localhost:8080/api/devices/casa1/state -d 'fan=auto'      # volver al límite Tw
```

## Historial

`hub/data/telemetry.csv` se escribe a medida que llegan los reportes. Columnas:
`timestamp,device,temperature,tw,humidity,fan`. Sirve para graficar al final y
comparar casas (por ejemplo, Tw contra la humedad elegida en cada momento). Para
repetir el taller desde cero: borrar `hub/data/telemetry.csv` y el contenido de
`desired` en `hub/devices.json`.

El formato cambió con el bulbo húmedo: si al arrancar el hub encuentra un
`telemetry.csv` con las columnas viejas, lo renombra a
`hub/data/telemetry-legacy.csv` (una sola vez) en vez de mezclar dos formatos en
el mismo archivo. Ese archivo viejo se puede graficar igual, sólo tiene otras
columnas.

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
| Cambio queda en "aplicando…" justo después de actualizar el proyecto | la placa tiene el firmware viejo (el que esperaba `thr`): reflashear las 4 casas y reiniciar el hub |
| La tarjeta muestra `—` en grande y sí la temperatura del aire | firmware viejo: no manda `tw`. Es la misma causa que la fila anterior |
| Todo en verde aunque la casa esté caliente | la humedad del escenario es baja: subir el deslizador a 80–90 % y el mismo aire entra en rojo |
| El LED de la maqueta no coincide con el panel | el hub manda `hum` y el panel lo aplica al instante; el LED cambia cuando la placa reporta `ver` (≈1 s). Si nunca coincide, revisar que la humedad guardada sea la misma (la casa regula con la última que recibió) |
| Temperatura en 0 o rara | LM35 en otro pin (va en **GPIO32**) o GND flojo; GPIO14 no sirve con WiFi |
| Puerto ocupado | `PORT=8090 node server.js` |
