# Gatherings · Cotizaciones web

Pedido en gatheringsgt.com → cotización en Odoo con los precios oficiales → PDF de marca por correo al cliente.

```
Formulario (index.html / m/index.html)
   └─ POST /api/cotizar  (gatheringsgt/_worker.js, Cloudflare Pages)
        └─ JSON-RPC a erp.gatheringsgt.com  (Service Token de Cloudflare Access + llave API del usuario «web-cotizaciones»)
             └─ sale.order.gt_web_quote()  (este addon)
                  ├─ crea el cliente, o usa el que ya tiene ese correo sin cambiar su ficha, la cotización (7 días de validez) y una iniciativa en CRM
                  ├─ precios oficiales finales (sin impuesto aparte): los pone Odoo, el sitio solo manda producto + cantidad
                  ├─ envío automático (correo + PDF adjunto, copia a hola@) si todo es de precio fijo y cumple el mínimo
                  └─ si no (The Tailored, The Experience, The Grazing Table, menos del mínimo, mucho tráfico o falla el correo):
                       queda en borrador, el cliente recibe un acuse y Andrea una actividad + correo para revisarla
```

Si Odoo no responde, el sitio guarda el pedido y lo reintenta con la misma referencia (`gt_web_ref`, única): nunca se crean dos cotizaciones del mismo pedido. Un pedido que esperó y se entrega mañana o antes queda en borrador para que alguien contacte al cliente; si su horario de entrega ya empezó, al cliente no se le escribe. Si el correo de Odoo no funciona, la respuesta lleva `sin_aviso` y el sitio avisa por su cuenta. Ver `pedidos-web/README.md`.

## Qué instala
- Campos en producto: `gt_web_id` (id en el sitio), `gt_min_qty`, `gt_unit_label`, `gt_quote_mode` («Precio fijo» o «Requiere revisión»), y en la cotización los datos de entrega.
- Al instalar (`post_init_hook`): productos oficiales por SKU (precios, mínimos y modo; crea los que falten: Little Box, Celebration Box, Mini Dome, Big Dome, Glass Dome, Grazing Table), sin impuesto en las líneas (pequeño contribuyente 5 %), logo/colores/pie de la compañía, `report.url = http://localhost:8069` (ver abajo) y el quetzal con el símbolo adelante. **Los pedidos ya hechos no cambian**: sus líneas guardan su precio.
- Informe «Cotización Gatherings» (PDF, texto fijo en español, Rossten + Barlow Semi Condensed, azul/menta/verde) y tres correos: «Cotización del sitio web», «Pedido recibido, en revisión» y «Pedido cancelado». Los correos no llevan enlaces al portal de Odoo (está detrás de Cloudflare Access) y cargan el logo desde gatheringsgt.com. Lo que el equipo le manda a un cliente desde su pedido sale con ese diseño y no con el de Odoo: el botón «Enviar por correo electrónico» (el mismo correo y PDF del sitio), los mensajes y el aviso de cancelar. La excepción es la invitación a seguir un pedido.
- Catálogo oficial en `catalogo.py`. Un test (`odoo/tests/test_cotizacion_catalogo.py`) falla si difiere de `assets/shared.js` o de `_worker.js`.

`report.url`: wkhtmltopdf baja CSS, fuentes y logo de `web.base.url` (https://erp…), que Cloudflare Access bloquea; con `report.url` los pide al propio Odoo y el PDF sale con marca. También arregla los PDF de Ventas que salgan sin estilos.

## Instalar en la Mac mini
1. Traer el código (`git pull` de `main`) y hacer respaldo: `odoo/scripts/backup.sh`.
2. Desde `odoo/`: `docker compose run --rm odoo odoo -d gatherings -i gatherings_cotizacion --stop-after-init` y `docker compose restart odoo`.
3. `./scripts/setup_cotizaciones.sh` crea el usuario técnico `web-cotizaciones` (Ventas + crear contactos, sin acceso a Ajustes, con la hora de Guatemala: de ahí sale la fecha de la cotización) y muestra su llave API **una vez**. Es el secreto `ODOO_API_KEY` de Cloudflare Pages; no se sube al repo ni se pega en chats.
4. Revisar en Odoo: Ajustes → Compañías (logo y **Correo = hola@gatheringsgt.com**: es el remitente de las cotizaciones y el destino de los avisos de revisión; sin él los correos no salen y las cotizaciones quedan en borrador), un producto (pestaña «Sitio web y cotizaciones»), y que `hola@` siga enviando.

## Cloudflare
- **Access** (Zero Trust → Access → Service credentials): crear un Service Token «sitio-cotizaciones» y agregar a la aplicación de erp.gatheringsgt.com una política **Service Auth** que lo incluya (la política «Solo Allan y Andrea» no cambia).
- **Pages** (proyecto gatheringsgt → Settings → Variables and Secrets, Production): `ODOO_URL=https://erp.gatheringsgt.com`, `ODOO_DB=gatherings`, `ODOO_USER=web-cotizaciones`, y secretos `ODOO_API_KEY`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`. Opcional pero recomendado: Turnstile (`TURNSTILE_SECRET` como secreto y la clave pública en `TURNSTILE_KEY` de `assets/shared.js`).

## Pruebas
- `python3 -m pytest odoo/tests` y `node --test tests/site/*.test.mjs` (no necesitan Odoo).
- Addon, en un Odoo 18 con una base desechable: `odoo -d PRUEBA -i crm,gatherings_whatsapp,gatherings_cotizacion --test-tags /gatherings_cotizacion,/gatherings_whatsapp --stop-after-init`. Sin `crm` se saltan las pruebas de las iniciativas y el resultado igual sale en verde.

## Operación
- **Cliente que pide con otro teléfono:** su ficha no cambia, porque el formulario es público. El número que escribió queda en el pedido («Teléfono del pedido») y es el que usan el PDF y el botón de WhatsApp; la nota del pedido y la iniciativa muestran los dos. Si el nuevo es el bueno, se corrige en el contacto.
- **Correo de hola@:** Odoo abre una iniciativa por cada correo nuevo, menos por las copias de lo que él mismo envía (cotizaciones, avisos de revisión, resúmenes). La respuesta de un cliente a una cotización automática llega como iniciativa («Re: Tu cotización…»); si alguien la envió desde el pedido en Odoo, queda en el pedido.
- «Ventas → Cotizaciones → filtro *Por revisar (sitio web)*»: lo que espera a Andrea; el motivo está en la pestaña de la cotización y en la actividad.
- **Enviar una cotización a mano:** botón «Enviar por correo electrónico» del pedido. El texto se puede cambiar antes de enviar; el logo, el botón de WhatsApp y el pie se agregan solos. En el correo y en el PDF sale lo que dice cada línea (también lo que se escriba debajo de un producto), las secciones y las notas; no salen los productos opcionales, los «Términos y condiciones» ni las notas internas del historial. Si el envío ya va incluido, hay que cambiar o borrar su nota. Lo que no tiene precio sale «Por confirmar». Si el pedido ya está confirmado, el correo lo dice y no pide anticipo.
- **Escribirle al cliente desde su pedido** («Enviar mensaje» en el historial, o el engranaje → «Envíe un correo», donde hay que poner al cliente en «Para»): le llega el texto y la firma de quien escribe, con el diseño de Gatherings y el asunto «Tu pedido (o cotización) de Gatherings S000…». Su respuesta queda en el pedido. Desde el primer correo o mensaje que se le manda desde el pedido, o al confirmarlo, el cliente queda siguiéndolo y recibe todo lo que se escriba con «Enviar mensaje», aunque no se le marque: lo interno va siempre con «Registrar una nota». Un sobre rojo junto al mensaje quiere decir que a alguien no le llegó: con un clic se ve a quién, para revisar el correo en su ficha. Las fotos se adjuntan con el clip y deben pesar menos de 7 MB entre todas: si pesan más, o si se pegan dentro del texto, Odoo manda enlaces que el cliente no puede abrir. Por lo mismo no sirve «Compartir». Desde una iniciativa o un contacto sale solo el texto, sin diseño.
- **Cancelar un pedido o una cotización ya enviada:** «Cancelar» abre una ventana con el aviso al cliente, que se puede cambiar. «Enviar y cancelar» lo manda; el otro «Cancelar» cancela sin avisar. El aviso no habla de reembolsos ni del anticipo: si aplica, hay que escribirlo ahí. Un borrador, o varios pedidos desde la lista, se cancelan sin aviso.
- Anticipo y formas de pago: Ajustes → Compañías → campo «Anticipo y forma de pago (cotizaciones)»; el texto (cada línea tal cual) va al final del PDF y del correo. Se edita sin tocar código.
- Para cambiar un precio o mínimo: editar el producto en Odoo **y** `catalogo.py`, `assets/shared.js` y `_worker.js` (el test avisa si quedan distintos). La hora en que empieza cada horario de entrega también está en esos tres archivos. Que un producto pase por revisión se cambia en el producto («Cotización web»).
- Límites contra abuso: 5 solicitudes por correo al día; más de 30 por hora en total quedan en borrador sin correos al cliente (`catalogo.py`).
- Gotham Narrow original: reemplazar solo `static/fonts/gotham-narrow-*.ttf`.
