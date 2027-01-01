# Pedidos del sitio que no se pierden

Antes, si Odoo no respondía, el pedido del sitio se perdía salvo que el cliente siguiera por WhatsApp. Ahora se guarda primero, se
reintenta solo y el equipo recibe un correo con los datos del cliente.

```
Formulario → /api/cotizar (gatheringsgt/_worker.js)
   1. guarda el pedido en D1 (tabla «pedidos»)
   2. llama a Odoo
        ├─ responde → se borran los datos del cliente; todo sigue igual que siempre
        └─ no responde → el pedido queda «pendiente» y el cliente ve «¡Recibimos tu pedido!»
Este Worker (cron cada 5 minutos)
   3. pide al sitio que reintente (/api/pendientes, con un secreto compartido)
   4. si algo sigue en espera, avisa por correo; mientras siga así, recuerda cada 12 horas
```

- **Sin duplicados:** cada pedido lleva una referencia (`ref`) que Odoo guarda en `sale.order.gt_web_ref`, con restricción única. Si Odoo creó la cotización pero la respuesta se perdió, el reintento devuelve la misma.
- **Pedidos que esperaron mucho:** si la entrega es mañana o antes, Odoo no los cotiza solo: quedan en borrador para que alguien contacte al cliente.
- **Si D1 falla o no está conectada**, el sitio funciona como antes: Odoo directo y, si no responde, WhatsApp.
- **Si Odoo está arriba pero su correo no funciona:** la cotización queda en borrador y el aviso al equipo sale por Cloudflare.
- **Datos personales:** se borran de D1 en cuanto Odoo crea la cotización; los de un pedido por atender a mano, a los 30 días. Cloudflare conserva 7 días el historial de la base.
- **Costo:** Q0. Cabe en el plan gratis de Cloudflare (D1, 1 de los 5 cron de la cuenta y correo a direcciones verificadas).

## Publicar por primera vez
Hecho el 2026-12-31; queda como guía para rehacerlo o mudarlo. El orden importa: hasta el paso 6 nada cambia para los clientes.

1. **Base D1**, desde esta carpeta y con la rama todavía sin fusionar: `wrangler login` (la cuenta donde está gatheringsgt.com), `wrangler d1 create gatherings-pedidos --location enam`, copiar el id a `wrangler.toml`, crear la tabla con `wrangler d1 execute gatherings-pedidos --remote --file schema.sql` y guardar el id en la rama (commit).
2. **Fusionar la rama a `main`.** El sitio se publica solo, pero sin la base conectada se comporta igual que hoy.
3. **Odoo**, desde `odoo/` en la carpeta de producción. El sitio queda sin Odoo menos de un minuto. Se detiene ANTES de traer el código: si se reiniciara a medias, Ventas fallaría.
   ```
   git fetch && ./scripts/backup.sh && docker compose stop odoo && git pull --ff-only --autostash &&
   docker compose run --rm odoo odoo -d gatherings -u gatherings_cotizacion --stop-after-init && docker compose up -d odoo
   docker compose exec -T db psql -U odoo -d gatherings -Atc "SELECT latest_version FROM ir_module_module WHERE name = 'gatherings_cotizacion'"
   ```
   La última línea debe decir la versión que está en `addons/gatherings_cotizacion/__manifest__.py`. Si no, Odoo quedó apagado; para dejarlo como antes, con el commit que estaba publicado (`git reflog -3` lo muestra): `git checkout COMMIT -- addons/gatherings_cotizacion && docker compose up -d odoo` (para reintentar, `git checkout HEAD -- addons/gatherings_cotizacion` y repetir el bloque). No seguir con la versión anterior: un reintento sí podría duplicar una cotización.
4. **Correo** (Cloudflare → Email Service):
   - *Email Sending → Onboard Domain*: el **subdominio** `avisos.gatheringsgt.com`. No el dominio principal: Cloudflare le agregaría una regla DMARC «reject» que afecta al correo de hola@. En sus *Settings*, apagar *Email preview* (guarda copia de los correos).
   - *Destination addresses*: agregar los correos que reciben los avisos y abrir el enlace de verificación que le llega a cada uno (el de la propia cuenta de Cloudflare queda verificado solo). No usar hola@: Odoo lee ese buzón, marca los mensajes como leídos y crea una iniciativa en el CRM por cada uno.
5. **Este Worker**, desde esta carpeta: `wrangler deploy` y `wrangler secret put TAREA_SECRET` (`openssl rand -hex 32`). Los correos que reciben los avisos van en `AVISAR_A`, separados por coma: Cloudflare → Workers → gatherings-pedidos → Settings → Variables and Secrets.
6. **Conectar el sitio:** Cloudflare Pages → gatheringsgt → Settings → Production: enlace D1 `DB` → `gatherings-pedidos` y secreto `TAREA_SECRET` (el mismo). Aplica desde el siguiente despliegue: GitHub → Actions → Desplegar sitio → Run workflow.
7. **Probar:** `docker compose stop odoo`, mandar un pedido desde el sitio con un correo propio, **entrega en 3 días o más** y un enlace de Waze en la dirección. Debe aparecer «¡Recibimos tu pedido!» y llegar el aviso (el primero puede tardar 20 minutos, mientras Cloudflare activa el cron). Después, `docker compose up -d odoo`: debe llegar **una** cotización.

**Volver atrás:** quitar el enlace `DB` en Pages y desplegar de nuevo; el sitio queda como antes y los pedidos en espera ya no se reintentan. Desde esta carpeta:
1. Ver a quién falta atender (muestra datos de clientes): `wrangler d1 execute gatherings-pedidos --remote --command "SELECT estado, datos FROM pedidos WHERE datos IS NOT NULL"`
2. Ya atendidos, vaciar la bandeja, para que no se reenvíen si se vuelve a conectar: `wrangler d1 execute gatherings-pedidos --remote --command "DELETE FROM pedidos"`
3. Apagar este Worker: `wrangler delete`

## Operación
- **Llegó «pedido del sitio en espera»:** Odoo no responde. Casi siempre la Mac se reinició y espera la clave. Al volver, la cotización sale sola en 5 minutos o menos. Si el correo empieza por «El reintento automático falló», el problema es el sitio: 403 = `TAREA_SECRET` distinto en Pages y en el Worker; 503 = falta `DB` o `TAREA_SECRET` en Pages, o falta desplegar.
- **Llegó «pedido por atender a mano»:** el correo dice por qué (Odoo no lo aceptó o no pudo enviar correos). Contactar al cliente y, si no tiene cotización en Odoo, crearla.
- **Cambiar quién recibe los avisos:** verificar la dirección (paso 4) y editar `AVISAR_A` en el panel.
- **Un aviso no llegó:** Cloudflare → Email Service → Activity log («Delivered» o «Spam rejected»).
- **Ver la bandeja** (sin datos de clientes): `wrangler d1 execute gatherings-pedidos --remote --command "SELECT ref, datetime(creado/1000,'unixepoch','-6 hours') AS recibido, estado, intentos, cotizacion, error FROM pedidos ORDER BY creado DESC LIMIT 20"`
- **Registros:** Cloudflare → Workers → gatherings-pedidos → Logs.

## Pruebas
`node --test tests/site/*.test.mjs` (Node 22.13 o más reciente; no necesita Cloudflare ni Odoo).
