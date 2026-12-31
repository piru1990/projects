// Worker de pedidos-web/: reintenta por medio del sitio y avisa por correo de lo que sigue en espera.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../../pedidos-web/src/index.js";
import { d1Local } from "./d1-local.mjs";

const MIN = 60e3, HORA = 60 * MIN;
const DATOS = { nombre: "Ana Pérez", correo: "ana@example.com", telefono: "5555-1234", fecha: "2027-01-02", horario: "Durante la tarde", dir: "Zona 10",
  mensaje: "Feliz\ncumpleaños", notas: "", items: [{ id: "cozy", qty: 2, nombre: "The Cozy" }] };

function montar({ sitio = 200, correo = () => {} } = {}) {
  const e = { DB: d1Local(), enviados: [], llamadas: [], registros: [], TAREA_SECRET: "tarea", SITIO_URL: "https://sitio.example",
    REMITENTE: "pedidos@avisos.example", AVISAR_A: "hola@example.com, equipo@example.com" };
  e.CORREO = { send: async m => { correo(m); e.enviados.push(m); } };
  globalThis.fetch = async (url, init) => {
    e.llamadas.push([url, init.method, init.headers.authorization]);
    if (e.alReintentar) e.alReintentar();
    return new Response(JSON.stringify({ ok: sitio === 200 }), { status: sitio });
  };
  console.log = (...a) => e.registros.push(a.join(" "));
  console.error = (...a) => e.registros.push(a.join(" "));
  e.agregar = (ref, { estado = "pendiente", hace = 5 * MIN, error = "Odoo respondió HTTP 530", avisado = null, datos = DATOS } = {}) =>
    e.DB.prepare("INSERT INTO pedidos (ref, creado, estado, intentos, proximo, avisado, error, datos) VALUES (?1, ?2, ?3, 2, 0, ?4, ?5, ?6)")
      .bind(ref, Date.now() - hace, estado, avisado, error, datos && JSON.stringify(datos)).run();
  e.correr = () => worker.scheduled({}, e);
  return e;
}

test("sin pedidos en espera no llama al sitio ni envía correos", async () => {
  const e = montar();
  await e.agregar("a", { estado: "creado", datos: null, error: null });
  await e.correr();
  assert.deepEqual([e.llamadas.length, e.enviados.length], [0, 0]);
});

test("pide el reintento con el secreto y, si el pedido se creó, no avisa", async () => {
  const e = montar();
  await e.agregar("a");
  e.alReintentar = () => e.DB.sql("UPDATE pedidos SET estado = 'creado', datos = NULL, error = NULL");
  await e.correr();
  assert.deepEqual(e.llamadas, [["https://sitio.example/api/pendientes", "POST", "Bearer tarea"]]);
  assert.equal(e.enviados.length, 0);
});

test("si sigue en espera avisa a cada persona con lo necesario para contactar al cliente", async () => {
  const e = montar();
  await e.agregar("ref-1");
  await e.correr();
  assert.deepEqual(e.enviados.map(m => m.to), ["hola@example.com", "equipo@example.com"]);
  const { subject, text, from } = e.enviados[0];
  assert.equal(subject, "1 pedido del sitio en espera");
  assert.equal(from.email, "pedidos@avisos.example");
  for (const parte of ["Ana Pérez", "ana@example.com", "https://wa.me/50255551234", "2 × The Cozy", "sábado, 2 de enero de 2027 · Durante la tarde · Zona 10", "Feliz cumpleaños", "HTTP 530", "ref-1"]) {
    assert.ok(text.includes(parte), `falta «${parte}» en:\n${text}`);
  }
  assert.doesNotMatch(text, /Notas:|undefined|null/);
});

test("no repite el aviso cada 5 minutos: recuerda a las 12 horas", async () => {
  const e = montar();
  await e.agregar("a");
  await e.correr(); await e.correr();
  assert.equal(e.enviados.length, 2);
  e.DB.sql(`UPDATE pedidos SET avisado = avisado - ${12 * HORA}`);
  await e.correr();
  assert.equal(e.enviados.length, 4);
});

test("un pedido que el sitio está procesando todavía no se avisa; si se cortó a medias, sí", async () => {
  const e = montar();
  await e.agregar("a", { hace: 1 * MIN, error: null });
  await e.correr();
  assert.equal(e.enviados.length, 0);
  e.DB.sql(`UPDATE pedidos SET creado = creado - ${15 * MIN}`);
  await e.correr();
  assert.match(e.enviados[0].text, /se cortó antes de terminar/);
});

test("un pedido por atender a mano se avisa una sola vez y se junta con los que esperan", async () => {
  const e = montar();
  await e.agregar("a"); await e.agregar("b");
  await e.agregar("c", { estado: "manual", error: "Uno de los productos ya no está disponible." });
  await e.correr();
  assert.equal(e.enviados[0].subject, "2 pedidos del sitio en espera y 1 pedido por atender a mano");
  assert.match(e.enviados[0].text, /Motivo: Uno de los productos/);
  e.DB.sql("DELETE FROM pedidos WHERE estado = 'pendiente'");
  await e.correr();
  assert.equal(e.enviados.length, 2);
});

test("si el pedido pasa a manos de una persona mientras sale el aviso «en espera», se vuelve a avisar", async () => {
  const e = montar({ correo: () => e.DB.sql("UPDATE pedidos SET estado = 'manual', avisado = NULL") });
  await e.agregar("a");
  await e.correr();
  assert.equal(e.enviados[0].subject, "1 pedido del sitio en espera");
  await e.correr();
  assert.equal(e.enviados[2].subject, "1 pedido por atender a mano");
});

test("si el sitio no pudo reintentar, el aviso sale igual y empieza por decirlo", async () => {
  const e = montar({ sitio: 403 });
  await e.agregar("a");
  await e.correr();
  assert.match(e.enviados[0].text, /^El reintento automático falló: el sitio respondió HTTP 403\./);
  assert.match(e.enviados[0].text, /no saldrá sola hasta corregir/);
  assert.doesNotMatch(e.enviados[0].text, /saldrá sola cuando Odoo vuelva/);
});

test("si una dirección falla el aviso llega a la otra; si fallan todas, se vuelve a intentar", async () => {
  const e = montar({ correo: m => { if (m.to === "hola@example.com") throw new Error("E_RECIPIENT_PLAN_RESTRICTED"); } });
  await e.agregar("a");
  await e.correr();
  assert.deepEqual(e.enviados.map(m => m.to), ["equipo@example.com"]);
  assert.ok(e.DB.filas()[0].avisado);

  const e2 = montar({ correo: () => { throw new Error("servicio caído"); } });
  await e2.agregar("a");
  await assert.rejects(e2.correr(), /no salió ningún aviso/);
  await assert.rejects(worker.scheduled({}, { ...e2, AVISAR_A: undefined }), /no salió ningún aviso/);
  assert.equal(e2.DB.filas()[0].avisado, null);
});

test("los registros no llevan datos de clientes", async () => {
  const e = montar({ sitio: 500 });
  await e.agregar("a");
  await e.correr();
  assert.ok(e.registros.length);
  assert.doesNotMatch(e.registros.join("\n"), /Ana|ana@|5555|Zona|hola@|allan@/);
});

test("los datos de un pedido por atender a mano se borran a los 30 días", async () => {
  const e = montar();
  await e.agregar("viejo", { estado: "manual", hace: 31 * 24 * HORA, avisado: 1 });
  await e.agregar("nuevo", { estado: "manual", hace: 29 * 24 * HORA, avisado: 1 });
  await e.correr();
  assert.deepEqual(e.DB.filas().map(f => [f.ref, f.datos === null]), [["viejo", true], ["nuevo", false]]);
});
