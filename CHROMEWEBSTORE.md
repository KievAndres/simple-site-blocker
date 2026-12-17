# Chrome Web Store Listing — Simple Site Blocker

> Last Updated: 2026-12-17

## Store Listing

**Extension Name** [REQUIRED]

Simple Site Blocker

**Short Description** [REQUIRED]

Bloquea los sitios que te distraen con un interruptor global. Añade dominios o bloquea la página actual en un clic.

**Detailed Description** [REQUIRED]

Simple Site Blocker te ayuda a mantener la concentración bloqueando los sitios web que tú elijas, sin cuentas, sin anuncios y sin enviar tus datos a ningún servidor.

Con Simple Site Blocker puedes añadir dominios o pegar direcciones completas, bloquear la página que tienes abierta en un solo clic y pausar todo el bloqueo cuando lo necesites sin perder tu lista.

Qué puedes hacer con Simple Site Blocker:

• Añade sitios a mano: escribe un dominio como youtube.com o pega una URL completa. Simple Site Blocker guarda el dominio principal para bloquear también sus subdominios.
• Bloquea la página actual: pulsa «Bloquear este sitio» en el panel de Simple Site Blocker y la pestaña se recargará mostrando una página de pausa en lugar del sitio.
• Pausa y reanuda todo con un interruptor global: cuando el bloqueo está en pausa, puedes entrar a cualquier sitio y tu lista se conserva para cuando vuelvas a activarlo.
• Gestiona tu lista: consulta los sitios bloqueados, elimina cualquiera con un clic y comprueba de un vistazo si el sitio que estás visitando ya está bloqueado.
• Vuelve atrás fácilmente: la página de bloqueo incluye «Volver atrás» y «Nueva pestaña».

Cómo se usa:

1. Instala Simple Site Blocker y fija su icono en la barra de herramientas.
2. Haz clic en el icono para abrir el panel.
3. Añade un sitio escribiendo su dominio o pega una URL y pulsa «Añadir».
4. O pulsa «Bloquear este sitio» para bloquear la página que tienes abierta.
5. Usa el interruptor «Bloqueo global» para activar o pausar todo el bloqueo.

Privacidad:

Simple Site Blocker no recoge ni transmite datos. Tu lista de sitios y el estado del interruptor se guardan solo en tu navegador. No hay analítica, cookies, cuentas ni servicios de terceros.

Idioma: español.

**Category** [REQUIRED]

Productivity

**Single Purpose** [REQUIRED]

Bloquea los sitios web que el usuario elige y permite activar o pausar todo el bloqueo con un interruptor global.

**Primary Language** [REQUIRED]

Spanish

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 or 640×400 | ⬜ Not created | |
| Screenshot 2 [RECOMMENDED] | 1280×800 or 640×400 | ⬜ Not created | |
| Screenshot 3 [RECOMMENDED] | 1280×800 or 640×400 | ⬜ Not created | |
| Screenshot 4 | 1280×800 or 640×400 | ⬜ Not created | |
| Screenshot 5 | 1280×800 or 640×400 | ⬜ Not created | |
| Small Promo Tile [RECOMMENDED] | 440×280 | ⬜ Not created | |
| Marquee Promo Tile | 1400×560 | ⬜ Not created | |

### Screenshot Notes

- **Screenshot 1 (obligatoria, 1280×800):** página de bloqueo de Simple Site Blocker («Este sitio está en pausa») en el navegador, con un dominio realista bloqueado.
- **Screenshot 2:** panel de Simple Site Blocker con el interruptor activo, la tarjeta «Sitio actual» con «Bloquear este sitio» y una lista con varios sitios.
- **Screenshot 3:** panel con el bloqueo en pausa (interruptor apagado y aviso «En pausa · se aplicarán al activar el bloqueo»).
- **Screenshot 4:** panel mostrando un error de validación junto al campo «Añadir un sitio».
- Las capturas deben ser de la versión publicada, en español y sin dominios de prueba.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `declarativeNetRequest` | permissions | Applies the redirect that sends a blocked site to Simple Site Blocker's "site paused" page, and removes those redirects when the user pauses blocking or removes a site. Rules are created only for the domains the user adds. |
| `storage` | permissions | Saves the user's blocked-site list and the global on/off state locally so they persist between browser sessions. Data never leaves the device. |
| `tabs` | permissions | Reads the address of the active tab to show which site is open and offer "Block this site", and reloads that tab after blocking or unblocking so the change takes effect immediately. |
| `<all_urls>` | host_permissions | The user can choose any website to block. Chrome only allows the redirect to the extension's pause page on sites the extension has host access to, and the extension must be able to detect the current site on any http/https page. Simple Site Blocker does not read or change page content. |

Note: `blocked/blocked.html` is listed under `web_accessible_resources` because network redirect rules can only point to web-accessible resources. The page contains no user data and only displays the hostname from its own URL as escaped text.

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | — | No |
| Health info | No | No | — | No |
| Financial info | No | No | — | No |
| Authentication info | No | No | — | No |
| Personal communications | No | No | — | No |
| Location | No | No | — | No |
| Web history | No | No | — | No |
| User activity | No | No | — | No |
| Website content | No | No | — | No |

### Data Use Certification

- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL** [REQUIRED]

[PENDIENTE: publicar `PRIVACY.md` en una URL pública (por ejemplo, GitHub Pages) y pegar aquí la URL]

## Distribution

**Visibility**: Public
**Regions**: All regions

## Developer Info

**Publisher Name** [REQUIRED]

[PENDIENTE]

**Contact Email** [REQUIRED]

[PENDIENTE]

**Support URL / Email** [RECOMMENDED]

[PENDIENTE]

**Homepage URL** [RECOMMENDED]

[PENDIENTE]

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.0.0 | 2026-12-17 | Versión inicial: bloqueo por dominio y subdominios, «Bloquear este sitio», lista editable, interruptor global con pausa, página de bloqueo propia y badge OFF. | Draft |

## Review Notes

### Known Issues / Limitations

- Solo se bloquean navegaciones principales `http`/`https`; no se bloquean recursos embebidos ni iframes de terceros (no es un bloqueador de anuncios).
- No se pueden bloquear páginas internas del navegador (`chrome://`, `edge://`, tienda de extensiones) ni direcciones IPv6.
- El bloqueo de la página actual requiere una página `http` o `https`; en páginas internas el botón no aparece.
- La lista se guarda en local y no se sincroniza entre dispositivos.
- Antes de enviar: sustituir los campos `[PENDIENTE]`, publicar `PRIVACY.md`, crear al menos una captura de 1280×800 y empaquetar con `./scripts/package.sh`.

### Rejection History

| Date | Reason | Fix Applied | Resubmitted |
|------|--------|-------------|-------------|
| — | — | — | — |
