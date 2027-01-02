// Bandeja de pedidos: qué pasa con un pedido del sitio cuando Odoo no responde (gatheringsgt/_worker.js con la base DB).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { d1Local } from "./d1-local.mjs";

const src = readFileSync(new URL("../../gatheringsgt/_worker.js", import.meta.url), "utf8");
const worker = (await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"))).default;
console.error = () => {};   // los errores simulados no ensucian la salida

const MIN = 60e3, HORA = 60 * MIN;
const FECHA = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
const PEDIDO = { nombre: "Ana Pérez", correo: "ana@example.com", telefono: "5555-1234", fecha: FECHA, horario: "Durante la tarde",
  dir: "Zona 10", mensaje: "Feliz cumpleaños", notas: "", items: [{ id: "cozy", qty: 2 }] };
const nuevoEnv = extra => ({ ODOO_URL: "https://erp.example", ODOO_DB: "gatherings", ODOO_USER: "web", ODOO_API_KEY: "key",
  CF_ACCESS_CLIENT_ID: "id", CF_ACCESS_CLIENT_SECRET: "s", TAREA_SECRET: "tarea", DB: d1Local(), ...extra });

const pedir = (env, cambios = {}) => worker.fetch(new Request("https://gatheringsgt.com/api/cotizar", { method: "POST",
  headers: { "content-type": "application/json", origin: "https://gatheringsgt.com" }, body: JSON.stringify({ ...PEDIDO, ...cambios }) }), env);
const reintentar = (env, { secreto = "tarea", method = "POST" } = {}) => worker.fetch(new Request("https://gatheringsgt.com/api/pendientes",
  { method, headers: { authorization: `Bearer ${secreto}` } }), env);

/* Odoo simulado que, como el addon, devuelve la misma cotización si se repite la «ref». */
function odoo({ modo = "bien" } = {}) {
  const o = { modo, cotizaciones: new Map(), recibidos: [], llamadas: 0 };
  globalThis.fetch = async (url, init) => {
    o.llamadas++;
    if (o.modo === "caido") return new Response("error 1033", { status: 530 });
    const { method, args } = JSON.parse(init.body).params;
    const rpc = x => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, ...x }));
    if (method === "authenticate") return rpc({ result: 7 });
    const p = args[5][0];
    o.recibidos.push(p);
    if (o.modo === "error" || o.falla?.(p)) return rpc({ error: { message: "Odoo Server Error", data: { message: "algo falló adentro" } } });
    if (o.modo === "rechaza") return rpc({ result: { ok: false, error: "Ya recibimos varias solicitudes con este correo hoy." } });
    if (!o.cotizaciones.has(p.ref)) o.cotizaciones.set(p.ref, `S${String(o.cotizaciones.size + 13).padStart(5, "0")}`);
    if (o.espera) await o.espera;
    if (o.modo === "respuesta perdida") throw new Error("se cortó la conexión");
    if (o.modo === "sin correo") return rpc({ result: { ok: true, estado: "revision", cotizacion: o.cotizaciones.get(p.ref), total: 520, sin_aviso: true } });
    return rpc({ result: { ok: true, estado: "enviada", cotizacion: o.cotizaciones.get(p.ref), total: 520, sin_aviso: false } });
  };
  return o;
}

test("con Odoo arriba responde igual que siempre y no quedan datos del cliente guardados", async () => {
  const env = nuevoEnv(); odoo();
  const r = await pedir(env);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, estado: "enviada", cotizacion: "S00013" });
  const [f] = env.DB.filas();
  assert.deepEqual([f.estado, f.cotizacion, f.datos, f.error], ["creado", "S00013", null, null]);
});

test("con Odoo caído el pedido queda guardado completo y el cliente ve que se recibió", async () => {
  const env = nuevoEnv(); odoo({ modo: "caido" });
  const r = await pedir(env);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, estado: "pendiente", cotizacion: "" });
  const [f] = env.DB.filas();
  assert.equal(f.estado, "pendiente");
  assert.match(f.error, /HTTP 530/);
  const d = JSON.parse(f.datos);
  assert.deepEqual([d.nombre, d.correo, d.telefono, d.mensaje, d.items], ["Ana Pérez", "ana@example.com", "5555-1234", "Feliz cumpleaños", [{ id: "cozy", qty: 2, nombre: "The Cozy" }]]);
});

test("cuando Odoo vuelve, el reintento crea la cotización una vez, dice cuándo se recibió y borra los datos", async () => {
  const env = nuevoEnv(), o = odoo({ modo: "caido" });
  await pedir(env);
  const antes = env.DB.filas()[0];
  assert.deepEqual(await (await reintentar(env)).json(), { ok: true, creados: 0, aMano: 0, enEspera: 1 });
  o.modo = "bien";
  assert.deepEqual(await (await reintentar(env)).json(), { ok: true, creados: 1, aMano: 0, enEspera: 0 });
  assert.equal(o.recibidos[0].ref, antes.ref);
  assert.equal(o.recibidos[0].recibido, new Date(antes.creado).toISOString());
  const [f] = env.DB.filas();
  assert.deepEqual([f.estado, f.cotizacion, f.datos, f.intentos], ["creado", "S00013", null, 3]);
  await reintentar(env);
  assert.equal(o.recibidos.length, 1, "un pedido creado no se vuelve a mandar");
});

test("si Odoo creó la cotización pero la respuesta se perdió, el reintento no la duplica", async () => {
  const env = nuevoEnv(), o = odoo({ modo: "respuesta perdida" });
  assert.equal((await (await pedir(env)).json()).estado, "pendiente");
  o.modo = "bien";
  await reintentar(env);
  assert.equal(o.cotizaciones.size, 1);
  assert.equal(o.recibidos[0].ref, o.recibidos[1].ref);
  assert.equal(env.DB.filas()[0].cotizacion, "S00013");
});

test("un pedido que se está procesando no lo toma el reintento, y dos reintentos a la vez no lo mandan dos veces", async () => {
  const env = nuevoEnv(), o = odoo();
  let suelta; o.espera = new Promise(r => { suelta = r; });
  const enCurso = pedir(env);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(o.recibidos.length, 1);
  await reintentar(env);
  assert.equal(o.recibidos.length, 1, "la reserva protege la solicitud en curso");
  suelta(); await enCurso;

  const env2 = nuevoEnv(), o2 = odoo({ modo: "caido" }), prepare = env2.DB.prepare;
  await pedir(env2);
  o2.modo = "bien";
  // El peor caso: las dos corridas leen el pedido antes de que alguna lo reserve.
  let leyeron = 0, sigan; const ambas = new Promise(r => { sigan = r; });
  env2.DB.prepare = sql => !/^SELECT ref/.test(sql) ? prepare(sql) : { bind: (...v) => ({ all: async () => {
    const r = await prepare(sql).bind(...v).all();
    if (++leyeron === 2) sigan();
    await ambas;
    return r;
  } }) };
  await Promise.all([reintentar(env2), reintentar(env2)]);
  assert.deepEqual([leyeron, o2.recibidos.length], [2, 1]);
});

test("si la solicitud se cortó a medias, el pedido se retoma cuando vence la reserva", async () => {
  const env = nuevoEnv(), o = odoo();
  await pedir(env);
  env.DB.sql(`UPDATE pedidos SET estado = 'pendiente', datos = '${JSON.stringify(PEDIDO)}', proximo = ${Date.now() + MIN}`);
  o.recibidos.length = 0;
  await reintentar(env);
  assert.equal(o.recibidos.length, 0);
  env.DB.sql(`UPDATE pedidos SET proximo = ${Date.now() - 1}`);
  await reintentar(env);
  assert.equal(o.recibidos.length, 1);
});

test("lo que Odoo rechaza en el momento lo corrige el cliente: no se guarda", async () => {
  const env = nuevoEnv(); odoo({ modo: "rechaza" });
  const r = await pedir(env);
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /varias solicitudes/);
  assert.equal(env.DB.filas().length, 0);
});

test("lo que Odoo rechaza al reintentar queda para atenderlo a mano, con sus datos, y se vuelve a avisar", async () => {
  const env = nuevoEnv(), o = odoo({ modo: "caido" });
  await pedir(env);
  env.DB.sql("UPDATE pedidos SET avisado = 1");   // el equipo ya sabía que estaba en espera
  o.modo = "rechaza";
  await reintentar(env);
  const [f] = env.DB.filas();
  assert.deepEqual([f.estado, f.avisado], ["manual", null]);
  assert.match(f.error, /varias solicitudes/);
  assert.ok(f.datos);
});

test("si Odoo creó la cotización pero su correo no funciona, el pedido queda para avisarlo desde el sitio", async () => {
  const env = nuevoEnv(); odoo({ modo: "sin correo" });
  assert.deepEqual(await (await pedir(env)).json(), { ok: true, estado: "revision", cotizacion: "S00013" });
  const [f] = env.DB.filas();
  assert.deepEqual([f.estado, f.cotizacion, f.avisado], ["manual", "S00013", null]);
  assert.match(f.error, /S00013 en borrador/);
  assert.ok(f.datos);
});

test("con Odoo caído no se promete una cotización a un pedido que Odoo rechazaría", async () => {
  const env = nuevoEnv(); odoo({ modo: "caido" });
  const malos = { nombre: "A", correo: "no-es-correo", telefono: "12", items: [] };
  for (const [k, v] of Object.entries(malos)) {
    const r = await pedir(env, { [k]: v });
    assert.equal(r.status, 400, k);
    assert.ok((await r.json()).error, k);
  }
  for (const items of [[{ id: "no-existe", qty: 1 }], [{ id: "cozy", qty: 0 }], [{ id: "cozy", qty: "x" }], [{ id: "constructor", qty: 1 }], [null]]) {
    assert.equal((await pedir(env, { items })).status, 400, JSON.stringify(items));
  }
  assert.equal(env.DB.filas().length, 0);
});

test("los pedidos que hacen fallar a Odoo no frenan a los demás y al cabo de un día quedan para atenderlos a mano", async () => {
  const env = nuevoEnv(), o = odoo({ modo: "caido" });
  for (let i = 0; i < 5; i++) await pedir(env, { nombre: "Pedido Malo" });   // llenan una corrida completa
  env.DB.sql(`UPDATE pedidos SET creado = creado - ${HORA}, proximo = proximo - ${HORA}`);
  await pedir(env, { nombre: "Pedido Bueno" });
  o.modo = "bien"; o.falla = p => p.nombre === "Pedido Malo";
  assert.deepEqual(await (await reintentar(env)).json(), { ok: true, creados: 0, aMano: 0, enEspera: 5 });
  assert.deepEqual(await (await reintentar(env)).json(), { ok: true, creados: 1, aMano: 0, enEspera: 4 });
  env.DB.sql(`UPDATE pedidos SET creado = creado - ${24 * HORA} WHERE estado = 'pendiente'`);
  assert.deepEqual(await (await reintentar(env)).json(), { ok: true, creados: 0, aMano: 5, enEspera: 0 });
});

test("después de una caída larga, un error pasajero de Odoo al volver no saca el pedido de la fila", async () => {
  const env = nuevoEnv(), o = odoo({ modo: "caido" });
  await pedir(env);
  env.DB.sql(`UPDATE pedidos SET creado = creado - ${48 * HORA}`);
  o.modo = "error";
  assert.deepEqual(await (await reintentar(env)).json(), { ok: true, creados: 0, aMano: 0, enEspera: 1 });
  o.modo = "bien";
  assert.deepEqual(await (await reintentar(env)).json(), { ok: true, creados: 1, aMano: 0, enEspera: 0 });
});

test("con Odoo caído el reintento prueba con uno solo y nunca se rinde", async () => {
  const env = nuevoEnv(), o = odoo({ modo: "caido" });
  for (let i = 0; i < 3; i++) await pedir(env);
  env.DB.sql(`UPDATE pedidos SET creado = creado - ${10 * 24 * HORA}`);
  o.llamadas = 0;
  await reintentar(env);
  assert.equal(o.llamadas, 1);
  assert.equal(env.DB.filas("estado = 'pendiente'").length, 3);
});

test("si la base falla o no está, todo funciona como antes", async () => {
  const rota = { prepare: () => { throw new Error("D1 no disponible"); } };
  for (const DB of [rota, undefined]) {
    const env = nuevoEnv({ DB }), o = odoo();
    assert.deepEqual(await (await pedir(env)).json(), { ok: true, estado: "enviada", cotizacion: "S00013" });
    o.modo = "caido";
    const r = await pedir(env);
    assert.equal(r.status, 502);
    assert.equal((await r.json()).fallback, true);
  }
});

test("si no se pudo anotar el resultado, el cliente recibe su respuesta y el reintento lo cierra sin duplicar", async () => {
  const env = nuevoEnv(), o = odoo(), prepare = env.DB.prepare;
  env.DB.prepare = sql => { if (/estado = 'creado'/.test(sql)) throw new Error("D1 se cayó a medias"); return prepare(sql); };
  assert.equal((await (await pedir(env)).json()).cotizacion, "S00013");
  env.DB.prepare = prepare;
  env.DB.sql(`UPDATE pedidos SET proximo = 0`);
  await reintentar(env);
  assert.equal(o.cotizaciones.size, 1);
  assert.equal(env.DB.filas()[0].estado, "creado");
});

test("con demasiados pedidos en espera deja de guardar y ofrece WhatsApp", async () => {
  const env = nuevoEnv(); odoo({ modo: "caido" });
  env.DB.sql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100) INSERT INTO pedidos (ref, creado, estado, proximo) SELECT 'r' || i, 0, 'pendiente', 9e15 FROM n");
  const r = await pedir(env);
  assert.equal(r.status, 502);
  assert.equal((await r.json()).fallback, true);
  assert.equal(env.DB.filas().length, 100);
});

test("el navegador no puede elegir la referencia ni la hora de recibido", async () => {
  const env = nuevoEnv(), o = odoo();
  await pedir(env, { ref: "elegida", recibido: "2020-01-01T00:00:00Z" });
  assert.match(o.recibidos[0].ref, /^[0-9a-f-]{36}$/);
  assert.equal(o.recibidos[0].recibido, undefined);
});

test("/api/pendientes solo atiende al Worker y nunca devuelve datos de clientes", async () => {
  const env = nuevoEnv(), o = odoo({ modo: "caido" });
  await pedir(env);
  o.llamadas = 0;
  assert.equal((await reintentar(env, { secreto: "otra" })).status, 403);
  assert.equal((await reintentar(env, { secreto: "" })).status, 403);
  assert.equal((await reintentar(env, { method: "GET" })).status, 405);
  assert.equal((await reintentar({ ...env, TAREA_SECRET: "" }, { secreto: "" })).status, 503);
  assert.equal((await reintentar({ ...env, DB: undefined })).status, 503);
  assert.equal(o.llamadas, 0);
  assert.doesNotMatch(await (await reintentar(env)).text(), /ana|5555/i);
});
