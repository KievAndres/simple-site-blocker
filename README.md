# Simple Site Blocker

Extensión de Chrome (Manifest V3) para bloquear los sitios que te distraen sin salir del navegador. Añade dominios a mano, pulsa **Bloquear este sitio** para bloquear la pestaña actual y activa o pausa todo con un interruptor global.

## Características

- **Interruptor global «Bloqueo global»**: al desactivarlo se levantan todos los bloqueos sin borrar la lista; al reactivarlo se aplican de nuevo.
- **Bloquear este sitio**: bloquea el dominio de la pestaña activa y recarga la página. Si el sitio ya está en la lista, el botón cambia a **Quitar bloqueo**.
- **Alta manual**: acepta dominios (`youtube.com`), URLs completas (`https://www.youtube.com/watch?v=...`), `localhost` e IPv4.
- **Lista de sitios bloqueados**: orden alfabético, recuento y botón para quitar cada sitio.
- **Página de bloqueo propia**: «Este sitio está en pausa», con **Volver atrás** y **Nueva pestaña**, en lugar de un error del navegador.
- **Estado visible**: el icono muestra el badge `OFF` cuando el bloqueo está en pausa; la tarjeta de la pestaña actual indica si el sitio se puede bloquear.
- **Accesible y local**: interfaz en español, navegación completa por teclado, regiones `aria-live`, foco visible y todos los recursos incluidos en la extensión (sin peticiones de red ni telemetría).

## Instalación (modo desarrollador)

No requiere compilación ni dependencias en tiempo de ejecución.

1. Abre `chrome://extensions` en Chrome, Chromium o un navegador compatible.
2. Activa **Modo de desarrollador**.
3. Pulsa **Cargar descomprimida** y selecciona esta carpeta (la que contiene `manifest.json`).
4. Fija el icono de Simple Site Blocker en la barra de herramientas.

Para publicar en Chrome Web Store, genera un ZIP limpio con `./scripts/package.sh` (deja fuera tests, documentación y archivos de desarrollo).

## Uso

### Interruptor global

El interruptor **Bloqueo global** de la cabecera controla todo el bloqueo:

- **Activo** (por defecto): se aplican los sitios de la lista; el icono no muestra badge.
- **En pausa**: no se bloquea ningún sitio y el icono muestra `OFF`. La lista se conserva y se puede seguir editando; los cambios se aplicarán al reactivarlo.

### Bloquear la página actual

Con una página web `http://` o `https://` abierta, pulsa el icono de Simple Site Blocker:

- Si el dominio no está en la lista verás **Bloquear este sitio**. Al pulsarlo se añade el dominio, se recarga la pestaña y se muestra la página de bloqueo.
- Si el dominio ya está en la lista verás **Quitar bloqueo**. Al pulsarlo se elimina de la lista y se recarga la pestaña para que puedas entrar.
- Con el bloqueo en pausa, la acción equivalente es **Añadir a la lista** / **Quitar de la lista**; no se recarga la pestaña.
- En páginas internas del navegador (`chrome://`, `edge://`, nueva pestaña, etc.) la tarjeta indica que la página no se puede bloquear.

En la página de bloqueo, **Quitar bloqueo** desde el popup elimina el sitio y navega a la página de inicio del dominio.

### Añadir sitios manualmente

Escribe un dominio o pega una URL en **Añadir un sitio** y pulsa **Añadir** o Intro.

- Se guarda el dominio principal (eTLD+1 según la lista de sufijos públicos): `www.youtube.com` y `m.youtube.com` se guardan como `youtube.com`; `www.bbc.co.uk` se guarda como `bbc.co.uk`; `foo.blogspot.com` se mantiene como `foo.blogspot.com`.
- `localhost` y direcciones IPv4 se guardan tal cual; los puertos no forman parte del dominio bloqueado.
- Se rechazan sufijos públicos sueltos (`co.uk`, `github.io`), etiquetas sueltas (`youtube`), dominios inválidos y esquemas distintos de `http`/`https`. Las direcciones IPv6 no están soportadas.
- Los duplicados se detectan tras normalizar (`https://www.youtube.com/x` equivale a `youtube.com`).
- Límite: 1.000 sitios.

### Qué se bloquea

- Se redirigen las navegaciones principales (`main_frame`) por `http` y `https` al dominio indicado y a todos sus subdominios.
- No se bloquean recursos incrustados ni iframes de terceros: la extensión está pensada para impedir visitar el sitio, no como bloqueador de anuncios.
- El bloqueo se aplica a nivel de red, antes de que la página cargue, y deja de aplicarse inmediatamente al pausar el interruptor o quitar el sitio.
- Las pestañas ya abiertas en un sitio que pasa a estar bloqueado (al añadirlo con el bloqueo activo o al reactivar el interruptor) se recargan automáticamente para aplicar el bloqueo; las pestañas descartadas (suspendidas) se bloquearán en cuanto se activen.
- En sentido contrario, al pausar el bloqueo o quitar un sitio, las pestañas que muestran la página de bloqueo de ese sitio navegan automáticamente al inicio del sitio, sin necesidad de quitarlo de la lista para entrar estando en pausa.
- Los sitios con *service worker* (por ejemplo, X) responden recargas y navegaciones desde su caché sin petición de red: por eso la recarga automática al bloquear es «forzada» (sin caché, como el hard reload del navegador) y la extensión redirige también las pestañas cuya URL confirmada pertenece a un sitio bloqueado.

## Permisos

| Permiso | Para qué se usa |
|---|---|
| `declarativeNetRequest` | Redirigir los dominios bloqueados a la página de bloqueo y retirar las reglas al pausar. |
| `storage` | Guardar en local la lista de sitios y el estado del interruptor. |
| `tabs` | Leer la URL de la pestaña activa para ofrecer «Bloquear este sitio» y recargarla tras bloquear o desbloquear. |
| `host_permissions: <all_urls>` | El usuario puede elegir cualquier web; las reglas de redirección necesitan acceso al sitio que se redirige. La extensión no lee ni modifica el contenido de las páginas. |

`blocked/blocked.html` se declara como recurso accesible desde la web porque las reglas de redirección solo pueden apuntar a recursos accesibles; no contiene datos de usuario y muestra el host como texto escapado.

## Privacidad

Simple Site Blocker no recoge, transmite ni vende datos. La lista de sitios y el estado del interruptor se guardan solo en `chrome.storage.local` de este navegador. No hay analítica, cuentas, cookies ni servicios de terceros. Al desinstalar la extensión se eliminan los datos locales y las reglas. Consulta [`PRIVACY.md`](PRIVACY.md) para la política completa.

## Estructura del proyecto

```
manifest.json              Manifiesto MV3
background.js              Service worker: estado, reglas DNR, badge y mensajes
lib/domains.js             Normalización de dominios y URL (lista de sufijos públicos)
lib/host.js                Validación de hostnames sin dependencias
popup/                     Interfaz del popup (HTML, CSS, JS)
blocked/                   Página que sustituye al sitio bloqueado
icons/                     Iconos SVG y PNG (16, 32, 48, 128)
fonts/                     Fraunces y Manrope (OFL) incluidas en local
vendor/                    tldts (MIT) para la lista de sufijos públicos
scripts/generate-icons.sh  Regenera los PNG desde icons/icon.svg
scripts/package.sh         Crea el ZIP para Chrome Web Store en dist/
tests/                     Pruebas E2E con Playwright (desarrollo)
PRIVACY.md                 Política de privacidad
CHROMEWEBSTORE.md          Ficha, permisos y notas de publicación
```

## Desarrollo

### Iconos

```bash
./scripts/generate-icons.sh   # requiere rsvg-convert o ImageMagick
```

### Empaquetado

```bash
./scripts/package.sh          # genera dist/simple-site-blocker-v1.0.0.zip con solo lo necesario
```

### Pruebas automatizadas (opcional)

Las pruebas cargan la extensión en Chromium mediante Playwright y comprueban los flujos reales: bloqueo de la pestaña actual, subdominios, página de bloqueo, formulario, lista, interruptor global, teclado, diseño a 600 px y persistencia tras reiniciar el navegador.

```bash
npm install
npx playwright-core install chromium
npm test
```

Las capturas de las pruebas se guardan en `tests/artifacts/` (ignorado por git).

## Limitaciones conocidas

- Solo se bloquean navegaciones principales `http`/`https`; no recursos embebidos.
- No se pueden bloquear páginas internas del navegador ni direcciones IPv6.
- El botón **Quitar bloqueo** desde la página de bloqueo navega a la página de inicio del dominio, no a la ruta exacta que se intentaba abrir.
- La lista no se sincroniza entre dispositivos; es local a cada navegador.

## Licencias de terceros

- [`tldts`](https://github.com/remusao/tldts) — MIT (`vendor/tldts.LICENSE`).
- [Fraunces](https://fonts.google.com/specimen/Fraunces) — SIL Open Font License 1.1 (`fonts/OFL-Fraunces.txt`).
- [Manrope](https://fonts.google.com/specimen/Manrope) — SIL Open Font License 1.1 (`fonts/OFL-Manrope.txt`).
