import re
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch

from freezegun import freeze_time
from psycopg2 import IntegrityError

from odoo import fields
from odoo.tests import TransactionCase, tagged
from odoo.tools import mute_logger

from .. import catalogo


@tagged("post_install", "-at_install")
class TestWebQuote(TransactionCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.env.company.email = "hola@gatheringsgt.com"
        cls.Order = cls.env["sale.order"]
        cls.manana = (fields.Date.today() + timedelta(days=3)).isoformat()

    def pedido(self, items, **extra):
        base = {"nombre": "Ana Pérez", "correo": "ana@example.com", "telefono": "5555-1234", "fecha": self.manana,
                "horario": "Durante la mañana", "dir": "Zona 10", "mensaje": "Feliz cumpleaños", "notas": "", "items": items}
        base.update(extra)
        return base

    def mensajes(self, orden):
        """Correos enviados al cliente: cada envío deja una nota «Correo «plantilla» enviado a ...» en el chatter."""
        return self.env["mail.message"].search([("model", "=", "sale.order"), ("res_id", "=", orden.id), ("body", "ilike", "Correo «")])

    def test_productos_oficiales(self):
        precios = {t.gt_web_id: t.list_price for t in self.env["product.template"].search([("gt_web_id", "!=", False)])}
        self.assertEqual(precios["single"], 150)
        self.assertEqual(precios["cozy"], 260)
        self.assertEqual(precios["homestyle"], 500)
        self.assertEqual(precios["gathering"], 800)
        self.assertEqual(precios["grazing-table"], 90)
        self.assertEqual(len(precios), len(catalogo.PRODUCTOS))

    def test_pedido_fijo_se_envia_solo(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "single", "qty": 2}, {"id": "little-box", "qty": 5}]))
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["estado"], "enviada")
        self.assertEqual(r["total"], 2 * 150 + 5 * 65)
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        self.assertEqual(orden.state, "sent")
        self.assertTrue(orden.gt_web)
        self.assertEqual(orden.partner_id.email, "ana@example.com")
        self.assertEqual(orden.validity_date, fields.Date.today() + timedelta(days=7))
        self.assertEqual(len(self.mensajes(orden)), 1)
        # pequeño contribuyente: el precio de Odoo es el total, sin impuesto aparte
        self.assertEqual(orden.amount_total, 625)
        self.assertEqual(orden.amount_tax, 0)

    def test_lead_creado(self):
        if "crm.lead" not in self.env:
            self.skipTest("CRM no está instalado: el addon solo crea el lead si existe")
        r = self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}]))
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        self.assertTrue(self.env["crm.lead"].search([("name", "ilike", orden.name)]))

    def test_producto_a_la_medida_queda_en_revision(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "tailored", "qty": 1}]))
        self.assertTrue(r["ok"])
        self.assertEqual(r["estado"], "revision")
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        self.assertEqual(orden.state, "draft")
        self.assertIn("The Tailored", orden.gt_revision)
        self.assertTrue(orden.activity_ids)
        # el cliente solo recibe el acuse, no la cotización
        self.assertEqual(len(self.mensajes(orden)), 1)
        self.assertIn("Pedido recibido", self.mensajes(orden).body)

    def test_acuse_dice_que_productos_requieren_revision(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "glass-dome", "qty": 10}, {"id": "the-break", "qty": 1}]))
        self.assertEqual(r["estado"], "revision")
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        cuerpo = self.env.ref("gatherings_cotizacion.mail_template_recibida")._render_field("body_html", orden.ids)[orden.id]
        self.assertIn("The Break", cuerpo)
        self.assertNotIn("The Glass Dome", cuerpo)
        # sin productos a la medida (p. ej. mínimo no cumplido) el acuse no inventa un motivo
        r2 = self.Order.gt_web_quote(self.pedido([{"id": "mini-dome", "qty": 3}]))
        orden2 = self.Order.search([("name", "=", r2["cotizacion"])])
        cuerpo2 = self.env.ref("gatherings_cotizacion.mail_template_recibida")._render_field("body_html", orden2.ids)[orden2.id]
        self.assertNotIn("se cotiza a la medida", cuerpo2)

    def test_menos_del_minimo_queda_en_revision(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "mini-dome", "qty": 3}]))
        self.assertEqual(r["estado"], "revision")
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        self.assertIn("mínimo de 10", orden.gt_revision)

    def test_grazing_y_experience_pasan_por_revision(self):
        for web_id, qty in (("grazing-table", 30), ("experience", 5)):
            r = self.Order.gt_web_quote(self.pedido([{"id": web_id, "qty": qty}]))
            self.assertEqual(r["estado"], "revision", web_id)

    def test_cliente_existente_se_reutiliza(self):
        self.Order.gt_web_quote(self.pedido([{"id": "single", "qty": 1}]))
        self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], nombre="Ana P.", correo="ANA@example.com"))
        self.assertEqual(self.env["res.partner"].search_count([("email_normalized", "=", "ana@example.com")]), 1)

    def _pedido_de(self, ficha, **extra):
        """Un pedido con el correo de una ficha que ya existe. Devuelve la cotización, la nota con los datos del pedido y la iniciativa."""
        datos = {k: ficha[k] for k in ("name", "email", "phone", "mobile")}
        orden = self._orden(self.Order.with_user(self._usuario_tecnico()).gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], **extra)))
        self.assertEqual((orden.partner_id, {k: ficha[k] for k in datos}), (ficha, datos))   # la ficha queda igual
        nota = orden.message_ids.filtered(lambda m: "Pedido recibido desde el sitio web" in m.body)
        return orden, nota.body, self.env["crm.lead"].search([("name", "ilike", orden.name)]) if "crm.lead" in self.env else None

    def test_el_pedido_no_cambia_la_ficha_del_cliente(self):
        """El formulario es público: con solo saber el correo de un cliente no se le pueden cambiar los datos."""
        ficha = self.env["res.partner"].create({"name": "Ana Pérez", "email": "ana@example.com, luis@example.com", "phone": "5555-1234"})
        anterior = self.env["crm.lead"].create({"name": "Evento anterior", "partner_id": ficha.id}) if "crm.lead" in self.env else None
        orden, nota, lead = self._pedido_de(ficha, nombre="Otra persona", telefono="4444-9876")
        self.assertEqual(orden.gt_telefono, "4444-9876")
        self.assertIn("4444-9876 (distinto al de su ficha: 5555-1234)", nota)
        html = self.env["ir.actions.report"]._render_qweb_html("gatherings_cotizacion.report_cotizacion", orden.ids)[0].decode()
        self.assertIn("4444-9876", html)   # el cliente ve en su PDF el número que escribió
        self.assertNotIn("5555-1234", html)
        if lead is not None:
            self.assertEqual((lead.partner_id, lead.phone, anterior.phone), (ficha, "5555-1234", "5555-1234"))
            self.assertIn("4444-9876 (distinto al de su ficha: 5555-1234)", lead.description)

    def test_reconoce_los_telefonos_de_la_ficha_escritos_de_otra_forma(self):
        ficha = self.env["res.partner"].create({"name": "Ana Pérez", "email": "ana@example.com", "phone": "2222-1234", "mobile": "5555-1234"})
        for telefono, del_pedido in (("5555-1234", "5555-1234"), ("+502 5555 1234", "+502 5555 1234"), ("(502) 22221234", False), ("", False)):
            orden, nota, _lead = self._pedido_de(ficha, telefono=telefono)
            self.assertEqual(orden.gt_telefono, del_pedido)   # el PDF lleva el que escribió, o el de la ficha si es el mismo
            self.assertIn(telefono or "Teléfono:</b> -", nota)
            self.assertNotIn("ficha", nota)
        self.assertIn("(distinto al de su ficha: 2222-1234 / 5555-1234)", self._pedido_de(ficha, telefono="4444-9876")[1])

    def test_el_pedido_entra_aunque_la_ficha_sea_de_un_usuario_de_odoo(self):
        """El equipo anota pedidos con su propio correo: escribir en esa ficha exige permisos que el usuario del sitio no tiene."""
        usuario = self.env["res.users"].with_context(no_reset_password=True).create({"name": "Equipo", "login": "equipo", "email": "ana@example.com"})
        orden, nota, _lead = self._pedido_de(usuario.partner_id, telefono="4444-9876")
        self.assertEqual((orden.state, orden.gt_telefono), ("sent", "4444-9876"))
        self.assertIn("4444-9876 (su ficha no tiene teléfono)", nota)

    def test_cliente_nuevo_queda_con_su_telefono(self):
        orden = self._orden(self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], telefono="4444-9876")))
        self.assertEqual((orden.partner_id.phone, orden.gt_telefono), ("4444-9876", False))
        if "crm.lead" in self.env:
            lead = self.env["crm.lead"].search([("name", "ilike", orden.name)])
            self.assertEqual((lead.phone, lead.email_from), ("4444-9876", "ana@example.com"))
        orden.partner_id.phone = "4444-9867"   # lo escribió mal y el equipo lo corrige en el contacto: el pedido lo sigue
        html = self.env["ir.actions.report"]._render_qweb_html("gatherings_cotizacion.report_cotizacion", orden.ids)[0].decode()
        self.assertIn("4444-9867", html)
        self.assertNotIn("4444-9876", html)

    def test_el_sitio_no_puede_poner_precios(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "single", "qty": 1, "price": 1}]))
        self.assertEqual(r["total"], 150)

    def test_cantidades_repetidas_se_suman(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "single", "qty": 1}, {"id": "single", "qty": 2}]))
        self.assertEqual(r["total"], 450)

    def test_validaciones(self):
        malos = [
            self.pedido([]),
            self.pedido([{"id": "single", "qty": 0}]),
            self.pedido([{"id": "single", "qty": "x"}]),
            self.pedido([{"id": "no-existe", "qty": 1}]),
            self.pedido([{"id": "single", "qty": 1}], correo="no-es-correo"),
            self.pedido([{"id": "single", "qty": 1}], nombre=""),
            self.pedido([{"id": "single", "qty": 1}], telefono="12"),
            self.pedido([{"id": "single", "qty": 1}], fecha="2020-01-01"),
            self.pedido([{"id": "single", "qty": 1}], fecha="ayer"),
            "texto",
        ]
        antes = self.Order.search_count([])
        for p in malos:
            r = self.Order.gt_web_quote(p)
            self.assertFalse(r["ok"], p)
            self.assertTrue(r["error"])
        self.assertEqual(self.Order.search_count([]), antes)

    def test_html_del_cliente_se_escapa(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "single", "qty": 1}], mensaje="<script>alert(1)</script>"))
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        cuerpos = " ".join(orden.message_ids.mapped("body"))
        self.assertNotIn("<script>", cuerpos)

    def test_pdf_html(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 2}]))
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        html = self.env["ir.actions.report"]._render_qweb_html("gatherings_cotizacion.report_cotizacion", orden.ids)[0].decode()
        self.assertIn(orden.name, html)
        self.assertIn("Total", html)
        self.assertNotIn("IVA incluido", html)
        self.assertNotIn("incluyen IVA", html)
        self.assertIn("The Cozy", html)

    def test_pdf_muestra_los_precios_como_moneda(self):
        """Odoo guarda los precios con 4 decimales por los costos (odoo/importer): el cliente no debe ver «260.0000»."""
        self.env.ref("product.decimal_price").digits = 4
        orden = self._orden(self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 2}])))
        html = self.env["ir.actions.report"]._render_qweb_html("gatherings_cotizacion.report_cotizacion", orden.ids)[0].decode()
        self.assertEqual(re.findall(r'oe_currency_value">([^<]+)', html), ["260.00", "520.00", "520.00"])   # unitario, importe y total

    def test_texto_de_pago_editable(self):
        self.env.company.gt_pago_texto = "Anticipo del 50 %\nDepósito Banco X, cuenta 123"
        r = self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}]))
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        html = self.env["ir.actions.report"]._render_qweb_html("gatherings_cotizacion.report_cotizacion", orden.ids)[0].decode()
        self.assertIn("Anticipo del 50 %", html)
        self.assertIn("Depósito Banco X", html)
        cuerpo = self.env.ref("gatherings_cotizacion.mail_template_cotizacion")._render_field("body_html", orden.ids)[orden.id]
        self.assertIn("Depósito Banco X", cuerpo)

    def test_limite_por_correo(self):
        for _ in range(5):
            self.assertTrue(self.Order.gt_web_quote(self.pedido([{"id": "single", "qty": 1}]))["ok"])
        r = self.Order.gt_web_quote(self.pedido([{"id": "single", "qty": 1}]))
        self.assertFalse(r["ok"])
        self.assertIn("WhatsApp", r["error"])

    def test_saturacion_global_no_envia_correos(self):
        for i in range(30):
            self.Order.gt_web_quote(self.pedido([{"id": "single", "qty": 1}], correo=f"cliente{i}@example.com"))
        r = self.Order.gt_web_quote(self.pedido([{"id": "single", "qty": 1}], correo="otro@example.com"))
        self.assertEqual(r["estado"], "revision")
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        self.assertIn("Muchas solicitudes", orden.gt_revision)
        self.assertFalse(self.mensajes(orden))

    def test_con_el_usuario_tecnico_de_permisos_minimos(self):
        """El sitio entra con un usuario sin correo y con solo Ventas + contactos (scripts/setup_cotizaciones_shell.py)."""
        grupos = [self.env.ref("sales_team.group_sale_salesman_all_leads").id, self.env.ref("base.group_partner_manager").id]
        usuario = self.env["res.users"].with_context(no_reset_password=True).create(
            {"name": "Web Cotizaciones", "login": "web-test", "groups_id": [(6, 0, grupos)]})
        r = self.Order.with_user(usuario).gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], correo="tecnico@example.com"))
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["estado"], "enviada")

    def _usuario_tecnico(self):
        grupos = [self.env.ref("sales_team.group_sale_salesman_all_leads").id, self.env.ref("base.group_partner_manager").id]
        Usuario = self.env["res.users"].with_context(no_reset_password=True)
        return Usuario.search([("login", "=", "web-test-2")]) or Usuario.create(
            {"name": "Web Cotizaciones 2", "login": "web-test-2", "groups_id": [(6, 0, grupos)]})

    def test_de_noche_lleva_la_fecha_de_guatemala(self):
        """A las 19:30 de Guatemala ya es el día siguiente en UTC. La fecha sale de la zona horaria del usuario técnico (setup_cotizaciones)."""
        usuario = self._usuario_tecnico()
        usuario.tz = "America/Guatemala"
        with freeze_time("2027-01-01 01:30:00"):
            orden = self._orden(self.Order.with_user(usuario).gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], fecha="2027-01-02")))
            reporte = self.env["ir.actions.report"].with_user(usuario).sudo()
            html = reporte._render_qweb_html("gatherings_cotizacion.report_cotizacion", orden.ids)[0].decode()
        self.assertEqual(orden.validity_date, date(2027, 1, 7))
        self.assertIn("31/12/2026", html)
        self.assertNotIn("01/01/2027", html)

    def test_revision_con_el_usuario_tecnico_sin_correo(self):
        """Un pedido a la medida llega a «revisión» aunque el usuario técnico no tenga correo (la actividad le avisa a otro usuario)."""
        r = self.Order.with_user(self._usuario_tecnico()).gt_web_quote(self.pedido([{"id": "tailored", "qty": 1}], correo="rev@example.com"))
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["estado"], "revision")

    def test_falla_del_correo_deja_borrador_aunque_falten_remitentes(self):
        """Sin correo en la compañía no se puede enviar: la cotización queda en borrador y la API responde ok."""
        self.env.company.email = False
        r = self.Order.with_user(self._usuario_tecnico()).gt_web_quote(self.pedido([{"id": "single", "qty": 1}], correo="sin@example.com"))
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["estado"], "revision")
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        self.assertEqual(orden.state, "draft")
        self.assertIn("No se pudo enviar", orden.gt_revision)

    def test_usuario_tecnico_no_queda_de_seguidor(self):
        """Sin correo propio, como seguidor haría fallar cada mensaje del chatter con «Invalid email address»."""
        usuario = self._usuario_tecnico()
        r = self.Order.with_user(usuario).gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], correo="seg@example.com"))
        orden = self.Order.search([("name", "=", r["cotizacion"])])
        for pedido in orden | orden.copy():
            self.assertEqual(pedido.user_id, usuario)
            self.assertNotIn(usuario.partner_id, pedido.message_partner_ids)
        if "crm.lead" in self.env:
            lead = self.env["crm.lead"].search([("name", "ilike", orden.name)])
            self.assertNotIn(usuario.partner_id, lead.message_partner_ids)
        self.assertNotIn(usuario.partner_id, orden.partner_id.message_partner_ids)

    # ---- pedidos que el sitio reintenta porque Odoo no respondía -------------------------------------------------------

    def _hace(self, **tiempo):
        """El momento en que el sitio recibió el pedido, como lo manda el Worker (toISOString)."""
        return (datetime.now(timezone.utc) - timedelta(**tiempo)).isoformat(timespec="milliseconds").replace("+00:00", "Z")

    def _dentro_de(self, dias):
        return (fields.Date.today() + timedelta(days=dias)).isoformat()

    def _orden(self, r):
        return self.Order.search([("name", "=", r["cotizacion"])])

    def test_reintento_con_la_misma_referencia_no_duplica_ni_repite_correos(self):
        sitio = self.Order.with_user(self._usuario_tecnico())
        for items, estado in (([{"id": "cozy", "qty": 1}], "enviada"), ([{"id": "tailored", "qty": 1}], "revision")):
            pedido = self.pedido(items, ref=f"ref-{estado}")
            r = sitio.gt_web_quote(pedido)
            self.assertEqual(r["estado"], estado)
            antes = self.Order.search_count([])
            self.assertEqual(sitio.gt_web_quote({**pedido, "recibido": self._hace(hours=2)}), r)
            self.assertEqual(self.Order.search_count([]), antes)
            self.assertEqual(len(self.mensajes(self._orden(r))), 1)

    def test_la_base_impide_dos_cotizaciones_con_la_misma_referencia(self):
        """Dos intentos a la vez no se ven entre sí: el segundo choca al crear, antes de enviar correos."""
        orden = self._orden(self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], ref="ref-1")))
        with self.assertRaises(IntegrityError), mute_logger("odoo.sql_db"), self.env.cr.savepoint():
            self.Order.create({"partner_id": orden.partner_id.id, "gt_web_ref": "ref-1"})
        self.assertFalse(orden.copy().gt_web_ref)   # duplicar una cotización en Odoo sigue funcionando

    def test_dice_si_el_equipo_no_se_entero_de_una_revision(self):
        """Con el correo de Odoo caído nadie sabría que hay una cotización esperando: el sitio avisa por su cuenta."""
        r = self.Order.gt_web_quote(self.pedido([{"id": "tailored", "qty": 1}]))
        self.assertEqual((r["estado"], r["sin_aviso"]), ("revision", False))
        self.assertFalse(self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}]))["sin_aviso"])
        caido = patch.object(type(self.env["ir.mail_server"]), "connect", side_effect=OSError("servidor de correo caído"))
        for web_id in ("cozy", "tailored"):
            pedido = self.pedido([{"id": web_id, "qty": 1}], ref=f"ref-{web_id}")
            with caido, mute_logger("odoo.addons.gatherings_cotizacion.models.sale_order", "odoo.addons.mail.models.mail_mail"):
                r = self.Order.gt_web_quote(pedido)
            self.assertEqual((r["ok"], r["estado"], r["sin_aviso"]), (True, "revision", True))
            self.assertEqual(self.Order.gt_web_quote(pedido), r)   # el reintento también lo dice
            orden = self._orden(r)
            orden.state = "sent"                                   # hasta que alguien la envía desde Odoo
            self.assertFalse(self.Order.gt_web_quote(pedido)["sin_aviso"])
        self.env.company.email = "hola"                            # mal escrito en Ajustes: Odoo descarta el aviso sin fallar
        with mute_logger("odoo.addons.gatherings_cotizacion.models.sale_order", "odoo.addons.mail.models.mail_mail"):
            self.assertTrue(self.Order.gt_web_quote(self.pedido([{"id": "tailored", "qty": 1}]))["sin_aviso"])

    def test_pedido_que_espero_con_tiempo_se_cotiza_solo(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], ref="ref-1", recibido=self._hace(hours=5)))
        self.assertEqual(r["estado"], "enviada")
        self.assertFalse(self._orden(r).gt_revision)

    def test_pedido_que_espero_y_se_entrega_ya_lo_ve_una_persona(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], fecha=self._dentro_de(1), recibido=self._hace(hours=5)))
        self.assertEqual(r["estado"], "revision")
        orden = self._orden(r)
        self.assertIn("esperó 5 h", orden.gt_revision)
        self.assertIn("Pedido recibido", self.mensajes(orden).body)
        # sin espera, el mismo pedido se cotiza solo como siempre
        r = self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], fecha=self._dentro_de(1)))
        self.assertEqual(r["estado"], "enviada")

    def test_pedido_que_espero_hasta_que_paso_la_fecha_no_se_pierde(self):
        r = self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], fecha=self._dentro_de(-1), recibido=self._hace(days=3)))
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["estado"], "revision")
        orden = self._orden(r)
        self.assertIn("contacta al cliente", orden.gt_revision)
        self.assertTrue(orden.activity_ids)
        self.assertFalse(self.mensajes(orden))   # el cliente no recibe un «pedido recibido» de una entrega que ya pasó

    def test_si_el_horario_de_entrega_ya_empezo_solo_se_entera_el_equipo(self):
        """Odoo vuelve el mismo día de la entrega: un «pedido recibido» le sirve al cliente solo si su horario no ha empezado."""
        usuario = self._usuario_tecnico()
        usuario.tz = "America/Guatemala"
        dia = date.today() + timedelta(days=10)   # en el futuro: así los límites contra abuso no cuentan los pedidos que ya hay en la base
        for horario, hora, correos in (("Durante la mañana", "07:59", 1), ("Durante la mañana", "08:00", 0), ("Durante la tarde", "12:59", 1),
                                       ("Durante la tarde", "13:00", 0), ("Durante la tarde", "19:30", 0), ("", "23:59", 1)):
            with self.subTest(horario=horario, hora=hora), freeze_time(f"{dia} {hora}-06:00"):
                orden = self._orden(self.Order.with_user(usuario).gt_web_quote(self.pedido(
                    [{"id": "cozy", "qty": 1}], correo=f"ana{hora[:2]}@example.com", fecha=dia.isoformat(), horario=horario, recibido=self._hace(hours=18))))
                self.assertEqual((orden.state, len(self.mensajes(orden))), ("draft", correos))
                self.assertIn("contacta al cliente", orden.gt_revision)
                self.assertTrue(orden.activity_ids)

    def test_pedido_sin_fecha_se_cotiza_haya_esperado_o_no(self):
        for recibido in (None, self._hace(hours=18)):
            r = self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], fecha="", recibido=recibido))
            self.assertEqual(r["estado"], "enviada", r)

    def test_fecha_pasada_se_rechaza_si_el_pedido_no_espero(self):
        for recibido in (None, "", "ayer", 5, self._hace(minutes=1), self._hace(hours=-5), "2020-01-01T00:00:00"):
            r = self.Order.gt_web_quote(self.pedido([{"id": "cozy", "qty": 1}], fecha=self._dentro_de(-1), recibido=recibido))
            self.assertFalse(r["ok"], recibido)
            self.assertIn("ya pasó", r["error"])
