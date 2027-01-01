import re
from unittest.mock import patch

from lxml import html

from odoo.tests import Form, TransactionCase, tagged


def piezas(cuerpo):
    """Etiqueta, estilo y texto de cada parte del correo. La ventana de Odoo cambia las comillas y los espacios del código, no lo que se ve."""
    return [(e.tag, re.sub(r"\s*([:;,])\s*", r"\1", e.get("style", "")).strip(";"), " ".join((e.text or "").split())) for e in html.fromstring(cuerpo).iter()]


@tagged("post_install", "-at_install")
class TestEnviarPorCorreo(TransactionCase):
    """El botón «Enviar por correo electrónico» de un pedido en Odoo, usado por una vendedora que tiene Odoo en español."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.env.company.email = "hola@gatheringsgt.com"
        cls.env["res.lang"]._activate_lang("es_419")   # escribe los montos «1.345,00»; en Guatemala es «1,345.00»
        cls.env.ref("base.module_web")._update_translations(["es_419"])
        cls.vendedora = cls.env["res.users"].with_context(no_reset_password=True).create({
            "name": "Vendedora", "login": "vendedora", "email": "vendedora@example.com", "lang": "es_419", "signature": "Firma de la vendedora",
            "groups_id": [(6, 0, [cls.env.ref("sales_team.group_sale_salesman_all_leads").id])]})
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

    def correo(self, accion):
        """El correo que recibe Ana con la acción."""
        salidas = []

        def captura(_servidor, message, *args, **kwargs):
            salidas.append(message)
            return message["Message-Id"]

        with patch.object(type(self.env["ir.mail_server"]), "send_email", captura):
            accion()
        correo, = [m for m in salidas if "ana@example.com" in m["To"]]
        return correo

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
