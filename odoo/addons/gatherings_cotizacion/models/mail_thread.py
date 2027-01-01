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

    # El vendedor de los pedidos e iniciativas del sitio es el usuario técnico, que no tiene correo. Si recibiera los mensajes que se le escriben al
    # cliente, cada uno quedaría con un sobre rojo, como si no hubiera salido. Por eso Odoo no lo mete en ellos:

    def _gt_no_le_llega(self, contacto):
        """Un usuario que recibe los avisos por correo y no tiene. A quien los recibe en la bandeja de Odoo no le hace falta."""
        return not contacto.email and "email" in contacto.user_ids.mapped("notification_type")

    def _message_add_suggested_recipient(self, result, partner=None, email=None, lang=None, reason=""):
        """No lo sugiere como destinatario (lo dejaba ya marcado)."""
        if partner and self._gt_no_le_llega(partner):
            return result
        return super()._message_add_suggested_recipient(result, partner=partner, email=email, lang=lang, reason=reason)

    def _message_auto_subscribe_followers(self, updated_values, default_subtype_ids):
        """No lo pone a seguir el registro, por ejemplo al duplicar un pedido del sitio o al cotizar desde su iniciativa."""
        seguidores = super()._message_auto_subscribe_followers(updated_values, default_subtype_ids)
        return [s for s in seguidores if not self._gt_no_le_llega(self.env["res.partner"].sudo().browse(s[0]))]
