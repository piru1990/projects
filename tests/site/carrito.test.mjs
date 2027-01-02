// node --test tests/site/*.test.mjs   (Node 22+). Carrito del sitio: carga el assets/shared.js real sin navegador y pasa el pedido por el _worker.js real con Odoo simulado.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const leer = ruta => readFileSync(new URL("../../" + ruta, import.meta.url), "utf8");
const js = leer("gatheringsgt/assets/shared.js");
const paginas = { "index.html": leer("gatheringsgt/index.html"), "m/index.html": leer("gatheringsgt/m/index.html") };
const worker = (await import("data:text/javascript;base64," + Buffer.from(leer("gatheringsgt/_worker.js")).toString("base64"))).default;

/* Catálogo de prueba: cambiar de verdad un precio, un mínimo, los sugeridos o los productos no debe impedir que el sitio se publique (los workflows
   corren estas pruebas antes). Con {real: true} se usan los productos del sitio. */
const CATALOGO = [
  { id: "single", name: "The Single", desc: "Tabla.", price: 150 }, { id: "cozy", name: "The Cozy", desc: "Tabla.", price: 260 }, { id: "homestyle", name: "The Homestyle", desc: "Tabla.", price: 500 },
  { id: "tailored", name: "The Tailored", desc: "A tu medida.", price: null, rev: true }, { id: "mini-dome", name: "The Mini Dome", desc: "Domo.", price: 30, min: 10 }, { id: "big-dome", name: "The Big Dome", desc: "Domo.", price: 50, min: 10 },
  { id: "grazing-table", name: "The Grazing Table", desc: "Mesa.", price: 90, min: 20, unit: "persona", rev: true }, { id: "the-goat", name: "The GOAT", desc: "Dip.", price: 65 }
];
const FECHA = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);

/* El script con su estado, sin init() ni pantalla: lo que dibuja o avisa se anota aquí. elements: los campos del regalo en el formulario. */
function cargar({ respuesta, real } = {}) {
  const visto = { avisos: [], dicho: [], enviado: [] };
  const campo = () => ({ value: "", checked: false, focus() {} });
  const elements = { regalo: campo(), para: campo(), de: campo(), mensaje: campo(), correo: campo() };
  const document = {
    documentElement: { dataset: {} }, getElementById: () => null, querySelectorAll: () => [],
    querySelector: () => ({ elements, scrollIntoView() {} })
  };
  const codigo = js.replace(/\ninit\(\);\s*$/, "\n");
  assert.notEqual(codigo, js, "shared.js debe terminar en init();");
  const s = new Function("document", "localStorage", "window", "fetch", "visto", "catalogo", codigo + `
    if (catalogo){ PRODUCTS.splice(0, PRODUCTS.length, ...catalogo); SUGERIDOS.splice(0, SUGERIDOS.length, "the-goat", "single", "cozy"); }
    render = saveDraft = () => {};
    toast = m => { visto.avisos.push(m); };
    say = (texto, clase, enlace) => { visto.dicho.push({ texto, clase, enlace }); };
    tsToken = "token";
    return { PRODUCTS, SUGERIDOS, ENVIO_NOTA, MAX_TXT, cart, notas, luego, prod, put, change, typed, later, clearCart, cartFromParam, cartToParam, lines, totTxt, textos, waText, cartBody, revNames, quote };`)(
    document, { getItem: () => null, setItem() {} }, {}, async (url, init) => { visto.enviado.push(JSON.parse(init.body)); return Response.json(respuesta || { ok: true, estado: "enviada" }); }, visto, real ? null : CATALOGO);
  return { ...s, ...visto, elements };
}
function formulario(campos = {}) {
  const f = new FormData();
  Object.entries({ nombre: "Ana Pérez", correo: "ana@example.com", telefono: "55551234", fecha: FECHA, horario: "Durante la tarde", dir: "Zona 10", mensaje: "", notas: "", ...campos }).forEach(([k, v]) => f.set(k, v));
  return f;
}

test("«+» desde 0 salta al mínimo y «−» en el mínimo quita el producto", () => {
  const s = cargar();
  s.change("mini-dome", 1); assert.equal(s.cart["mini-dome"], 10);
  s.change("mini-dome", 1); assert.equal(s.cart["mini-dome"], 11);
  s.change("mini-dome", -1); s.change("mini-dome", -1); assert.deepEqual(s.cart, {});
  s.change("cozy", 1); assert.deepEqual(s.cart, { cozy: 1 });
  s.change("cozy", -1); assert.deepEqual(s.cart, {});
});

test("cantidad escrita a mano: se ajusta al mínimo y al tope, con aviso; vacía, 0 o letras dejan la que había", () => {
  const s = cargar();
  s.change("mini-dome", 1);
  s.typed("mini-dome", "61"); assert.equal(s.cart["mini-dome"], 61);
  for (const v of ["", "0", "abc", "-5"]) { s.typed("mini-dome", v); assert.equal(s.cart["mini-dome"], 61, v); }
  assert.deepEqual(s.avisos, []);
  s.typed("mini-dome", "3"); assert.equal(s.cart["mini-dome"], 10);
  s.typed("mini-dome", "3000000000"); assert.equal(s.cart["mini-dome"], 99);
  assert.deepEqual(s.avisos, ["El pedido mínimo es de 10 unidades.", "Para más de 99 unidades, escríbenos por WhatsApp."]);
  s.change("mini-dome", 1); assert.equal(s.cart["mini-dome"], 99);
  s.typed("grazing-table", "150"); assert.equal(s.cart["grazing-table"], 150);   // lo que revisa Andrea admite hasta 999
  s.typed("grazing-table", "1500"); assert.equal(s.cart["grazing-table"], 999);
  assert.equal(s.avisos.at(-1), "Para más de 999 personas, escríbenos por WhatsApp.");
});

test("el link del pedido va y vuelve igual, y descarta lo que no existe", () => {
  const s = cargar();
  assert.deepEqual(s.cartFromParam("cozy.2,mini-dome.3,no-existe.4,single,single.x,grazing-table.150,big-dome.1e999"), { cozy: 2, "mini-dome": 10, "grazing-table": 150, "big-dome": 99 });
  assert.deepEqual(s.cartFromParam(null), {});
  s.put("cozy", 2); s.put("grazing-table", 150);
  assert.equal(s.cartToParam(), "cozy.2,grazing-table.150");
  assert.deepEqual(s.cartFromParam(s.cartToParam()), s.cart);
});

test("guardar para después: un producto está en el carrito o guardado, nunca en los dos, y su nota lo sigue", () => {
  const s = cargar();
  s.put("cozy", 3); s.notas.cozy = "sin nueces";
  s.later("cozy");
  assert.deepEqual([s.cart, s.luego], [{}, { cozy: 3 }]);
  s.change("cozy", -1);   // «−» en 0 no toca lo guardado
  assert.deepEqual(s.luego, { cozy: 3 });
  assert.equal(s.textos(formulario(), s.lines()).notas, "");   // lo guardado no viaja en el pedido
  s.put("cozy", s.luego.cozy);
  assert.deepEqual([s.cart, s.luego, s.notas], [{ cozy: 3 }, {}, { cozy: "sin nueces" }]);
  s.later("cozy"); s.put("cozy", 0);
  assert.deepEqual([s.cart, s.luego], [{}, {}]);
});

test("totales: suma lo que tiene precio y dice si algo queda por confirmar", () => {
  const s = cargar(), tot = o => { Object.keys(s.cart).forEach(k => delete s.cart[k]); Object.assign(s.cart, o); return s.totTxt(s.lines()); };
  assert.equal(tot({ cozy: 2, single: 1 }), "Q670");
  assert.equal(tot({ cozy: 2, tailored: 1 }), "Q520 + por confirmar");
  assert.equal(tot({ tailored: 1 }), "por confirmar");
});

test("lo que recibe el equipo: regalo en «mensaje» y notas por producto en «notas», en un renglón", () => {
  const s = cargar();
  s.put("cozy", 2); s.put("single", 1);
  const t = campos => s.textos(formulario(campos), s.lines());
  assert.deepEqual(t({ mensaje: "  Feliz día ", notas: "12 personas" }), { mensaje: "Feliz día", notas: "12 personas" });   // sin regalo ni notas por producto, como siempre
  assert.deepEqual(t({ para: "María", de: "Juan" }), { mensaje: "", notas: "" });   // casilla sin marcar: para y de no se envían
  s.notas.cozy = " una sin nueces "; s.notas.homestyle = "no va en el pedido";
  assert.deepEqual(t({ regalo: "si", para: "María López", de: "Juan", mensaje: "Feliz cumpleaños, mamá.\r\nTe queremos", notas: "Alérgica al maní\n\n12 personas" }), {
    mensaje: "REGALO · Para: María López · De parte de: Juan · Tarjeta: Feliz cumpleaños, mamá. / Te queremos",
    notas: "Alérgica al maní / 12 personas · «The Cozy»: una sin nueces"
  });
  assert.equal(t({ regalo: "si" }).mensaje, "REGALO · Para: sin indicar · De parte de: sin indicar · Tarjeta: sin mensaje");
});

test("WhatsApp lleva lo mismo, con sus renglones", () => {
  const s = cargar();
  s.put("cozy", 2); s.put("tailored", 1); s.put("grazing-table", 150); s.notas.cozy = "una sin nueces";
  const f = formulario({ regalo: "si", para: "María", de: "Juan", mensaje: "Feliz cumpleaños", notas: "Alérgica al maní" });
  assert.equal(s.waText(f, s.lines()), `Hola Gatherings, quiero hacer un pedido:
• 2 × The Cozy (Q520)
   Nota: una sin nueces
• 1 × The Tailored (precio por confirmar)
• 150 personas × The Grazing Table (Q13,500)
Subtotal: Q14,020 + por confirmar
${s.ENVIO_NOTA}

Nombre: Ana Pérez
Fecha: ${FECHA}
Horario de entrega: Durante la tarde
Dirección: Zona 10
Es un regalo
Para: María
De parte de: Juan
Mensaje de la tarjeta: Feliz cumpleaños
Notas: Alérgica al maní`);
  assert.match(s.waText(formulario({ mensaje: "Hola" }), s.lines()), /\nDirección: Zona 10\nMensaje personalizado: Hola\nNotas: -$/);
  assert.match(s.waText(formulario(), []), /• \(sin productos: quiero cotizar\)\n\nNombre/);
});

test("un texto de más de 1,000 letras no se envía por correo: se avisa y se ofrece el chat con todo", async () => {
  const s = cargar();
  s.put("cozy", 1); s.notas.cozy = "sin nueces";
  const cola = " · «The Cozy»: sin nueces".length;
  await s.quote(formulario({ notas: "x".repeat(1000 - cola) }), s.lines());
  assert.equal(s.enviado.length, 1);
  assert.equal(s.enviado[0].notas.length, 1000);

  s.put("cozy", 1); s.notas.cozy = "sin nueces";
  await s.quote(formulario({ notas: "x".repeat(1001 - cola) }), s.lines());
  assert.equal(s.enviado.length, 1, "no debe llamar al servidor");
  const { texto, clase, enlace } = s.dicho.at(-1);
  assert.equal(texto, "Las notas, con las de cada producto, tienen 1,001 letras y por correo caben 1,000. Acorta el texto o envía tu pedido completo por chat:");
  assert.equal(clase, "err");
  assert.match(decodeURIComponent(enlace), /Nota: sin nueces[\s\S]*Notas: x{976}$/);
  assert.deepEqual(s.cart, { cozy: 1 }, "no se borra nada");
  s.notas.cozy = "";   // el aviso nombra solo lo que la persona escribió
  for (const [campos, dice] of [[{ dir: "x".repeat(1001) }, "La dirección tiene 1,001"], [{ mensaje: "x".repeat(1001) }, "El mensaje tiene 1,001"], [{ notas: "x".repeat(1001) }, "Las notas tienen 1,001"],
    [{ regalo: "si", mensaje: "x".repeat(960) }, "El mensaje, con los datos del regalo, tiene 1,0"]]) {
    await s.quote(formulario(campos), s.lines());
    assert.ok(s.dicho.at(-1).texto.startsWith(dice), s.dicho.at(-1).texto);
  }
  assert.equal(s.enviado.length, 1);
});

test("el pedido completo llega íntegro a Odoo por el Worker real", async () => {
  const s = cargar({ real: true });
  s.PRODUCTS.forEach((p, i) => { s.put(p.id, p.min || 1); if (i < 10) s.notas[p.id] = "nota de «prueba» & <b>" + p.id; });   // 10 notas: con más productos pasarían de 1,000 letras
  const L = s.lines();
  await s.quote(formulario({ regalo: "si", para: "María", de: "Juan", mensaje: "Te quiero", dir: "z".repeat(1000), notas: "Alérgica al maní" }), L);
  const pedido = { ...s.enviado[0], turnstile: "t".repeat(2048) };
  assert.equal(L.length, s.PRODUCTS.length);
  assert.ok(JSON.stringify(pedido).length < 8192, "el Worker rechaza pedidos de más de 8,192 caracteres");

  const llamadas = [], antes = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const { method, args } = JSON.parse(init.body).params; llamadas.push(args);
    return Response.json({ jsonrpc: "2.0", id: 1, result: method === "authenticate" ? 7 : { ok: true, estado: "revision", cotizacion: "S1" } });
  };
  try {
    const res = await worker.fetch(new Request("https://gatheringsgt.com/api/cotizar", { method: "POST", headers: { "content-type": "application/json", origin: "https://gatheringsgt.com" }, body: JSON.stringify(pedido) }),
      { ODOO_URL: "https://erp.example", ODOO_DB: "gatherings", ODOO_USER: "web", ODOO_API_KEY: "key", CF_ACCESS_CLIENT_ID: "id.access", CF_ACCESS_CLIENT_SECRET: "secret" });
    assert.equal(res.status, 200);
  } finally { globalThis.fetch = antes; }
  const recibido = llamadas.at(-1)[5][0];
  assert.deepEqual(recibido.items, L.map(x => ({ id: x.p.id, qty: x.n })));
  assert.equal(recibido.mensaje, "REGALO · Para: María · De parte de: Juan · Tarjeta: Te quiero");
  assert.equal(recibido.notas, ["Alérgica al maní", ...L.slice(0, 10).map(x => `«${x.p.name}»: nota de «prueba» & <b>${x.p.id}`)].join(" · "));
});

test("después de cotizar se borra lo enviado y el regalo; lo agregado mientras tanto y lo guardado se quedan", async () => {
  const s = cargar();
  s.put("cozy", 1); s.put("single", 1); s.later("single"); Object.assign(s.notas, { cozy: "sin nueces", single: "para otro día", homestyle: "de un producto que ya se quitó" });
  Object.assign(s.elements.regalo, { checked: true }); s.elements.para.value = "María"; s.elements.de.value = "Juan"; s.elements.mensaje.value = "Te quiero";
  const envio = s.quote(formulario({ regalo: "si" }), s.lines());
  s.put("the-goat", 2);
  await envio;
  assert.deepEqual([s.cart, s.luego, s.notas], [{ "the-goat": 2 }, { single: 1 }, { single: "para otro día" }]);
  assert.deepEqual([s.elements.regalo.checked, s.elements.para.value, s.elements.de.value, s.elements.mensaje.value], [false, "", "", ""]);
});

test("si la cantidad o la nota cambian mientras se envía, ese producto se queda en el carrito: no se pierde sin avisar", async () => {
  const s = cargar();
  s.put("single", 1); s.put("cozy", 1); s.put("homestyle", 1); s.put("the-goat", 2); s.notas.single = "igual"; s.notas["the-goat"] = "nota";
  const envio = s.quote(formulario(), s.lines());
  s.put("the-goat", 3); s.notas.cozy = "ALERGIA: sin nueces";
  await envio;
  assert.deepEqual(s.enviado[0].items, [{ id: "single", qty: 1 }, { id: "cozy", qty: 1 }, { id: "homestyle", qty: 1 }, { id: "the-goat", qty: 2 }]);
  assert.deepEqual([s.cart, s.notas], [{ cozy: 1, "the-goat": 3 }, { cozy: "ALERGIA: sin nueces", "the-goat": "nota" }]);
});

test("si la cotización falla no se borra nada", async () => {
  const s = cargar({ respuesta: { ok: false, fallback: true } });
  s.put("cozy", 1); s.notas.cozy = "sin nueces"; s.elements.para.value = "María";
  await s.quote(formulario(), s.lines());
  assert.deepEqual([s.cart, s.notas, s.elements.para.value], [{ cozy: 1 }, { cozy: "sin nueces" }, "María"]);
  assert.match(decodeURIComponent(s.dicho.at(-1).enlace), /Nota: sin nueces/);
});

test("«Vaciar carrito» conserva el mensaje personalizado si no es un regalo", () => {
  const s = cargar();
  s.put("cozy", 1); s.elements.mensaje.value = "Feliz aniversario";
  s.clearCart(["cozy"], true);
  assert.deepEqual([s.cart, s.elements.mensaje.value], [{}, "Feliz aniversario"]);
  s.elements.regalo.checked = true;
  s.clearCart([], true);
  assert.equal(s.elements.mensaje.value, "");
});

test("sugerencias: las dos primeras que no estén en el carrito ni guardadas, y solo productos que se agregan de uno en uno", () => {
  const real = cargar({ real: true });
  for (const id of real.SUGERIDOS) {
    const p = real.prod(id);
    assert.ok(p, `«${id}» no existe`);
    assert.ok(p.price && !p.min && !p.rev, `«${id}»: con mínimo agregaría varios de un toque; sin precio o con revisión, cambiaría todo el pedido`);
  }
  const s = cargar(), sugeridos = () => [...s.cartBody(s.lines(), s.lines(s.luego)).matchAll(/btn-line2" data-chg="([^"]+)"/g)].map(m => m[1]);
  s.put("homestyle", 1); assert.deepEqual(sugeridos(), ["the-goat", "single"]);
  s.put("the-goat", 1); assert.deepEqual(sugeridos(), ["single", "cozy"]);
  s.put("single", 1); s.later("single"); assert.deepEqual(sugeridos(), ["cozy"]);
});

test("el carrito escapa lo que escribe el cliente y avisa si algo se cotiza a mano", () => {
  const s = cargar();
  s.put("cozy", 1); s.notas.cozy = `"><img src=x onerror=alert(1)>`;
  const html = s.cartBody(s.lines(), []);
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes(`value="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"`));
  assert.ok(!html.includes("se cotiza a la medida"));
  s.put("grazing-table", 20);
  assert.match(s.cartBody(s.lines(), []), /Tu pedido incluye The Grazing Table, que se cotiza a la medida/);
  assert.match(s.cartBody([], []), /Tu carrito está vacío/);
});

test("la nota de envío es la misma que Odoo pone en la cotización", () => {
  const nota = leer("odoo/addons/gatherings_cotizacion/catalogo.py").match(/^ENVIO_NOTA = "(.*)"$/m);
  assert.equal(cargar().ENVIO_NOTA, nota && nota[1]);
});

test("las dos páginas tienen los mismos campos, los ids que usa el script y la misma versión de los archivos", () => {
  const [pc, movil] = Object.values(paginas);
  const campos = h => [...h.slice(h.indexOf('<form id="f"'), h.indexOf("</form>")).matchAll(/ name="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(campos(pc), campos(movil));
  for (const c of ["regalo", "para", "de", "mensaje", "notas", "dir"]) assert.ok(campos(pc).includes(c), c);
  const version = h => [...h.matchAll(/assets\/(detail\.css|shared\.js|analytics\.js)\?v=([0-9a-z]+)"/g)].map(m => [m[1], m[2]]);
  assert.equal(version(pc).length, 3);
  assert.deepEqual(version(pc), version(movil));
  for (const [nombre, h] of Object.entries(paginas)) for (const id of ["f", "grid", "cart", "cartTxt", "finish", "sum", "saveBox", "revNote", "qmsg", "toast"]) assert.ok(h.includes(`id="${id}"`), `${nombre}: falta #${id}`);
});
