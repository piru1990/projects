import re
from unittest.mock import patch

from lxml import html
from markupsafe import Markup

from odoo.tests import Form, TransactionCase, tagged


def piezas(cuerpo):
    """Etiqueta, estilo y texto de cada parte del correo. La ventana de Odoo cambia las comillas y los espacios del código, no lo que se ve."""
    return [(e.tag, re.sub(r"\s*([:;,])\s*", r"\1", e.get("style", "")).strip(";"), " ".join((e.text or "").split())) for e in html.fromstring(cuerpo).iter()]


@tagged("post_install", "-at_install")
class TestEnviarPorCorreo(TransactionCase):
    """Lo que recibe el cliente desde su pedido en Odoo (el botón «Enviar por correo electrónico», el historial y el aviso de cancelar), con una
    vendedora que tiene Odoo en español."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.env.company.email = "hola@gatheringsgt.com"
        cls.env["res.lang"]._activate_lang("es_419")   # escribe los montos «1.345,00»; en Guatemala es «1,345.00»
        cls.env.ref("base.module_web")._update_translations(["es_419"])
        cls.vendedora = cls.env["res.users"].with_context(no_reset_password=True).create({
            "name": "Vendedora", "login": "vendedora", "email": "vendedora@example.com", "lang": "es_419", "signature": "Firma de la vendedora",
            "groups_id": [(6, 0, [cls.env.ref("sales_team.group_sale_salesman_all_leads").id])]})
        cls.jefa = cls.vendedora.copy({"name": "Jefa", "login": "jefa", "email": "jefa@example.com", "notification_type": "email"})
        cls.cliente = cls.env["res.partner"].create({"name": "Ana Pérez", "email": "ana@example.com", "lang": "es_419"})
        cls.env["res.partner"].create({"name": "Ana", "email": "ana@example.com"})
        cls.q = cls.env.company.currency_id.symbol   # «Q» en producción; una base vacía trae «$»

    def pedido(self, **extra):
        producto = self.env["product.template"].search([("gt_web_id", "=", "homestyle")]).product_variant_id
        return self.env["sale.order"].create({
            "partner_id": self.cliente.id, "validity_date": "2027-02-15", "user_id": self.vendedora.id, **extra,
            "order_line": [(0, 0, {"display_type": "line_section", "name": "Viernes"}),
                           (0, 0, {"product_id": producto.id, "name": "[GT-HOMESTYLE] The Homestyle\nSin nueces", "product_uom_qty": 3, "price_unit": 500}),
                           (0, 0, {"display_type": "line_note", "name": "Envío incluido."})]})

    def salidas(self, accion):
        """Los correos que salen con la acción."""
        salidas = []

        def captura(_servidor, message, *args, **kwargs):
            salidas.append(message)
            return message["Message-Id"]

        with patch.object(type(self.env["ir.mail_server"]), "send_email", captura):
            accion()
        return salidas

    def correos(self, accion, *personas):
        """El correo que recibe cada una de esas personas con la acción: uno solo por persona."""
        salidas, resultado = self.salidas(accion), []
        for persona in personas:
            correo, = [m for m in salidas if persona in m["To"]]
            resultado.append(correo)
        return resultado

    def correo(self, accion):
        """El correo que recibe Ana con la acción."""
        return self.correos(accion, "ana@example.com")[0]

    def con_el_marco(self, correo):
        """Revisa que el correo lleve una vez el diseño de Gatherings y ningún enlace aparte del de WhatsApp. Devuelve el texto."""
        cuerpo = correo.get_body(("html",)).get_content()
        self.assertEqual(cuerpo.count("logo-blanco.png"), 1)
        self.assertEqual(re.findall(r'href="([^"]+)"', cuerpo), ["https://wa.me/50255412293"])   # nada que lleve al portal
        return " ".join(html.fromstring(cuerpo).text_content().split())

    def envia(self, orden):
        """Pulsa el botón y envía sin cambiar nada. Devuelve el asunto, el texto, el nombre de los adjuntos y el HTML que recibe el cliente."""
        pantalla = self.env(user=self.vendedora, context={"lang": "es_419"})
        accion = orden.with_env(pantalla).action_quotation_send()
        ventana = Form(pantalla["mail.compose.message"].with_context(**accion["context"])).save()
        self.assertEqual(ventana.partner_ids, orden.partner_id)   # el cliente del pedido, no otra ficha con el mismo correo
        correo = self.correo(ventana.action_send_mail)
        self.assertIn("hola@gatheringsgt.com", correo["From"])
        cuerpo = correo.get_body(("html",)).get_content()
        self.assertEqual(set(re.findall(r'href="([^"]+)"', cuerpo)), {"https://wa.me/50255412293"})   # nada que lleve al portal
        adjuntos = [a.get_filename().rsplit(".", 1)[0] for a in correo.iter_attachments()]   # en las pruebas, Odoo adjunta .html en vez de .pdf
        return correo["Subject"], " ".join(html.fromstring(cuerpo).text_content().split()), adjuntos, cuerpo

    def pdf(self, orden):
        """El texto del PDF, con su pie (Odoo no lo pone en la versión HTML)."""
        reporte = self.env["ir.actions.report"].with_user(self.vendedora).with_context(lang=self.vendedora.lang).sudo()
        contenido = reporte._render_qweb_html("gatherings_cotizacion.report_cotizacion", orden.ids, data={"report_type": "pdf"})[0]
        return " ".join(html.fromstring(contenido.decode()).text_content().split())

    def test_cotizacion(self):
        orden = self.pedido()
        asunto, texto, adjuntos, _html = self.envia(orden)
        self.assertEqual(asunto, f"Tu cotización de Gatherings {orden.name}")
        self.assertEqual(adjuntos, [f"Cotizacion-{orden.name}"])
        for parte in (f"Esta es tu cotización {orden.name}", f"Viernes 3 × The Homestyle Sin nueces {self.q} 1,500.00 Total {self.q} 1,500.00", "Envío incluido.",
                      "Cotización válida hasta el 15/02/2027.", "anticipo del 50 %"):
            self.assertIn(parte, texto)
        self.assertEqual(orden.state, "sent")
        self.assertIn(orden.name, orden.message_ids.filtered(lambda m: m.message_type == "comment").body)   # queda en el historial del pedido

    def test_es_el_mismo_correo_que_manda_el_sitio(self):
        def del_sitio(producto):
            pedido = {"nombre": "Ana Pérez", "correo": "ana@example.com", "telefono": "5555-1234", "items": [{"id": producto, "qty": 2}]}
            return self.correo(lambda: self.env["sale.order"].gt_web_quote(pedido)).get_body(("html",)).get_content()

        cotizacion = del_sitio("cozy")
        orden = self.env["sale.order"].search([("gt_web", "=", True)], order="id desc", limit=1)
        self.assertEqual(piezas(self.envia(orden)[3]), piezas(cotizacion))
        self.assertNotIn("logo-blanco.png", orden.message_ids.filtered(lambda m: m.message_type == "comment").body)   # el marco no se edita
        for correo in (cotizacion, del_sitio("tailored")):   # también el acuse de un pedido que se cotiza a la medida
            self.assertEqual((correo.count("logo-blanco.png"), correo.count("https://wa.me/50255412293")), (1, 1))

    def test_pedido_confirmado(self):
        orden = self.pedido()
        orden.action_confirm()
        asunto, texto, adjuntos, _html = self.envia(orden)
        self.assertEqual(asunto, f"Tu pedido de Gatherings {orden.name}")
        self.assertEqual(adjuntos, [f"Pedido-{orden.name}"])
        self.assertIn(f"Tu pedido {orden.name} está confirmado", texto)
        for contenido in (texto, self.pdf(orden)):
            self.assertIn(f"{self.q} 1,500.00", contenido)
            for parte in ("otización", "válida", "anticipo"):   # ya confirmó: no se le pide confirmar
                self.assertNotIn(parte, contenido)

    def test_precio_sin_poner(self):
        orden = self.pedido()
        orden.order_line.filtered("product_id").price_unit = 0
        self.assertIn("3 × The Homestyle Sin nueces Por confirmar", self.envia(orden)[1])

    def test_pdf_en_espanol_con_los_montos_de_guatemala(self):
        orden = self.pedido()
        texto = self.pdf(orden)
        self.assertIn("Página /", texto)   # los números de página los pone wkhtmltopdf
        self.assertIn(f"Viernes The Homestyle Sin nueces 3 {self.q} 500.00 {self.q} 1,500.00 Envío incluido.", texto)
        self.env["res.users"].search([("lang", "=", "es_419")]).lang = "en_US"
        self.env["res.partner"].search([("lang", "=", "es_419")]).lang = "en_US"
        self.env["res.lang"].search([("code", "=", "es_419")]).active = False
        self.assertIn("Page /", self.pdf(orden))   # sin español instalado, el PDF igual sale

    def test_proforma_sigue_con_la_de_odoo(self):
        orden = self.pedido().with_context(proforma=True)
        self.assertEqual(orden._find_mail_template(), self.env.ref("sale.email_template_edi_sale"))

    def test_mensaje_del_historial(self):
        for confirmado, asunto in ((False, "Tu cotización de Gatherings"), (True, "Tu pedido de Gatherings")):
            orden = self.pedido()
            if confirmado:
                orden.action_confirm()
            orden.message_subscribe(self.jefa.partner_id.ids)
            mencion = Markup('<p>Hola <a href="/odoo/res.partner/%s" class="o_mail_redirect" data-oe-model="res.partner">@Ana Pérez</a> ¿te queda bien a las 9?</p>')
            escribe = lambda: orden.with_user(self.vendedora).message_post(  # noqa: E731
                body=mencion % self.cliente.id, message_type="comment", subtype_xmlid="mail.mt_comment", partner_ids=orden.partner_id.ids)
            cliente, equipo = self.correos(escribe, "ana@example.com", "jefa@example.com")
            self.assertEqual(cliente["Subject"], f"{asunto} {orden.name}")
            self.assertEqual(self.con_el_marco(cliente), "Hola @Ana Pérez ¿te queda bien a las 9? Firma de la vendedora Escribir por WhatsApp "
                             "Gatherings · hola@gatheringsgt.com · WhatsApp +502 5541-2293 · gatheringsgt.com")
            del_equipo = equipo.get_body(("html",)).get_content()   # el de Odoo, con el botón para abrir el pedido
            self.assertIn("/mail/view?", del_equipo)
            self.assertNotIn("logo-blanco.png", del_equipo)

    def test_a_quien_le_llega_lo_que_se_escribe(self):
        """Al vendedor y al cliente. Al usuario técnico del sitio, que no tiene correo, no; a un cliente sin correo sí, para que se note que no le llega."""
        tecnico = self.vendedora.copy({"name": "Web Cotizaciones", "login": "web-test", "email": False, "notification_type": "email"})
        en_bandeja = self.vendedora.copy({"name": "Bodega", "login": "bodega", "email": False, "notification_type": "inbox"})
        sin_correo = self.env["res.partner"].create({"name": "Luis"})
        modelos = ["sale.order"] + ["crm.lead"] * ("crm.lead" in self.env)
        for vendedor, cliente, esperados in ((self.vendedora, self.cliente, self.vendedora.partner_id + self.cliente), (tecnico, self.cliente, self.cliente),
                                             (tecnico, sin_correo, sin_correo), (en_bandeja, self.cliente, en_bandeja.partner_id + self.cliente)):
            for modelo in modelos:
                registro = self.env[modelo].create({"partner_id": cliente.id, "user_id": vendedor.id} | ({"name": "Evento"} if modelo == "crm.lead" else {}))
                self.assertEqual(vendedor.partner_id in registro.message_partner_ids, vendedor != tecnico, modelo)   # Odoo pone al vendedor a seguirlo
                registro.message_unsubscribe(registro.message_partner_ids.ids)   # a quien ya lo sigue no hace falta sugerirlo
                sugeridos = registro.with_user(self.vendedora)._message_get_suggested_recipients()
                self.assertEqual([s["partner_id"] for s in sugeridos], esperados.ids, modelo)
        if "crm.lead" in modelos:   # una iniciativa que entró por correo, de alguien que no está en los contactos
            registro = self.env["crm.lead"].create({"name": "Evento", "email_from": "nueva@example.com", "user_id": tecnico.id})
            self.assertEqual([s["email"] for s in registro.with_user(self.vendedora)._message_get_suggested_recipients()], ["nueva@example.com"])

    def test_escribirle_desde_el_engranaje(self):
        """«Envíe un correo»: Odoo abre la ventana sin plantilla y con otro de sus marcos. Con varios pedidos elegidos en la lista, cada cliente recibe el suyo."""
        pantalla = self.env(user=self.vendedora, context={"lang": "es_419", "hide_default_template": True})
        orden, otra = self.pedido(), self.pedido(partner_id=self.env["res.partner"].create({"name": "Luis", "email": "luis@example.com"}).id)
        for ordenes, clientes in ((orden, ["ana@example.com"]), (orden | otra, ["ana@example.com", "luis@example.com"])):
            ventana = Form(pantalla["mail.compose.message"].with_context(**ordenes.with_env(pantalla).action_quotation_send()["context"]))
            ventana.subject, ventana.body = "Feriado", "<p>Mañana no abrimos.</p>"
            if len(ordenes) == 1:
                ventana.partner_ids.add(self.cliente)
            for correo in self.correos(ventana.save().action_send_mail, *clientes):
                self.assertIn("Mañana no abrimos. Firma de la vendedora Escribir por WhatsApp", self.con_el_marco(correo))

    def test_cancelar_y_avisar(self):
        pantalla = self.env(user=self.vendedora, context={"lang": "es_419"})
        for estado, asunto, texto in (("sale", "Cancelación de tu pedido de Gatherings", "Pedido cancelado Hola Ana Pérez, te confirmamos que tu pedido {} quedó cancelado."),
                                      ("sent", "Cancelación de tu cotización de Gatherings", "Cotización cancelada Hola Ana Pérez, te confirmamos que tu cotización {} quedó cancelada.")):
            orden = self.pedido(state=estado)
            orden.message_subscribe(self.jefa.partner_id.ids)
            accion = orden.with_env(pantalla).action_cancel()
            ventana = Form(pantalla["sale.order.cancel"].with_context(**accion["context"])).save()
            cliente, equipo = self.correos(ventana.action_send_mail_and_cancel, "ana@example.com", "jefa@example.com")
            self.assertEqual(orden.state, "cancel")
            self.assertEqual(cliente["Subject"], f"{asunto} {orden.name}")
            self.assertEqual(self.con_el_marco(cliente), f"{texto.format(orden.name)} Si tienes alguna pregunta o quieres hacer otro pedido, responde este correo "
                             "o escríbenos por WhatsApp. Escribir por WhatsApp Gatherings · hola@gatheringsgt.com · WhatsApp +502 5541-2293 · gatheringsgt.com")
            self.assertIn("/mail/view?", equipo.get_body(("html",)).get_content())

    def test_solo_un_archivo_y_reintento(self):
        """Sin texto van el marco, la firma y el archivo. Si el envío falla y se reintenta, sale igual."""
        orden = self.pedido()
        archivo = self.env["ir.attachment"].with_user(self.vendedora).create({"name": "menu.txt", "raw": b"x", "res_model": "mail.compose.message", "res_id": 0})
        correo = self.correo(lambda: orden.with_user(self.vendedora).message_post(
            attachment_ids=archivo.ids, message_type="comment", subtype_xmlid="mail.mt_comment", partner_ids=orden.partner_id.ids))
        self.assertEqual([a.get_filename() for a in correo.iter_attachments()], ["menu.txt"])
        mensaje = orden.message_ids.filtered(lambda m: m.message_type == "comment")
        mensaje.sudo().notification_ids.notification_status = "exception"
        reintento = self.env["mail.resend.message"].with_context(mail_message_to_resend=mensaje.id).create({})
        self.assertEqual(self.con_el_marco(self.correo(reintento.resend_mail_action)), self.con_el_marco(correo))

    def test_cancelar_sin_avisar(self):
        borrador, enviada = self.pedido(), self.pedido(state="sent")
        ventana = Form(self.env["sale.order.cancel"].with_context(**enviada.action_cancel()["context"])).save()
        self.assertEqual(self.salidas(ventana.action_cancel) + self.salidas(borrador.action_cancel), [])   # un borrador se cancela sin ventana
        self.assertEqual((enviada.state, borrador.state), ("cancel", "cancel"))

    def test_invitar_a_seguir_el_pedido_sigue_con_el_correo_de_odoo(self):
        """Su texto va en el marco de Odoo: con el de Gatherings llegaría vacío."""
        invitacion = self.env["mail.wizard.invite"].with_user(self.vendedora).create({
            "res_model": "sale.order", "res_id": self.pedido().id, "partner_ids": self.cliente.ids, "notify": True})
        self.assertIn("vendedora@example.com", self.correo(invitacion.add_followers).get_body(("html",)).get_content())
