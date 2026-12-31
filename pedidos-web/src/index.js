/* Worker «gatherings-pedidos» (cron cada 5 minutos, sin URL pública). Cuida los pedidos del sitio que Odoo no pudo recibir:
     1) pide al sitio que los reintente (POST /api/pendientes: las credenciales de Odoo viven solo allá) y
     2) avisa por correo al equipo de los que siguen esperando o que tiene que atender una persona, con los datos del cliente.
   Enlaces y variables (wrangler.toml): DB (D1), CORREO (send_email), SITIO_URL, REMITENTE.
   Secretos: TAREA_SECRET (el mismo del sitio) y AVISAR_A (correos separados por coma, verificados en Cloudflare). */

const RECORDATORIO_MS = 12 * 36e5;   // mientras un pedido siga en espera, se vuelve a avisar cada 12 horas
const SIN_NOTICIAS_MS = 10 * 60e3;   // en espera sin error anotado: la solicitud se cortó a medias
const BORRAR_MS = 30 * 864e5;        // los datos de un pedido por atender a mano se guardan 30 días, por si el correo se perdió
const MAX_EN_CORREO = 20;

export default {
  async scheduled(evento, env) {
    console.log("pedidos:", await revisar(env));   // sin datos de clientes en los registros
  }
};

async function revisar(env) {
  const ahora = Date.now();
  const [, hay] = await env.DB.batch([
    env.DB.prepare("UPDATE pedidos SET datos = NULL WHERE estado = 'manual' AND datos IS NOT NULL AND creado < ?1").bind(ahora - BORRAR_MS),
    env.DB.prepare("SELECT COUNT(*) AS n FROM pedidos WHERE estado = 'pendiente' OR (estado = 'manual' AND avisado IS NULL)")
  ]);
  if (!hay.results[0].n) return "nada en espera";

  const falla = await reintentar(env);
  const { results: filas } = await env.DB.prepare(
    "SELECT ref, creado, estado, intentos, error, datos FROM pedidos WHERE (estado = 'manual' AND avisado IS NULL) OR " +
    "(estado = 'pendiente' AND (error IS NOT NULL OR creado <= ?1) AND (avisado IS NULL OR avisado <= ?2)) ORDER BY creado LIMIT ?3")
    .bind(ahora - SIN_NOTICIAS_MS, ahora - RECORDATORIO_MS, MAX_EN_CORREO).all();
  if (!filas.length) return `${falla || "reintento hecho"}; sin avisos nuevos`;

  await avisar(env, ...correo(filas, falla));
  // Con el mismo estado: si mientras tanto pasó a «manual», falta avisarlo así.
  await env.DB.batch(filas.map(f => env.DB.prepare("UPDATE pedidos SET avisado = ?2 WHERE ref = ?1 AND estado = ?3").bind(f.ref, ahora, f.estado)));
  return `${falla || "reintento hecho"}; aviso enviado por ${filas.length} pedido(s)`;
}

/* Devuelve "" si el sitio pudo reintentar, o qué falló. */
async function reintentar(env) {
  try {
    const r = await fetch(`${env.SITIO_URL}/api/pendientes`, { method: "POST",
      headers: { authorization: `Bearer ${env.TAREA_SECRET}`, "user-agent": "gatherings-pedidos/1.0" } });
    return r.ok && (await r.json()).ok ? "" : `El reintento automático falló: el sitio respondió HTTP ${r.status}.`;
  } catch (e) {
    return `El reintento automático falló: ${String((e && e.message) || e).slice(0, 200)}`;
  }
}

async function avisar(env, asunto, texto) {
  // Un correo por persona: si una dirección no está verificada, Cloudflare rechaza el mensaje completo.
  const envios = await Promise.allSettled((env.AVISAR_A || "").split(",").map(s => s.trim()).filter(Boolean).map(to =>
    env.CORREO.send({ to, from: { email: env.REMITENTE, name: "Pedidos del sitio" }, subject: asunto, text: texto })));
  envios.filter(e => e.status === "rejected").forEach(e => console.error("aviso no enviado:", String((e.reason && e.reason.message) || e.reason)));
  if (!envios.some(e => e.status === "fulfilled")) throw new Error("no salió ningún aviso: se reintenta en la próxima corrida");
}

/* ---- texto del correo ---- */
const enGuatemala = opciones => new Intl.DateTimeFormat("es-GT", { timeZone: "America/Guatemala", ...opciones });
const MOMENTO = enGuatemala({ dateStyle: "medium", timeStyle: "short" });
const DIA = enGuatemala({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
const limpio = v => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
const dia = f => /^\d{4}-\d{2}-\d{2}$/.test(f) ? DIA.format(new Date(f + "T18:00:00Z")) : limpio(f);

function pedidoEnTexto(f, n) {
  let d = {};
  try { d = JSON.parse(f.datos) || {}; } catch (e) { /* sin datos: se avisa igual, con la referencia */ }
  const digitos = limpio(d.telefono).replace(/\D/g, "");
  return [
    `${n}) ${limpio(d.nombre) || "Sin nombre"}`,
    `   Correo: ${limpio(d.correo) || "-"}`,
    `   Teléfono: ${limpio(d.telefono) || "-"}${digitos.length >= 8 ? ` (https://wa.me/${digitos.length === 8 ? "502" : ""}${digitos})` : ""}`,
    `   Pedido: ${(d.items || []).map(i => `${i.qty} × ${limpio(i.nombre || i.id)}`).join(", ") || "-"}`,
    `   Entrega: ${[dia(d.fecha || ""), limpio(d.horario), limpio(d.dir)].filter(Boolean).join(" · ") || "-"}`,
    d.mensaje && `   Mensaje: ${limpio(d.mensaje)}`,
    d.notas && `   Notas: ${limpio(d.notas)}`,
    `   Recibido: ${MOMENTO.format(new Date(f.creado))} · intentos: ${f.intentos}`,
    `   ${f.estado === "manual" ? "Motivo" : "Último error"}: ${limpio(f.error) || "la solicitud se cortó antes de terminar"}`,
    `   Referencia: ${f.ref}`
  ].filter(Boolean).join("\n");
}

function correo(filas, falla) {
  const espera = filas.filter(f => f.estado === "pendiente"), aMano = filas.filter(f => f.estado === "manual");
  const cuantos = n => n === 1 ? "1 pedido" : `${n} pedidos`;
  const asunto = [espera.length && `${cuantos(espera.length)} del sitio en espera`, aMano.length && `${cuantos(aMano.length)} por atender a mano`].filter(Boolean).join(" y ");
  const partes = falla ? [falla] : [];
  if (espera.length) partes.push(
    "EN ESPERA: Odoo no los ha podido recibir. El cliente ya vio «Recibimos tu pedido» (salvo que se le cortara la conexión). " +
    (falla ? "Contacta al cliente: su cotización no saldrá sola hasta corregir lo de arriba."
      : "Su cotización saldrá sola cuando Odoo vuelva. Revisa que Odoo esté encendido (si la Mac se reinició, espera la clave). Si la entrega es pronto, contacta al cliente."),
    ...espera.map((f, i) => pedidoEnTexto(f, i + 1)));
  if (aMano.length) partes.push(
    "POR ATENDER A MANO: estos pedidos ya no se reintentan; cada uno dice por qué. Contacta al cliente y, si todavía no tiene cotización en Odoo, créala.",
    ...aMano.map((f, i) => pedidoEnTexto(f, i + 1)));
  return [asunto, partes.join("\n\n") + "\n"];
}
