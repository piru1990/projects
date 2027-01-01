import logging

from odoo import api, models, tools

_logger = logging.getLogger(__name__)


class MailThread(models.AbstractModel):
    _inherit = "mail.thread"

    @api.model
    def message_route(self, message, message_dict, model=None, thread_id=None, custom_values=None):
        """Odoo lee el buzón de hola@ y abre una iniciativa por cada correo nuevo. Ahí llegan también las copias de lo que él mismo envía
        (cotizaciones, avisos de revisión, resúmenes): esas no son de un cliente y no se registran."""
        if self._gt_lo_envio_odoo(message_dict):
            _logger.info("Correo %s: es copia de uno que envió Odoo, no abre una iniciativa", message_dict["message_id"])
            return []
        return super().message_route(message, message_dict, model, thread_id, custom_values)

    @api.model
    def _gt_lo_envio_odoo(self, message_dict):
        """Sale del correo de la compañía y su Message-Id lo generó Odoo («-openerp-»). Se piden las dos cosas: lo que una persona escribe
        desde hola@, y lo que manda un proveedor que también usa Odoo, sigue entrando."""
        propios = {tools.email_normalize(c.email) for c in self.env["res.company"].sudo().search([])} - {False}
        return "-openerp-" in message_dict["message_id"] and tools.email_normalize(message_dict["email_from"]) in propios
