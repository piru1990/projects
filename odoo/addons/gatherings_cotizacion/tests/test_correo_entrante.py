from datetime import timedelta
from unittest.mock import patch

from odoo import fields
from odoo.tests import TransactionCase, tagged

EMPRESA = "hola@gatheringsgt.com"


@tagged("post_install", "-at_install")
class TestCorreoEntrante(TransactionCase):
    """Odoo lee el buzón de hola@ y abre una iniciativa por cada correo nuevo, menos por los que él mismo envió."""

    def setUp(self):
        super().setUp()
        if "crm.lead" not in self.env:
            self.skipTest("CRM no está instalado: el correo entrante no abre iniciativas")
        self.env.company.email = EMPRESA

    def entra(self, correo):
        """Lo que hace Odoo con cada correo nuevo del buzón. Devuelve las iniciativas que abrió."""
        antes = self.env["crm.lead"].with_context(active_test=False).search([])
        self.env["mail.thread"].message_process("crm.lead", correo)
        return self.env["crm.lead"].with_context(active_test=False).search([]) - antes

    def escrito(self, de, message_id):
        return f"From: {de}\nTo: {EMPRESA}\nSubject: Tabla para el sábado\nMessage-Id: {message_id}\n\nHola, quiero una tabla para el sábado."

    def test_lo_que_envia_odoo_no_vuelve_como_cliente_nuevo(self):
        """De punta a punta: los correos de un pedido, tal como salen de Odoo, entran de nuevo por el buzón."""
        pedido = {"nombre": "Ana Pérez", "correo": "ana@example.com", "telefono": "5555-1234", "fecha": (fields.Date.today() + timedelta(days=3)).isoformat()}
        for producto, asunto in (("cozy", "Tu cotización"), ("tailored", "por revisar")):
            salidas = []

            def captura(_servidor, message, *args, **kwargs):
                salidas.append(message)
                return message["Message-Id"]

            with patch.object(type(self.env["ir.mail_server"]), "send_email", captura):
                self.assertTrue(self.env["sale.order"].gt_web_quote({**pedido, "items": [{"id": producto, "qty": 1}]})["ok"])
            copias = [m for m in salidas if EMPRESA in f"{m['To']} {m['Cc']}"]
            self.assertEqual(len(copias), 1)
            self.assertIn(asunto, copias[0]["Subject"])
            self.env["mail.message"].search([("message_id", "=", copias[0]["Message-Id"])]).unlink()   # como queda al borrar los enviados
            self.assertFalse(self.entra(copias[0].as_bytes()), producto)

    def test_reconoce_el_correo_de_la_empresa_aunque_este_escrito_distinto(self):
        self.env.company.email = "Gatherings <Hola@GatheringsGT.com>"
        self.assertFalse(self.entra(self.escrito(f'"Gatherings GT" <{EMPRESA}>', "<1.2-openerp-5-sale.order@odoo>")))

    def test_los_demas_correos_si_abren_iniciativa(self):
        casos = {
            "un cliente": ("Ana <ana@example.com>", "<CAF1@mail.gmail.com>"),
            "una persona desde hola@": (EMPRESA, "<CAF2@mail.gmail.com>"),
            "un proveedor que también usa Odoo": ("ventas@proveedor.example", "<1.2-openerp-7-purchase.order@proveedor>"),
        }
        for quien, (de, message_id) in casos.items():
            self.assertEqual(len(self.entra(self.escrito(de, message_id))), 1, quien)
        self.env.company.email = False   # sin correo en la compañía no hay nada propio que reconocer
        self.assertEqual(len(self.entra(self.escrito("sin remitente", "<3.4-openerp-5-sale.order@odoo>"))), 1)
