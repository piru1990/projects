-- Bandeja de pedidos del sitio (base D1 «gatherings-pedidos»). La usan gatheringsgt/_worker.js y pedidos-web/src/index.js.
CREATE TABLE IF NOT EXISTS pedidos (
  ref        TEXT PRIMARY KEY,   -- identificador del pedido; Odoo lo guarda en sale.order.gt_web_ref
  creado     INTEGER NOT NULL,   -- cuándo lo mandó el cliente (milisegundos, UTC)
  estado     TEXT NOT NULL CHECK (estado IN ('pendiente', 'creado', 'manual')),   -- manual: lo atiende una persona
  intentos   INTEGER NOT NULL DEFAULT 0,
  proximo    INTEGER NOT NULL,   -- nadie lo toma antes de este momento
  avisado    INTEGER,            -- último correo de aviso al equipo (NULL: falta avisar)
  cotizacion TEXT,               -- número en Odoo
  error      TEXT,               -- por qué no se pudo la última vez
  datos      TEXT                -- el pedido en JSON (datos del cliente); NULL en cuanto Odoo lo crea
);
CREATE INDEX IF NOT EXISTS pedidos_por_estado ON pedidos (estado, proximo);
