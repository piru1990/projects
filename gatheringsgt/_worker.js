/* Cloudflare Pages (modo avanzado). Dos trabajos:
   1) POST /api/cotizar: recibe el pedido del formulario y pide a Odoo (erp.gatheringsgt.com) que cree la cotización y se la
      envíe al cliente (addon odoo/addons/gatherings_cotizacion, método sale.order.gt_web_quote). Variables y secretos en Pages:
        ODOO_URL (https://erp.gatheringsgt.com), ODOO_DB, ODOO_USER, ODOO_API_KEY (secreto),
        CF_ACCESS_CLIENT_ID y CF_ACCESS_CLIENT_SECRET (secreto): Service Token de Cloudflare Access, porque Odoo está detrás de Access,
        TURNSTILE_SECRET (secreto, opcional): si existe, se exige el token de Cloudflare Turnstile,
        DB (base D1 «gatherings-pedidos», opcional) y TAREA_SECRET (secreto): bandeja de pedidos, ver más abajo.
      El navegador solo manda producto y cantidad: los precios y mínimos los pone Odoo.
   2) Vista previa por producto al compartir links.

   WhatsApp y Facebook no ejecutan JavaScript, así que para /?p=<id> y /m/?p=<id> cambiamos aquí las etiquetas
   og:* por las del producto. Cualquier otra ruta se sirve tal cual.
   Mantener PRODUCTS al día con assets/shared.js (nombre, precio, mínimo, unidad, descripción). */

const PRODUCTS = {
  "single": {name: "The Single", price: 150, desc: "Pequeña selección gourmet para disfrutar algo especial en cualquier momento."},
  "cozy": {name: "The Cozy", price: 260, desc: "Perfecta para compartir en pareja o grupo pequeño."},
  "homestyle": {name: "The Homestyle", price: 500, desc: "Hecha para reunir a la familia y los amigos alrededor de una mesa llena de sabores."},
  "gathering": {name: "The Gathering", price: 800, desc: "Abundante, artesanal y pensada para hacer extraordinarios los encuentros especiales."},
  "tailored": {name: "The Tailored", price: null, desc: "Una creación a tu medida, diseñada según tus gustos, tu ocasión y tu estilo."},
  "little-box": {name: "The Little Box", price: 65, min: 5, desc: "Pequeño detalle gourmet, cuidadosamente presentado y listo para disfrutar."},
  "celebration-box": {name: "The Celebration Box", price: 175, min: 5, desc: "Charcutería y vino en una presentación especial para sorprender, regalar y brindar."},
  "mini-dome": {name: "The Mini Dome", price: 30, min: 10, desc: "Una porción individual de charcutería, ideal para eventos, detalles corporativos y regalos especiales."},
  "big-dome": {name: "The Big Dome", price: 50, min: 10, desc: "Una presentación especial de charcutería con una delicada flor de salami, perfecta para eventos, celebraciones y regalos memorables."},
  "glass-dome": {name: "The Glass Dome", price: 75, min: 10, desc: "Una pequeña creación gourmet bajo una elegante cúpula de vidrio."},
  "grazing-table": {name: "The Grazing Table", price: 90, min: 20, unit: "persona", desc: "Una mesa de charcutería diseñada a tu medida, con una selección gourmet para convertir cualquier celebración en un encuentro extraordinario."},
  "experience": {name: "The Experience", price: 150, min: 5, desc: "Una experiencia para crear, compartir y disfrutar. Aprende a armar tu propia tabla de charcutería y celebra alrededor de algo delicioso, hecho por ustedes."},
  "the-goat": {name: "The GOAT", price: 65, desc: "Nuestro famoso dip de queso de cabra con frutos secos. Cremoso, irresistible y, para muchos, el mejor de todos los tiempos. 💙"},
  "the-break": {name: "The Break", price: null, desc: "Una pausa deliciosa para compartir y recargar energías. Meriendas prácticas, ricas y listas para disfrutar, ideales para reuniones, eventos y jornadas de trabajo."}
};

/* ===== Cotizaciones: sitio -> Odoo ===== */
const API_COTIZAR = "/api/cotizar";
const API_PENDIENTES = "/api/pendientes";
const MAX_BODY = 8192;
const CAMPOS_TEXTO = ["nombre", "correo", "telefono", "fecha", "horario", "dir", "mensaje", "notas"];
/* Anticipo mínimo de 12 horas desde el inicio del horario, en hora de Guatemala (UTC-6, sin cambio de hora); igual que en shared.js. */
const ANTICIPO_H = 12, GT_OFFSET_H = 6, SLOTS = { "Durante la mañana": 8, "Durante la tarde": 13 };
const slotOk = (fecha, horario, now = Date.now()) =>
  /^\d{4}-\d{2}-\d{2}$/.test(fecha) && Object.prototype.hasOwnProperty.call(SLOTS, horario) &&
  Date.parse(fecha + "T00:00:00Z") + (SLOTS[horario] + GT_OFFSET_H) * 36e5 - now >= ANTICIPO_H * 36e5;
let odooUid = null;   // se reutiliza mientras viva el aislamiento del Worker

const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});
/* Error que el sitio resuelve abriendo WhatsApp con el pedido: el cliente nunca se queda sin respuesta. */
const fallback = (msg, status = 502) => jsonRes({ ok: false, fallback: true, error: msg }, status);

/* ===== Bandeja de pedidos (D1) =====
   Cada pedido se guarda en DB antes de llamar a Odoo y su contenido se borra en cuanto Odoo confirma. Si Odoo no responde queda
   «pendiente»: el Worker de pedidos-web/ (cada 5 minutos) llama a /api/pendientes para reintentarlo y avisa por correo al equipo.
   `ref` identifica el pedido también en Odoo (sale.order.gt_web_ref, único): reintentar nunca crea dos cotizaciones.
   Sin DB, o si DB falla, todo funciona como antes: Odoo directo y, si no responde, WhatsApp. Tabla: pedidos-web/schema.sql. */
const RESERVA_MS = 3 * 60e3;    // mientras una solicitud trabaja un pedido nadie más lo toma (dos llamadas a Odoo: 56 s como máximo)
const MAX_PENDIENTES = 100;     // freno al abuso: con más en espera no se guardan nuevos y el sitio ofrece WhatsApp
const LOTE = 5;                 // pedidos por corrida
const RENDIRSE_MS = 24 * 36e5;  // a un pedido con más de un día al que Odoo le repite el mismo error lo atiende una persona

const mensaje = (e) => String((e && e.message) || e).slice(0, 300);

async function guardarPedido(env, pedido) {
  if (!env.DB) return false;
  const ahora = Date.now();
  // El nombre del producto va solo para el correo de aviso; Odoo usa id y qty.
  const datos = { ...pedido, items: pedido.items.map(i => ({ ...i, nombre: Object.hasOwn(PRODUCTS, i.id) ? PRODUCTS[i.id].name : i.id })) };
  try {
    const r = await env.DB.prepare(
      "INSERT INTO pedidos (ref, creado, estado, intentos, proximo, datos) SELECT ?1, ?2, 'pendiente', 1, ?3, ?4 " +
      "WHERE (SELECT COUNT(*) FROM pedidos WHERE estado = 'pendiente') < ?5"
    ).bind(pedido.ref, ahora, ahora + RESERVA_MS, JSON.stringify(datos), MAX_PENDIENTES).run();
    return r.meta.changes === 1;
  } catch (e) {
    console.error("pedidos: no se pudo guardar:", mensaje(e));
    return false;
  }
}

/* Anota el resultado de un pedido guardado. Un fallo aquí nunca cambia lo que se le responde al cliente: si no se pudo anotar
   que ya existe, el reintento recibe de Odoo la misma cotización. */
async function anotar(env, sql, ...valores) {
  try {
    await env.DB.prepare(sql).bind(...valores).run();
  } catch (e) {
    console.error("pedidos: no se pudo anotar:", mensaje(e));
  }
}
// «avisado» vuelve a NULL: aunque el equipo ya supiera que el pedido esperaba, tiene que enterarse de que ahora le toca a alguien.
const pedidoAMano = (env, ref, error, cotizacion = null) =>
  anotar(env, "UPDATE pedidos SET estado = 'manual', error = ?2, cotizacion = ?3, avisado = NULL WHERE ref = ?1 AND estado = 'pendiente'", ref, error, cotizacion);
const pedidoCreado = (env, ref, r) => r.sin_aviso
  ? pedidoAMano(env, ref, `Odoo creó ${r.cotizacion} en borrador pero no pudo avisar por correo: revísala y envíala desde Odoo.`, r.cotizacion)
  : anotar(env, "UPDATE pedidos SET estado = 'creado', cotizacion = ?2, datos = NULL, error = NULL WHERE ref = ?1", ref, String(r.cotizacion || ""));
const pedidoEnEspera = (env, ref, error) =>
  anotar(env, "UPDATE pedidos SET proximo = ?2, error = ?3 WHERE ref = ?1 AND estado = 'pendiente'", ref, Date.now(), error);
const olvidarPedido = (env, ref) => anotar(env, "DELETE FROM pedidos WHERE ref = ?1", ref);

async function turnstileOk(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return true;
  if (!token) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
    return !!(await r.json()).success;
  } catch (e) {
    console.error("turnstile", e);
    return false;
  }
}

async function odooRpc(env, service, method, args) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 28000);   // Odoo genera el PDF y envía el correo antes de responder
  try {
    const r = await fetch(`${env.ODOO_URL}/jsonrpc`, {
      method: "POST", signal: ctl.signal,
      headers: {
        "content-type": "application/json",
        "CF-Access-Client-Id": env.CF_ACCESS_CLIENT_ID,
        "CF-Access-Client-Secret": env.CF_ACCESS_CLIENT_SECRET
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "call", params: { service, method, args }, id: 1 })
    });
    if (!r.ok) throw new Error(`Odoo respondió HTTP ${r.status}`);
    const j = await r.json();
    if (j.error) {
      const e = new Error((j.error.data && j.error.data.message) || j.error.message || "error de Odoo");
      e.contestoOdoo = true;   // Odoo está arriba pero no pudo con este pedido: los demás se pueden intentar
      throw e;
    }
    return j.result;
  } finally {
    clearTimeout(timer);
  }
}

/* Pide a Odoo la cotización de un pedido ya validado. Devuelve lo que responde gt_web_quote; lanza un error si Odoo no pudo. */
async function crearEnOdoo(env, pedido) {
  if (!env.ODOO_URL || !env.ODOO_API_KEY || !env.CF_ACCESS_CLIENT_ID || !env.CF_ACCESS_CLIENT_SECRET) {
    const e = new Error("faltan variables de Odoo");
    e.status = 503;
    throw e;
  }
  try {
    if (odooUid == null) {
      try {
        odooUid = await odooRpc(env, "common", "authenticate", [env.ODOO_DB, env.ODOO_USER, env.ODOO_API_KEY, {}]);
      } catch (e) {
        e.contestoOdoo = false;   // sin sesión no pasa ningún pedido
        throw e;
      }
      if (!odooUid) throw new Error("Odoo rechazó el usuario o la llave API");
    }
    const r = await odooRpc(env, "object", "execute_kw", [env.ODOO_DB, odooUid, env.ODOO_API_KEY, "sale.order", "gt_web_quote", [pedido]]);
    if (!r || typeof r !== "object") throw new Error("respuesta inesperada de Odoo");
    return r;
  } catch (e) {
    odooUid = null;   // por si la causa fue la autenticación; se reintenta en la próxima solicitud
    throw e;
  }
}

async function cotizar(request, env) {
  const url = new URL(request.url);
  if (request.method !== "POST") return jsonRes({ ok: false, error: "Método no permitido." }, 405);
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== url.host) return jsonRes({ ok: false, error: "Origen no permitido." }, 403);

  const raw = await request.text();
  if (raw.length > MAX_BODY) return jsonRes({ ok: false, error: "Pedido demasiado grande." }, 413);
  let body;
  try { body = JSON.parse(raw); } catch (e) { return jsonRes({ ok: false, error: "Solicitud inválida." }, 400); }
  if (!body || typeof body !== "object" || !Array.isArray(body.items)) return jsonRes({ ok: false, error: "Solicitud inválida." }, 400);

  if (body.empresa) return jsonRes({ ok: true, estado: "revision", cotizacion: "" });   // campo trampa: un humano no lo llena
  if (!slotOk(String(body.fecha || "").trim(), String(body.horario || "").trim())) {
    return jsonRes({ ok: false, error: "Necesitamos al menos 12 horas de anticipación: elige otra fecha u horario." }, 400);
  }
  if (!(await turnstileOk(env, body.turnstile, request.headers.get("cf-connecting-ip")))) {
    return jsonRes({ ok: false, error: "No pudimos verificar que eres una persona. Recarga la página e inténtalo de nuevo." }, 400);
  }

  const pedido = { ref: crypto.randomUUID(), items: body.items.slice(0, 20).map(i => ({ id: String(i && i.id), qty: Number(i && i.qty) })) };
  CAMPOS_TEXTO.forEach(k => { pedido[k] = typeof body[k] === "string" ? body[k].slice(0, 1000) : ""; });

  const guardado = await guardarPedido(env, pedido);
  try {
    const r = await crearEnOdoo(env, pedido);
    if (!r.ok) {   // el cliente ve el motivo y corrige: no hay nada que reintentar
      if (guardado) await olvidarPedido(env, pedido.ref);
      return jsonRes({ ok: false, error: r.error || "Revisa los datos de tu pedido." }, 400);
    }
    if (guardado) await pedidoCreado(env, pedido.ref, r);
    return jsonRes({ ok: true, estado: r.estado, cotizacion: r.cotizacion });
  } catch (e) {
    console.error("cotizar:", mensaje(e));
    if (!guardado) return fallback("No pudimos generar la cotización automática.", e.status);
    const error = errorDelPedido(pedido);
    if (error) {   // Odoo lo habría rechazado: mejor que lo corrija ahora y no prometerle una cotización
      await olvidarPedido(env, pedido.ref);
      return jsonRes({ ok: false, error }, 400);
    }
    await pedidoEnEspera(env, pedido.ref, mensaje(e));
    return jsonRes({ ok: true, estado: "pendiente", cotizacion: "" });
  }
}

/* Lo mínimo que Odoo exige (_gt_limpiar en el addon), para no dejar en espera un pedido que iba a rechazar. */
function errorDelPedido(p) {
  const digitos = p.telefono.replace(/\D/g, "").length;
  if (p.nombre.trim().length < 2) return "Escribe tu nombre y apellido.";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.correo.trim())) return "Escribe un correo válido para enviarte la cotización.";
  if (p.telefono.trim() && (digitos < 7 || digitos > 15)) return "Revisa tu número de teléfono.";
  if (!p.items.length) return "Agrega al menos un producto a tu pedido.";
  if (p.items.some(i => !Object.hasOwn(PRODUCTS, i.id))) return "Uno de los productos ya no está disponible. Actualiza la página e inténtalo de nuevo.";
  if (p.items.some(i => !(i.qty >= 1 && i.qty <= 999))) return "Revisa las cantidades de tu pedido.";
  return "";
}

/* Compara sin revelar por tiempo cuánto del secreto coincide. */
async function mismoTexto(a, b) {
  const [x, y] = await Promise.all([a, b].map(async t => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))));
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}

/* POST /api/pendientes: reintenta los pedidos en espera. Solo responde al Worker de pedidos-web/ (secreto compartido) y nunca
   devuelve datos de clientes. */
async function pendientes(request, env) {
  if (request.method !== "POST") return jsonRes({ ok: false, error: "Método no permitido." }, 405);
  if (!env.DB || !env.TAREA_SECRET) return jsonRes({ ok: false, error: "No configurado." }, 503);
  if (!(await mismoTexto(request.headers.get("authorization") || "", `Bearer ${env.TAREA_SECRET}`))) return jsonRes({ ok: false, error: "No autorizado." }, 403);

  // Por «proximo», no por antigüedad: el que acaba de fallar pasa al final y no frena a los demás.
  const { results } = await env.DB.prepare(
    "SELECT ref, creado, error, datos FROM pedidos WHERE estado = 'pendiente' AND proximo <= ?1 ORDER BY proximo LIMIT ?2").bind(Date.now(), LOTE).all();
  const hecho = { creados: 0, aMano: 0, enEspera: 0 };
  for (const fila of results) {
    const ahora = Date.now();
    const reserva = await env.DB.prepare(
      "UPDATE pedidos SET proximo = ?2, intentos = intentos + 1 WHERE ref = ?1 AND estado = 'pendiente' AND proximo <= ?3")
      .bind(fila.ref, ahora + RESERVA_MS, ahora).run();
    if (reserva.meta.changes !== 1) continue;   // lo tomó otra corrida
    try {
      const r = await crearEnOdoo(env, { ...JSON.parse(fila.datos), recibido: new Date(fila.creado).toISOString() });
      if (r.ok) {
        await pedidoCreado(env, fila.ref, r);
        hecho.creados++;
      } else {
        await pedidoAMano(env, fila.ref, mensaje(r.error || "Odoo rechazó el pedido"));
        hecho.aMano++;
      }
    } catch (e) {
      console.error("pendientes:", mensaje(e));
      if (e.contestoOdoo && ahora - fila.creado > RENDIRSE_MS && fila.error === mensaje(e)) {
        await pedidoAMano(env, fila.ref, mensaje(e));
        hecho.aMano++;
        continue;
      }
      await pedidoEnEspera(env, fila.ref, mensaje(e));
      hecho.enEspera++;
      if (!e.contestoOdoo) break;   // Odoo no responde: los demás fallarían igual
    }
  }
  return jsonRes({ ok: true, ...hecho });
}

const PAGES = new Set(["/", "/index.html", "/m", "/m/", "/m/index.html"]);

const cleanDesc = (p) => {
  const precio = p.price == null ? "Precio según tu pedido" : `Q${p.price}${p.unit ? " por " + p.unit : p.min ? " c/u" : ""}`;
  const minimo = p.min ? ` · Pedido mínimo: ${p.min} ${p.unit ? p.unit + "s" : "unidades"}` : "";
  return `${precio}${minimo}. ${p.desc ? p.desc + " " : ""}Pedí por WhatsApp.`;
};

const setContent = (value) => ({ element: (el) => el.setAttribute("content", value) });

export default {
  async fetch(request, env) {
    const ruta = new URL(request.url).pathname;
    if (ruta === API_COTIZAR) return cotizar(request, env);
    if (ruta === API_PENDIENTES) return pendientes(request, env);
    const res = await env.ASSETS.fetch(request);
    const url = new URL(request.url);
    const id = url.searchParams.get("p");
    const product = id && Object.prototype.hasOwnProperty.call(PRODUCTS, id) ? PRODUCTS[id] : null;
    const type = res.headers.get("content-type") || "";
    if (request.method !== "GET" || !product || !PAGES.has(url.pathname) || !type.includes("text/html")) return res;

    const title = `${product.name} · Gatherings GT`;
    const desc = cleanDesc(product);
    const image = `${url.origin}/fotos/${id}/card.jpg`;
    const page = `${url.origin}/?p=${id}`;

    return new HTMLRewriter()
      .on("title", { element: (el) => el.setInnerContent(title) })
      .on('meta[name="description"]', setContent(desc))
      .on('meta[property="og:title"]', setContent(title))
      .on('meta[property="og:description"]', setContent(desc))
      .on('meta[property="og:image"]', setContent(image))
      .on("head", {
        element: (el) => el.append(
          `<meta property="og:url" content="${page}">` +
          '<meta property="og:image:width" content="900"><meta property="og:image:height" content="675">' +
          '<meta name="twitter:card" content="summary_large_image">',
          { html: true })
      })
      .transform(res);
  }
};
