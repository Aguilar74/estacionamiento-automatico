# SmartPark Automático IoT — Estacionamiento con Arduino, Supabase y GitHub Pages

Sistema completo de estacionamiento automático para maqueta de **4 cajones** con sensores digitales y LEDs en Arduino, base de datos en tiempo real con **Supabase**, y **2 versiones web públicas en GitHub Pages**:

1. **Versión Pública (Conductores)** — [`index.html`](index.html):
   - Acceso público para cualquier usuario.
   - El conductor ingresa o selecciona su cajón (`1`, `2`, `3` o `4`).
   - Muestra automáticamente **hora de entrada**, **hora de salida**, **tiempo total estacionado en vivo** y **total a pagar** (`$50.00 MXN / hora`, cálculo proporcional por defecto).
   - Permite pagar con un clic (maqueta) y emite un comprobante digital con código QR de folio.

2. **Versión Panel de Control Administrativo** — [`admin.html`](admin.html):
   - Protegida mediante **login de administrador** (`admin` / `admin123` por defecto, editable desde Configuración).
   - Monitoreo en vivo de los 4 cajones, LEDs virtuales sincronizados con Arduino, ingresos, historial exportable en CSV y configuración de tarifa/modalidad de cobro.
   - **Detección automática de evasión**: si un sensor vuelve a `0` (`LIBRE`) antes de que el usuario pague, lanza una **alerta crítica visual y sonora ("¡Se fue sin pagar!")** en el panel administrativo.
   - **Conexión directa Arduino USB (Web Serial API)** sin modificar ni una línea de tu código Arduino original.

---

## Hardware y Código Arduino (Intacto)

El archivo [`arduino/estacionamiento_sensores/estacionamiento_sensores.ino`](arduino/estacionamiento_sensores/estacionamiento_sensores.ino) conserva exactamente tu lógica funcional sin alteraciones:

| Cajón | Sensor | LED Verde | LED Rojo |
| :--- | :---: | :---: | :---: |
| **Cajón 1 (`C1`)** | Pin 2 | Pin 3 | Pin 4 |
| **Cajón 2 (`C2`)** | Pin 5 | Pin 6 | Pin 7 |
| **Cajón 3 (`C3`)** | Pin 8 | Pin 9 | Pin 10 |
| **Cajón 4 (`C4`)** | Pin 11 | Pin 12 | Pin 13 |

### Conectar el Arduino en casi cualquier computadora (2 opciones Plug & Play)

1. **Directo desde Chrome / Edge (Windows, Mac, Linux o Chromebook — sin instalar nada)**:
   - Entra a `admin.html`, inicia sesión y haz clic en **"Conectar Arduino USB"** (`9600` baudios).
   - Incluye reconexión automática USB, filtro anti-ruido de arranque DTR y prevención de suspensión de pantalla.
2. **Doble clic en Windows (sin navegador abierto, con autodetección de puerto COM)**:
   - Haz doble clic en [`bridge/INICIAR_PUENTE_ARDUINO.bat`](bridge/INICIAR_PUENTE_ARDUINO.bat) (o corre `powershell -ExecutionPolicy Bypass -File .\bridge\arduino-bridge.ps1`).
   - *(Alternativa multiplataforma en Node.js: `node .\bridge\arduino-bridge.mjs COM3`)*

---

## Configuración Inicial de Base de Datos (Supabase)

El sistema ya viene preconfigurado con el proyecto `https://qidwrxlfovuchxgzcdln.supabase.co` usando tablas dedicadas con prefijo `parking_*`:
- `parking_config`
- `parking_admins`
- `parking_spots`
- `parking_sessions`
- `parking_alerts`

Para crear las tablas iniciales en Supabase:
1. Abre [SQL Editor en Supabase](https://supabase.com/dashboard/project/qidwrxlfovuchxgzcdln/sql/new).
2. Pega el contenido completo de [`supabase-schema.sql`](supabase-schema.sql) y presiona **Run**.

---

## Despliegue en GitHub Pages

Incluye el workflow automático `.github/workflows/pages.yml`.
- **Versión Pública**: `https://Aguilar74.github.io/estacionamiento-automatico/`
- **Versión Admin**: `https://Aguilar74.github.io/estacionamiento-automatico/admin.html`
