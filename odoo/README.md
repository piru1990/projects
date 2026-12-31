# Odoo Community para Gatherings GT (JOBS-76, parte B)

Odoo 18 Community + PostgreSQL en la Mac mini (Docker), expuesto por Cloudflare Tunnel, e importador del Excel de ventas.

## Módulos (de la tabla del ticket)
| Necesidad | Módulo Odoo Community |
|---|---|
| Productos (SKU), producto final | `product` (viene con Ventas/Inventario) |
| Clientes | `contacts` + `crm` |
| Inventario de materiales, materias primas | `stock` |
| Compras, proveedores | `purchase` |
| Pedidos | `sale_management` |
| Materias primas -> producto terminado (para los costos de Andrea) | `mrp` (lista de materiales). Es adición mía: no estaba en la tabla, se puede quitar de `scripts/init-db.sh`. |

«Temporalidad por eventos» se resuelve con las fechas de cada pedido (`date_order`, `commitment_date`) y los movimientos de inventario/compras: todo es transaccional con fecha.

## Instalar (en la Mac mini)
1. Docker instalado (Docker Desktop, o Colima: `brew install colima docker docker-compose` + `colima start --cpu 2 --memory 3`; con Homebrew hay que añadir `"cliPluginsExtraDirs": ["/opt/homebrew/lib/docker/cli-plugins"]` a `~/.docker/config.json` para que exista `docker compose`). `cp .env.example .env` y completar contraseñas (el `.env` no se sube al repo; `chmod 600`).
2. `./scripts/init-db.sh` genera `odoo.conf` (contraseña maestra; ignorado por git), crea la base `gatherings` e instala los módulos.
3. `docker compose up -d` y abrir http://localhost:8069. El usuario `admin` nace con contraseña `admin`: cambiarla de inmediato (guardada en `.env` como `ODOO_ADMIN_USER_PASSWORD`; el importador la usa como `ODOO_PASSWORD`).
4. Respaldo diario: `./scripts/install-backup-launchd.sh` instala un LaunchAgent (todos los días 03:15) que corre `scripts/backup.sh`: base (`gatherings-AAAA-MM-DD.sql.gz`) y adjuntos (`gatherings-filestore-AAAA-MM-DD.tar.gz`) en `odoo/backups/` (permisos 600, ignorado por git, últimos 14 de cada tipo). Log: `~/.local/var/log/gatherings-backup.log`. Restaurar: `gzip -dc backups/ARCHIVO.sql.gz | docker compose exec -T db psql -U odoo -d BASE_NUEVA` (probado: restaura los 111 pedidos y los usuarios). Está en el mismo disco: conviene copiar `odoo/backups/` a otro lugar.
5. Arranque automático (Colima): `brew services start colima` lo arranca al iniciar sesión, y los contenedores (`restart: unless-stopped`) vuelven solos. Tras un reinicio de la Mac, Odoo vuelve cuando se inicia sesión: sin inicio de sesión automático no arranca solo. Mientras tanto, Cloudflare avisa por correo que se cayó la conexión (Notifications → «Odoo de Gatherings: conexión con la Mac caída o recuperada», creada el 2026-12-31).
6. Tareas programadas (correo entrante incluido): el servicio arranca con `-d gatherings` para que corran desde el inicio. Sin eso, Odoo no carga la base hasta la primera visita web. Con `-d`, si la base no existe Odoo la crea vacía: al restaurar un respaldo, levantar solo `db`, restaurar y después `docker compose up -d`.

## Cloudflare Tunnel
Con `CLOUDFLARE_TUNNEL_TOKEN` en `.env`: `docker compose --profile tunnel up -d`. En Cloudflare Zero Trust, el túnel debe tener un hostname público que apunte al servicio `http://odoo:8069`.
**Estado (2026-10-15):** la zona `gatheringsgt.com` ya está en Cloudflare (se copiaron MX/SPF/DKIM). Túnel `gatheringsgt-erp` (remote-managed, en Zero Trust Free, equipo `late-dew-298a`) con hostname público `erp.gatheringsgt.com` -> `http://odoo:8069`. El hostname está protegido por una aplicación self-hosted de Cloudflare Access con la política «Solo Allan y Andrea» (Allow, solo `hola@gatheringsgt.com` y `rosales.allan@gmail.com`; login por código de un solo uso o cuenta de Cloudflare). El token del túnel vive solo en `.env`; para rotarlo: Tunnels > gatheringsgt-erp > Rotate token y actualizar `.env`.

## Importar el Excel de ventas
El Excel tiene datos de clientes: va en `odoo/data/` (ignorado por git), nunca al repo.
```
cd importer
python3 import_sales.py check ../data/Reporte_de_Ventas.xlsx           # lee y reporta, no toca Odoo
export ODOO_URL=http://localhost:8069 ODOO_DB=gatherings ODOO_USER=admin ODOO_PASSWORD=...
python3 import_sales.py load  ../data/Reporte_de_Ventas.xlsx           # simula
python3 import_sales.py load  ../data/Reporte_de_Ventas.xlsx --apply   # crea
```
Sin dependencias para cargar (XML-RPC estándar); `openpyxl` para leer el Excel. Es idempotente: se puede repetir.

Qué hace con el Excel real (111 pedidos, 27 nov 2025 a 14 oct 2026, Q73,930, igual al total de la hoja):
- Corrige las fechas que Excel leyó con día y mes invertidos (las 46 fechas reales) y valida contra la columna MES. Corrige años mal tecleados (pedido 46, entregas de 7 pedidos de mayo con 2025) y avisa de la entrega anterior al pedido (pedido 106).
- `SUBTOTAL` es el precio unitario; si el TOTAL de la hoja no cuadra (pedido 41), manda el TOTAL de la hoja.
- Crea el catálogo (`catalog.json`: SKU `GT-SINGLE`, `GT-COZY`, ...), clientes (79, unidos por nombre sin acentos ni mayúsculas) y pedidos `GT-0001`...
- 16 pedidos tenían producto en texto libre. Con los datos disponibles se resolvieron 7: «Cozy Box», «Little Dome» y «Experience» son productos de catálogo (alias en `catalog.json`) y un combo cobrado por debajo de la lista se parte en sus productos más una línea `GT-DESCUENTO` negativa. Quedan 9 en texto libre (línea «Otros productos (histórico)» con el texto original y la nota «Revisar:») a la espera del Excel de costos de Andrea: #8, 11, 43, 70, 71, 90, 100, 106, 109.
- **Impuestos (desde 2026-10-29):** Gatherings es pequeño contribuyente (5 % sobre ventas): los precios son finales y las líneas de pedidos y cotizaciones **no llevan impuesto**; el 5 % es un costo del negocio, no una línea para el cliente. Antes se usó «IVA 12% (incluido)»; `scripts/regimen_5.py` lo quitó de pedidos, productos y compañía y lo archivó, sin cambiar ningún total.
- `load --apply --refresh` reescribe las líneas de pedidos ya cargados (pasa el pedido a borrador, cambia líneas, lo confirma de nuevo) sin duplicar ni mover inventario. Haga un respaldo antes.
- Pedidos históricos entran confirmados sin generar entregas, para no mover el inventario. Pago, entrega, dirección y facturación quedan en la nota del pedido.

## Estado de la verificación
Corrido contra un Odoo 18 real en la Mac mini (Colima) el 2026-10-14/15: 7 productos, 79 clientes y 111 pedidos `GT-0001`..`GT-0111`, suma Q73,930.00; la segunda corrida omite los 111 (idempotente). La primera carga reveló dos cosas que las pruebas con Odoo simulado no podían ver, ya corregidas en el importador:
- **Moneda:** Odoo crea la base en USD y los pedidos heredan esa moneda. El importador (`moneda()`) deja la compañía y las listas de precios en GTQ antes de crear pedidos.
- **Impuestos:** Odoo agrega un impuesto de venta por defecto (15 %) a cada línea, lo que sube el total a Q85,019.50. Se resolvió dejando las líneas sin impuesto (ver arriba); el TOTAL de la hoja manda. El plan contable queda genérico hasta hablar con el contador.
Los campos usados son los de Odoo 18 (`type=consu` + `is_storable`). Pruebas: `python3 -m pytest importer/tests` (Odoo simulado y Excel sintético).

## Cotizaciones desde el sitio web
Addon `addons/gatherings_cotizacion` + `scripts/setup_cotizaciones.sh`: el pedido del sitio se vuelve cotización en Odoo con los precios oficiales y se envía por correo en PDF de marca. Ver `addons/gatherings_cotizacion/README.md`. Los precios del addon (`catalogo.py`) son los oficiales y reemplazan los históricos de `catalog.json` en los productos que comparten SKU; no volver a correr el importador con `--refresh` sin revisar esa diferencia.

## Pedidos históricos de texto libre
`scripts/pedidos_historicos.py` pasa 9 pedidos que entraron como texto libre (GT-0008, 11, 43, 70, 71, 90, 100, 106, 109) a productos del catálogo; vinos y extras van en una línea «Extras» (o «Descuento») para que cada total quede igual y el texto original se conserva en la descripción. Simula por defecto, `--apply` aplica (respaldo antes: `scripts/backup.sh`); si algún total o la suma cambia, termina con error. Es idempotente.

## Costos (Costos.xlsx de Andrea)
`importer/import_costs.py` carga a Odoo las recetas de la hoja de costos (BOARDS, BOXES, DOMES, OTHERS): materias primas (en kg o unidades), componentes de empaque y envío, «Mano de obra (Q)» y una lista de materiales `GT-COSTOS` por producto. El costo del producto queda igual a la suma de líneas y se verifica contra Odoo al terminar.
```
python3 importer/import_costs.py check odoo/data/Costos.xlsx           # lee y reporta, sin Odoo
python3 importer/import_costs.py load  odoo/data/Costos.xlsx           # simula contra Odoo
python3 importer/import_costs.py load  odoo/data/Costos.xlsx --apply   # crea (respaldo antes: scripts/backup.sh)
```
- El Excel de costos va en `odoo/data/` (ignorada por git); el repositorio es público y no debe llevar costos ni márgenes.
- Proveedores: desde Costos-2.xlsx la hoja trae la columna PROVEEDOR (en DOMES y OTHERS sin título; el script la detecta por su posición). Cada proveedor se crea como contacto de empresa y se enlaza a sus componentes (pestaña Compra) con el mismo costo por kg o unidad. «Gatherings» es costo propio y no se crea. Una segunda corrida no duplica.
- Sube a 4 decimales la precisión «Product Price» (un gramo de queso cuesta Q0.0760).
- La hoja cobra empaque distinto del costo unitario en varias líneas (tabla de madera por tamaño, papel film, tenedores, stickers); cada costo distinto es un componente propio. Líneas con cantidad 0 pero costo se cuentan solo si así la suma se acerca al COSTO TOTAL de la hoja.
- Mini Dome, Big Dome y The GOAT: la hoja no suma sus propias líneas (Q2 de diferencia, la base de cartón); se sigue la suma de líneas y el script lo avisa.
- Probado contra un Odoo 18 limpio con `gatherings_cotizacion`: costos iguales a la hoja y al botón «Calcular precio desde la lista de materiales» de Odoo; una segunda corrida no duplica.
- The GOAT se publica a Q65 (sitio, Worker y `catalogo.py`). El script también crea en Odoo cualquier producto del catálogo que falte (The GOAT, The Break): el addon solo los crea al instalarse y sin ellos el sitio responde «ya no está disponible».

## Falta (siguientes pasos)
- Proveedores: la hoja de costos no trae nombres.
- Parte C: formularios de captura para Andrea/el personal, y subdominios por producto (SKU).

## Cambiar de IVA 12 % a pequeño contribuyente
`python3 scripts/regimen_5.py` simula; con `--apply` quita «IVA 12% (incluido)» de las líneas (también de pedidos confirmados), de los productos y del impuesto por defecto de la compañía, y archiva el impuesto. Verifica que la suma de los pedidos no cambie y que no quede impuesto; si no, termina con error (restaure el respaldo). Es idempotente. Después: `docker compose run --rm odoo odoo -d gatherings -u gatherings_cotizacion --stop-after-init` y `docker compose restart odoo`, para que el PDF y el correo dejen de decir «IVA incluido».
