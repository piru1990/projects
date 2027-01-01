import logging
import re
from datetime import date, datetime, timedelta, timezone

from markupsafe import Markup, escape

from odoo import api, fields, models, tools

from .. import catalogo

_logger = logging.getLogger(__name__)

MAX_LINEAS = 20
MAX_CANTIDAD = 999
MAX_TEXTO = 1000
ATRASO_MIN = 10   # minutos: un pedido que llega más tarde que esto estuvo esperando a que Odoo volviera
SIN_AVISO = "Odoo no pudo avisar por correo de esta revisión."
MENCION = re.compile(r'<a [^>]*\bo_mail_redirect\b[^>]*>(.*?)</a>', re.S)   # «@Ana Pérez» en un mensaje: un enlace a su ficha en Odoo


def _digitos(telefono):
    """Los últimos 8 dígitos, para comparar un mismo número escrito de distintas formas (con o sin +502, guion o espacios)."""
    return re.sub(r"\D", "", telefono or "")[-8:]


class SaleOrder(models.Model):
    _inherit = "sale.order"

    gt_web = fields.Boolean("Cotización del sitio web", readonly=True, copy=False)
    gt_revision = fields.Text("Motivo de revisión", readonly=True, copy=False)
    gt_fecha_entrega = fields.Date("Fecha del evento o entrega", copy=False)
    gt_horario = fields.Char("Horario de entrega", copy=False)
    gt_direccion = fields.Text("Zona y dirección", copy=False)
    gt_telefono = fields.Char("Teléfono del pedido", copy=False,
                              help="El que el cliente dio en el sitio, si no es el de su ficha. Lo usan el PDF y el botón de WhatsApp; vacío, usan el de la ficha.")
    gt_web_ref = fields.Char("Referencia del pedido web", readonly=True, copy=False,
                             help="Identifica el pedido en el sitio: si el sitio lo reintenta, Odoo devuelve esta misma cotización.")

    _sql_constraints = [("gt_web_ref_unico", "unique(gt_web_ref)", "Ese pedido del sitio web ya tiene cotización.")]

    # ---- validación -----------------------------------------------------------------------------------------------

    @api.model
    def _gt_limpiar(self, payload):
        """Valida lo que manda el sitio. Devuelve (datos, None) o (None, mensaje para el cliente). Nunca confía en precios."""
        if not isinstance(payload, dict):
            return None, "Solicitud inválida."
        texto = lambda k, n=MAX_TEXTO: str(payload.get(k) or "").strip()[:n]  # noqa: E731
        nombre, correo, telefono = texto("nombre", 120), texto("correo", 254).lower(), texto("telefono", 40)
        if len(nombre) < 2:
            return None, "Escribe tu nombre y apellido."
        if not tools.email_normalize(correo) or " " in correo:
            return None, "Escribe un correo válido para enviarte la cotización."
        digitos = re.sub(r"\D", "", telefono)
        if telefono and not 7 <= len(digitos) <= 15:
            return None, "Revisa tu número de teléfono."
        fecha = None
        if texto("fecha"):
            try:
                fecha = date.fromisoformat(texto("fecha", 10))
            except ValueError:
                return None, "Revisa la fecha del evento o entrega."
            # Si el pedido esperó a que Odoo volviera, el cliente sí pidió a tiempo: entra a revisión en vez de perderse.
            if fecha < fields.Date.context_today(self) and not self._gt_horas_de_espera(payload):
                return None, "La fecha del evento o entrega ya pasó."
        horario = texto("horario", 40)
        if horario and horario not in catalogo.HORARIOS:
            horario = ""
        items = payload.get("items")
        if not isinstance(items, list) or not items or len(items) > MAX_LINEAS:
            return None, "Agrega al menos un producto a tu pedido."
        cantidades = {}
        for it in items:
            try:
                web_id, qty = str(it["id"]), int(it["qty"])
            except (TypeError, ValueError, KeyError):
                return None, "Revisa los productos de tu pedido."
            if not 1 <= qty <= MAX_CANTIDAD:
                return None, "Revisa las cantidades de tu pedido."
            cantidades[web_id] = min(MAX_CANTIDAD, cantidades.get(web_id, 0) + qty)
        productos = self.env["product.template"].search([("gt_web_id", "in", list(cantidades)), ("sale_ok", "=", True)])
        por_id = {p.gt_web_id: p for p in productos}
        if len(por_id) != len(cantidades):
            return None, "Uno de los productos ya no está disponible. Actualiza la página e inténtalo de nuevo."
        return {
            "nombre": nombre, "correo": correo, "telefono": telefono, "fecha": fecha, "horario": horario,
            "direccion": texto("dir"), "mensaje": texto("mensaje"), "notas": texto("notas"),
            "lineas": [(por_id[i], q) for i, q in cantidades.items()],
        }, None

    @api.model
    def _gt_motivos_revision(self, lineas):
        motivos = []
        for prod, qty in lineas:
            unidad = prod.gt_unit_label and f"{prod.gt_unit_label}s" or "unidades"
            if prod.gt_quote_mode == "review":
                motivos.append(f"«{prod.name}» se cotiza a la medida o con precio por confirmar.")
            if qty < (prod.gt_min_qty or 1):
                motivos.append(f"«{prod.name}»: {qty} {unidad}, menos del mínimo de {prod.gt_min_qty}.")
        return motivos

    @api.model
    def _gt_horas_de_espera(self, payload):
        """Horas que el pedido esperó en el sitio porque Odoo no respondía (0 si llegó directo). El sitio manda «recibido» solo al reintentar."""
        try:
            recibido = datetime.fromisoformat(str(payload.get("recibido") or "").replace("Z", "+00:00"))
            espera = datetime.now(timezone.utc) - recibido
        except (TypeError, ValueError):
            return 0
        return espera.total_seconds() / 3600 if espera > timedelta(minutes=ATRASO_MIN) else 0

    @api.model
    def _gt_motivo_atraso(self, datos, horas):
        """Un pedido que esperó y se entrega mañana o antes no se cotiza solo: ya no hay margen para el anticipo ni para producir."""
        if not horas or not datos["fecha"] or datos["fecha"] > fields.Date.context_today(self) + timedelta(days=1):
            return None
        return (f"El pedido esperó {max(1, round(horas))} h porque Odoo no respondía y la entrega es el {datos['fecha'].strftime('%d/%m/%Y')}: "
                "contacta al cliente antes de cotizar.")

    @api.model
    def _gt_entrega_empezo(self, datos):
        """Si ya empezó el horario de entrega, en la zona horaria del usuario del sitio. Sin horario, cuenta cuando termina el día."""
        inicio = datetime.combine(datos["fecha"], datetime.min.time()) + timedelta(hours=catalogo.HORARIOS.get(datos["horario"], 24))
        return fields.Datetime.context_timestamp(self, datetime.now()).replace(tzinfo=None) >= inicio

    # ---- punto de entrada para el sitio ----------------------------------------------------------------------------

    @api.model
    def gt_web_quote(self, payload):
        """Crea la cotización de un pedido del sitio. Lo llama la función de Cloudflare por JSON-RPC.

        Devuelve {"ok": True, "cotizacion", "estado": "enviada"|"revision", "total", "sin_aviso"} o {"ok": False, "error"} si el
        pedido es inválido (el mensaje es apto para mostrarlo al cliente).

        El sitio reintenta con la misma «ref» los pedidos que no pudo confirmar (Odoo caído o respuesta perdida): si ya existe la
        cotización, se devuelve esa, sin crear otra ni repetir correos. Dos intentos a la vez chocan en la restricción única de
        gt_web_ref al crear, antes de enviar nada."""
        ref = str(payload.get("ref") or "").strip()[:64] if isinstance(payload, dict) else ""
        previa = ref and self.search([("gt_web_ref", "=", ref)], limit=1)
        if previa:
            return previa._gt_respuesta()

        datos, error = self._gt_limpiar(payload)
        if error:
            return {"ok": False, "error": error}

        ahora = datetime.now()
        previas = self.search_count([("gt_web", "=", True), ("create_date", ">=", ahora - timedelta(days=1)),
                                     ("partner_id.email_normalized", "=", tools.email_normalize(datos["correo"]))])
        if previas >= catalogo.LIMITE_POR_CORREO_DIA:
            return {"ok": False, "error": "Ya recibimos varias solicitudes con este correo hoy. Escríbenos por WhatsApp y te atendemos."}
        saturado = self.search_count([("gt_web", "=", True), ("create_date", ">=", ahora - timedelta(hours=1))]) >= catalogo.LIMITE_GLOBAL_HORA

        partner = self._gt_cliente(datos)
        datos["telefono_nota"] = self._gt_telefono_nota(partner, datos["telefono"])
        motivos = self._gt_motivos_revision(datos["lineas"])
        if saturado:
            motivos.append("Muchas solicitudes seguidas del sitio web: no se envió nada al cliente, revisa que sea legítima.")
        atraso = self._gt_motivo_atraso(datos, self._gt_horas_de_espera(payload))
        if atraso:
            motivos.append(atraso)
        vencida = bool(atraso) and self._gt_entrega_empezo(datos)   # un «pedido recibido» ya no le sirve al cliente
        lineas = [(0, 0, {"product_id": prod.product_variant_id.id, "product_uom_qty": qty}) for prod, qty in datos["lineas"]]
        lineas.append((0, 0, {"display_type": "line_note", "name": catalogo.ENVIO_NOTA}))
        # mail_create_nosubscribe: el usuario técnico del sitio no tiene correo; como seguidor, cada mensaje del chatter
        # le intentaría enviar un correo y fallaría («Invalid email address»).
        orden = self.with_context(mail_create_nosubscribe=True).create({
            "partner_id": partner.id,
            "origin": "Sitio web",
            "validity_date": fields.Date.context_today(self) + timedelta(days=catalogo.VALIDEZ_DIAS),
            "gt_web": True,
            "gt_web_ref": ref or False,
            "gt_fecha_entrega": datos["fecha"],
            "gt_horario": datos["horario"],
            "gt_direccion": datos["direccion"],
            # Solo si es otro: así, cuando el equipo corrige el número en el contacto, el pedido lo sigue.
            "gt_telefono": datos["telefono"] if _digitos(datos["telefono"]) not in ("", _digitos(partner.phone)) else False,
            "order_line": lineas,
        })
        orden._gt_nota(self._gt_detalle_html(datos))
        self._gt_lead(orden, datos)

        if saturado or vencida:
            pass   # sin correos automáticos hasta que una persona la revise
        elif not motivos:
            try:
                with self.env.cr.savepoint():
                    orden._gt_enviar("gatherings_cotizacion.mail_template_cotizacion", con_copia=True)
                orden.state = "sent"
            except Exception:  # el pedido no se pierde: queda en borrador para que Andrea lo envíe
                _logger.exception("No se pudo enviar la cotización %s", orden.name)
                motivos.append("No se pudo enviar el correo automático: envíala desde Odoo.")
        else:
            try:
                with self.env.cr.savepoint():
                    orden._gt_enviar("gatherings_cotizacion.mail_template_recibida")
            except Exception:
                _logger.exception("No se pudo enviar el acuse de la cotización %s", orden.name)
        if orden.state == "draft":
            orden.gt_revision = "\n".join(motivos)
            if not orden._gt_avisar_revision():
                orden.gt_revision += "\n" + SIN_AVISO
        return orden._gt_respuesta()

    def _gt_respuesta(self):
        """«sin_aviso»: la cotización espera revisión y el equipo no lo sabe (falló el correo de Odoo). El sitio avisa por su cuenta."""
        self.ensure_one()
        return {"ok": True, "cotizacion": self.name, "estado": "revision" if self.state == "draft" else "enviada", "total": self.amount_total,
                "sin_aviso": self.state == "draft" and SIN_AVISO in (self.gt_revision or "")}

    # ---- piezas ---------------------------------------------------------------------------------------------------

    @api.model
    def _gt_cliente(self, datos):
        """La ficha con ese correo, sin cambiarle nada (el formulario es público: basta con saber el correo de un cliente), o una nueva."""
        Partner = self.env["res.partner"]
        partner = Partner.search([("email_normalized", "=", tools.email_normalize(datos["correo"]))], limit=1)
        return partner or Partner.with_context(mail_create_nosubscribe=True).create({
            "name": datos["nombre"], "email": datos["correo"], "phone": datos["telefono"] or False,
            "comment": "Creado desde el sitio web.",
        })

    @api.model
    def _gt_telefono_nota(self, partner, telefono):
        """El teléfono del pedido; si no está en la ficha, el equipo ve los dos y decide si la corrige."""
        ficha = [partner[c] for c in ("phone", "mobile") if c in partner._fields and partner[c]]   # «mobile» no existe en todas las versiones
        if not telefono or _digitos(telefono) in map(_digitos, ficha):
            return telefono
        return f"{telefono} (distinto al de su ficha: {' / '.join(ficha)})" if ficha else f"{telefono} (su ficha no tiene teléfono)"

    @api.model
    def _gt_detalle_html(self, d):
        fila = lambda k, v: Markup("<li><b>{}:</b> {}</li>").format(k, v or "-")  # noqa: E731
        return Markup("<p><b>Pedido recibido desde el sitio web</b></p><ul>{}</ul>").format(Markup("").join([
            fila("Nombre", d["nombre"]), fila("Correo", d["correo"]), fila("Teléfono", d["telefono_nota"]),
            fila("Fecha", d["fecha"] and d["fecha"].isoformat()), fila("Horario", d["horario"]),
            fila("Dirección", d["direccion"]), fila("Mensaje personalizado", d["mensaje"]), fila("Notas", d["notas"]),
        ]))

    @api.model
    def _gt_lead(self, orden, datos):
        if "crm.lead" not in self.env:
            return
        lead = self.env["crm.lead"].with_context(mail_create_nosubscribe=True).create({
            "name": f"Cotización web {orden.name}",
            "partner_id": orden.partner_id.id,   # el correo y el teléfono salen de la ficha; si se mandan aquí, Odoo la cambia
            "description": Markup("Pedido del sitio web: {}. Teléfono: {}. Mensaje: {}. Notas: {}.").format(
                orden.name, datos["telefono_nota"] or "-", datos["mensaje"] or "-", datos["notas"] or "-"),
        })
        if "opportunity_id" in orden._fields:
            orden.opportunity_id = lead

    def _gt_nota(self, cuerpo):
        """Nota interna firmada por la compañía: el usuario técnico del sitio no tiene correo y Odoo exige uno para publicar."""
        self.ensure_one()
        company = self.company_id
        self.message_post(body=cuerpo, subtype_xmlid="mail.mt_note", author_id=company.partner_id.id,
                          email_from=company.email or "hola@gatheringsgt.com")

    def _gt_enviar(self, xmlid, con_copia=False):
        """Envía el correo de la plantilla al cliente (sin enlaces al portal: Odoo está detrás de Cloudflare Access)."""
        self.ensure_one()
        plantilla = self.env.ref(xmlid)
        valores = {"email_cc": self.company_id.email} if con_copia and self.company_id.email else {}
        plantilla.send_mail(self.id, force_send=True, raise_exception=True, email_values=valores)
        self._gt_nota(f"Correo «{plantilla.name}» enviado a {self.partner_id.email}.")

    def _find_mail_template(self):
        """El botón «Enviar por correo electrónico» manda el mismo correo y PDF que el sitio, también en un pedido confirmado. Los de Odoo van en inglés."""
        plantilla = self.env.ref("gatherings_cotizacion.mail_template_cotizacion", raise_if_not_found=False)
        return plantilla if plantilla and not self.env.context.get("proforma") else super()._find_mail_template()

    def action_quotation_send(self):
        """Con el marco de Gatherings. El de Odoo agrega una firma y un botón al portal, que el cliente no puede abrir (Cloudflare Access)."""
        accion = super().action_quotation_send()
        plantilla = self.env.ref("gatherings_cotizacion.mail_template_cotizacion", raise_if_not_found=False)
        if plantilla and accion["context"].get("default_template_id") == plantilla.id:
            accion["context"].update(default_email_layout_xmlid=plantilla.email_layout_xmlid, default_partner_ids=self.partner_id.ids)
        return accion

    def action_cancel(self):
        """El aviso al cliente, en español. El de Odoo sale en inglés y habla de reembolsos."""
        accion = super().action_cancel()
        plantilla = self.env.ref("gatherings_cotizacion.mail_template_cancelado", raise_if_not_found=False)
        if plantilla and isinstance(accion, dict) and accion.get("res_model") == "sale.order.cancel":
            accion["context"]["default_template_id"] = plantilla.id
        return accion

    def _message_compute_subject(self):
        """El asunto de lo que se escribe desde el historial: el mismo del correo de la cotización, no solo «S00052»."""
        return f"Tu {'cotización' if self.state in ('draft', 'sent') else 'pedido'} de Gatherings {self.name}"

    def _notify_by_email_render_layout(self, message, recipients_group, msg_vals=False, render_values=None):
        """Lo que le llega al cliente desde su pedido va con el marco de Gatherings y sin enlaces a Odoo, que no puede abrir (Cloudflare Access).
        Lo del equipo no cambia: los mensajes le llegan con el de Odoo y su botón para abrir el pedido. La invitación a seguir un pedido
        («user_notification») tampoco: su texto va en el marco de Odoo, y con el de Gatherings llegaría vacía."""
        al_cliente = recipients_group["notification_group_name"] != "user" and message.message_type != "user_notification"
        if al_cliente:
            msg_vals = {**(msg_vals or {}), "email_layout_xmlid": "gatherings_cotizacion.correo_marco"}
        cuerpo = super()._notify_by_email_render_layout(message, recipients_group, msg_vals=msg_vals, render_values=render_values)
        return Markup(MENCION.sub(r"\1", cuerpo or "")) if al_cliente else cuerpo

    def _gt_url(self):
        base = self.env["ir.config_parameter"].sudo().get_param("web.base.url", "")
        return f"{base}/odoo/action-sale.action_quotations_with_onboarding/{self.id}"

    def _gt_avisar_revision(self):
        """Actividad para el responsable y correo a la dirección de la compañía: la cotización espera revisión.
        Los avisos nunca deben tumbar la solicitud (la cotización ya existe): cada uno falla por separado y queda en el log.
        Devuelve si el correo salió."""
        self.ensure_one()
        usuario = self.env.ref("base.user_admin", raise_if_not_found=False)
        if usuario:
            try:
                with self.env.cr.savepoint():
                    # mail_activity_quick_update: sin el correo «te asignaron una actividad», que Odoo no puede firmar con el
                    # usuario técnico (no tiene correo); el aviso por correo va aparte, a la dirección de la compañía.
                    self.with_context(mail_activity_quick_update=True).activity_schedule(
                        "mail.mail_activity_data_todo", summary="Revisar y enviar cotización del sitio web",
                        note=escape(self.gt_revision or ""), user_id=usuario.id)
            except Exception:
                _logger.exception("No se pudo crear la actividad de revisión de %s", self.name)
        destino = self.company_id.email
        if destino:
            try:
                with self.env.cr.savepoint():
                    cuerpo = Markup("<p>Hay una cotización del sitio web por revisar: <b>{}</b> ({}).</p><p>{}</p><p><a href=\"{}\">Abrir en Odoo</a></p>").format(
                        self.name, self.partner_id.name, (self.gt_revision or "").replace("\n", " "), self._gt_url())
                    correo = self.env["mail.mail"].sudo().create({
                        "subject": f"Cotización web por revisar: {self.name}", "body_html": cuerpo, "email_to": destino,
                        "email_from": destino,   # sin auto_delete: Odoo borraría también el que no salió por una dirección inválida
                    })
                    correo.send(raise_exception=False)
                    return correo.state == "sent"
            except Exception:
                _logger.exception("No se pudo avisar por correo de la revisión de %s", self.name)
        return False
