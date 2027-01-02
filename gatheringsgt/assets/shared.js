/* Gatherings GT · lógica compartida por la versión de escritorio (/) y móvil (/m/).
   Sin dependencias. Carrito guardado en el navegador y en el link (?pedido=). */

/* ===== CONFIGURACIÓN (editable) ===== */
const WA = "50255412293";          // +502 5541 2293
const CURRENCY = "Q";
const API_COTIZAR = "/api/cotizar";   // POST: Odoo crea la cotización y se la envía al cliente (ver _worker.js)
const TURNSTILE_KEY = "0x4AAAAAAFi5dZKAr9CTywNw";   // clave pública del widget Cloudflare Turnstile; vacío = sin verificación (el Worker la exige si tiene TURNSTILE_SECRET)
/* Carrito. ENVIO_NOTA: el mismo texto que Odoo pone en la cotización (odoo/addons/gatherings_cotizacion/catalogo.py). SUGERIDOS: «¿Te gustaría agregar
   algo más?» muestra los dos primeros que no estén en el carrito ni guardados; con precio, sin mínimo y sin revisión (lo comprueba tests/site/carrito.test.mjs). */
const ENVIO_NOTA = "Envío a domicilio: Q35–Q45 según la zona; se confirma aparte.";
const SUGERIDOS = ["the-goat", "single", "cozy"];
/* price: número en quetzales (precio final), o null para "Cotizar". min: pedido mínimo de unidades (opcional).
   rev: true = se cotiza a la medida o con precio por confirmar: la cotización pasa por revisión y no sale sola (debe coincidir con «Requiere revisión» en Odoo).
   photo: foto de la tarjeta, ruta desde la raíz del sitio; vacío = recuadro «Foto próximamente».
   gallery: fotos del detalle (la primera es la principal).  incl: «Qué incluye» (texto, o lista de viñetas; vacío = se confirma por WhatsApp).
   info: líneas «Tamaño», «Porciones» o «Presentación» ([[etiqueta, valor], ...]).  unit: unidad del precio si no es «c/u» (ej. "persona").  note: texto final del detalle. */
const pics = (id, n) => Array.from({length: n}, (_, i) => `fotos/${id}/${i + 1}.jpg`);
const PRODUCTS = [
  {id:"single", name:"The Single", desc:"Pequeña selección gourmet para disfrutar algo especial en cualquier momento.", price:150, photo:"fotos/single/card.jpg", gallery:pics("single",5),
   incl:"Uvas verdes sin semilla, quesos cheddar, suizo y pepper jack, dip de queso de cabra con frutos secos, salami imperial, salami español, miel, aceitunas, galletas multigrano, mini pretzels, dátiles y almendras cubiertas de chocolate.",
   info:[["Tamaño","10 × 15 cm"],["Porciones","1–2 personas"]]},
  {id:"cozy", name:"The Cozy", desc:"Perfecta para compartir en pareja o grupo pequeño.", price:260, photo:"fotos/cozy/card.jpg", gallery:pics("cozy",5),
   incl:"Uvas verdes sin semilla, fresas frescas, quesos cheddar, suizo y pepper jack, dip de queso de cabra con frutos secos, salami imperial, salami español, miel, aceitunas, galletas multigrano, mini pretzels, pan, dátiles y almendras cubiertas de chocolate.",
   info:[["Tamaño","20 × 30 cm"],["Porciones","2–3 personas"]]},
  {id:"homestyle", name:"The Homestyle", desc:"Hecha para reunir a la familia y los amigos alrededor de una mesa llena de sabores.", price:500, photo:"fotos/homestyle/card.jpg", gallery:pics("homestyle",5),
   incl:"Uvas verdes sin semilla, fresas frescas, quesos cheddar, suizo y pepper jack, dip de queso de cabra con frutos secos, salami imperial, salami español, jamón serrano, miel, aceitunas, galletas multigrano, mini pretzels, pan, dátiles y almendras cubiertas de chocolate.",
   info:[["Tamaño","20 × 60 cm"],["Porciones","4–6 personas"]]},
  {id:"gathering", name:"The Gathering", desc:"Abundante, artesanal y pensada para hacer extraordinarios los encuentros especiales.", price:800, photo:"fotos/gathering/card.jpg", gallery:pics("gathering",5),
   incl:"Uvas verdes sin semilla, fresas frescas, quesos cheddar, suizo y pepper jack, dip de queso de cabra con frutos secos, salami imperial, salami español, jamón serrano, miel, aceitunas, galletas multigrano, mini pretzels, pan, dátiles y almendras cubiertas de chocolate.",
   info:[["Tamaño","30 × 70 cm"],["Porciones","7–10 personas"]]},
  {id:"tailored", name:"The Tailored", desc:"Una creación a tu medida, diseñada según tus gustos, tu ocasión y tu estilo.", rev:true, price:null, photo:"fotos/tailored/card.jpg", gallery:pics("tailored",5),
   incl:"Una selección personalizada de quesos, charcutería, frutas frescas y acompañamientos gourmet, definida según tus preferencias, la ocasión y tu presupuesto. Cada creación se diseña a tu medida.",
   info:[]},
  {id:"little-box", name:"The Little Box", desc:"Pequeño detalle gourmet, cuidadosamente presentado y listo para disfrutar.", price:65, min:5, photo:"fotos/little-box/card.jpg", gallery:pics("little-box",2),
   incl:"Uvas verdes, queso cheddar, salami español, galletas multigrano, nueces naturales y almendras cubiertas de chocolate.",
   info:[["Presentación","cajita de cartón blanco de 10 × 10 cm con tapa transparente."]]},
  {id:"celebration-box", name:"The Celebration Box", desc:"Charcutería y vino en una presentación especial para sorprender, regalar y brindar.", price:175, min:5, photo:"fotos/celebration-box/card.jpg", gallery:pics("celebration-box",4),
   incl:"Una mini botella de vino tinto o rosado, acompañada de The Little Box con uvas verdes, queso cheddar, salami español, galletas multigrano, nueces naturales y almendras cubiertas de chocolate.",
   info:[["Presentación","caja de cartón blanco de 20 × 20 cm con ventana transparente."]]},
  {id:"mini-dome", name:"The Mini Dome", desc:"Una porción individual de charcutería, ideal para eventos, detalles corporativos y regalos especiales.", price:30, min:10, photo:"fotos/mini-dome/card.jpg", gallery:pics("mini-dome",2),
   incl:"Uvas verdes sin semilla, queso cheddar, salami español y fresa fresca.",
   info:[["Presentación","mini domo transparente de plástico."]]},
  {id:"big-dome", name:"The Big Dome", desc:"Una presentación especial de charcutería con una delicada flor de salami, perfecta para eventos, celebraciones y regalos memorables.", price:50, min:10, photo:"fotos/big-dome/card.jpg", gallery:pics("big-dome",3),
   incl:"Una flor de salami español, uvas verdes sin semilla, fresa fresca, quesos cheddar y pepper jack, y galletas multigrano.",
   info:[["Presentación","domo transparente de plástico."]]},
  {id:"glass-dome", name:"The Glass Dome", desc:"Una pequeña creación gourmet bajo una elegante cúpula de vidrio.", price:75, min:10, photo:"fotos/glass-dome/card.jpg", gallery:pics("glass-dome",2),
   incl:"Una flor de salami español, uvas verdes sin semilla, fresa fresca, queso cheddar y galletas multigrano.",
   info:[["Presentación","elegante domo de vidrio."]]},
  {id:"grazing-table", name:"The Grazing Table", desc:"Una mesa de charcutería diseñada a tu medida, con una selección gourmet para convertir cualquier celebración en un encuentro extraordinario.", rev:true, price:90, min:20, unit:"persona", photo:"fotos/grazing-table/card.jpg", gallery:pics("grazing-table",6),
   incl:["Mesa de charcutería con quesos, charcutería premium, frutas frescas y acompañamientos gourmet.","Selecciones y adicionales personalizados según tus preferencias y el estilo de tu evento.","Montaje y desmontaje de la mesa."],
   info:[]},
  {id:"experience", name:"The Experience", desc:"Una experiencia para crear, compartir y disfrutar. Aprende a armar tu propia tabla de charcutería y celebra alrededor de algo delicioso, hecho por ustedes.", rev:true, price:150, min:5, photo:"fotos/experience/card.jpg", gallery:pics("experience",8),
   incl:["Mínimo 5 unidades de The Single.","Una clase guiada de una hora para aprender a armar una tabla de charcutería, sin costo adicional.","Un momento para crear juntos y disfrutar de sus tablas mientras comparten."],
   info:[], note:"Ideal para cumpleaños, reuniones entre amigos, celebraciones especiales o simplemente para hacer algo diferente."},
  {id:"the-goat", name:"The GOAT", desc:"Nuestro famoso dip de queso de cabra con frutos secos. Cremoso, irresistible y, para muchos, el mejor de todos los tiempos. 💙", price:65, photo:"fotos/the-goat/card.jpg", gallery:pics("the-goat",1),
   incl:"Dip artesanal de queso de cabra (120 g), cubierto con nueces (30 g) y arándanos (30 g).",
   info:[["Peso neto total","180 g."]]},
  {id:"the-break", name:"The Break", desc:"Una pausa deliciosa para compartir y recargar energías. Meriendas prácticas, ricas y listas para disfrutar, ideales para reuniones, eventos y jornadas de trabajo.", rev:true, price:null, photo:"fotos/the-break/card.jpg", gallery:pics("the-break",2),
   incl:["Un panini preparado y listo para disfrutar.","Una selección de snacks para acompañar.","Una bebida.","Presentación individual, práctica y lista para entregar."],
   info:[["Precio","personalizado según la selección, la cantidad de meriendas y las necesidades de cada empresa."]]}
];
/* ===================================== */

const ROOT = document.documentElement.dataset.root || "";   // "" en /, "../" en /m/
const CART_KEY = "gt_cart", FORM_KEY = "gt_form", NOTAS_KEY = "gt_notas", LUEGO_KEY = "gt_luego";
const MAX_TXT = 1000;   // letras por texto que aceptan _worker.js y Odoo: lo que pase de ahí lo cortan sin avisar
const $ = s => document.querySelector(s);
const money = n => CURRENCY + n.toLocaleString("es-GT");
const wa = t => "https://wa.me/" + WA + (t ? "?text=" + encodeURIComponent(t) : "");
const store = {
  get(k){ try{ return JSON.parse(localStorage.getItem(k)); }catch(e){ return null; } },
  set(k,v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
};
const esc = s => String(s).replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

/* Carrito. cart {id: cantidad}: se lee del link (?pedido=cozy.2,single.1) o del navegador. notas {id: texto}. luego {id: cantidad}: «Guardar para
   después». Un producto está en el carrito o guardado, nunca en los dos. */
const cart = {}, notas = {}, luego = {};
const prod = id => PRODUCTS.find(p => p.id === id);
/* Lo que se cotiza solo llega a 99 unidades; lo que siempre revisa Andrea (rev), a 999, que es lo que aceptan el Worker y Odoo. */
const piso = p => p.min || 1, tope = p => p.rev ? 999 : 99;
const ajustar = (p, n) => Math.max(piso(p), Math.min(tope(p), Math.floor(n)));
function save(){ store.set(CART_KEY, cart); store.set(NOTAS_KEY, notas); store.set(LUEGO_KEY, luego); }
function cartFromParam(s){
  const o = {};
  (s || "").split(",").forEach(x => { const [id, n] = x.split("."), p = prod(id); if (p && +n > 0) o[id] = ajustar(p, +n); });
  return o;
}
function cartToParam(){
  return Object.keys(cart).filter(id => cart[id] > 0).map(id => id + "." + cart[id]).join(",");
}
function pageUrl(params){
  const q = Object.keys(params).filter(k => params[k]).map(k => k + "=" + encodeURIComponent(params[k]).replace(/%2C/g, ",")).join("&");
  return location.origin + location.pathname + (q ? "?" + q : "");
}

const unitsTxt = (p, n) => n === 1 ? (p.unit ? "1 " + p.unit : "1 unidad") : n + (p.unit ? " " + p.unit + "s" : " unidades");
const priceTxt = p => p.price ? money(p.price) + (p.unit ? " por " + p.unit : p.min ? " c/u" : "") : "Precio según tu pedido";
const minTxt = p => p.min ? `<div class="minq">Pedido mínimo: ${unitsTxt(p, p.min)}</div>` : "";
const titleHtml = n => /^The /.test(n) ? `<span class="ttl"><span class="the" role="img" aria-label="The"></span><span>${esc(n.slice(4))}</span></span>` : esc(n);
/* Control de cantidad; deja abierto su <div>. Con txt («Agregar»), mientras la cantidad es 0 solo se ve el botón «+», con ese texto (ver render): es el
   mismo botón, así no se pierde el foco. Sin txt (el carrito), la cantidad se puede escribir. vivo: el lector de pantalla anuncia la cantidad (en el
   detalle; en la página ya lo hace la barra inferior). */
const qtyHtml = (p, txt, vivo = "") => `<div class="qty"><button type="button" data-chg="${p.id}" data-d="-1" aria-label="Menos: ${esc(p.name)}">−</button>${txt
  ? `<span data-q="${p.id}"${vivo}>0</span>` : `<input data-q="${p.id}" inputmode="numeric" autocomplete="off" aria-label="Cantidad de ${esc(p.name)}">`
}<button type="button" data-chg="${p.id}" data-d="1" ${txt ? `class="mas" data-txt="${txt}" ` : ""}aria-label="${txt || "Más"}: ${esc(p.name)}">+</button>`;

function cardHtml(p){
  const img = p.photo
    ? `<img src="${ROOT}${esc(p.photo)}" alt="${esc(p.name)}" loading="lazy" decoding="async">`
    : `<div class="ph">Foto próximamente</div>`;
  return `<div class="card" id="p-${p.id}"><a class="pic" href="?p=${p.id}" data-open="${p.id}" aria-label="Ver detalle de ${esc(p.name)}">${img}</a>
<div class="b"><h3><a class="tl" href="?p=${p.id}" data-open="${p.id}">${titleHtml(p.name)}</a></h3><p>${esc(p.desc)}</p><div class="price">${priceTxt(p)}</div>${minTxt(p)}
<a class="more" href="?p=${p.id}" data-open="${p.id}">Ver detalle y fotos</a>
${qtyHtml(p, "Agregar")}<button type="button" class="lnk" data-link="${p.id}">Copiar link</button></div></div></div>`;
}

/* Detalle de producto, con galería. Abre con ?p=id (link directo). */
function detailHtml(p){
  const g = p.gallery || [];
  const gal = g.length
    ? `<div class="gal" id="gal">${g.map((f, i) => `<img src="${ROOT}${esc(f)}" alt="${esc(p.name)} (foto ${i + 1} de ${g.length})" ${i ? 'loading="lazy"' : ""} decoding="async">`).join("")}</div>
${g.length > 1 ? `<button type="button" class="nav prev" data-gal="-1" aria-label="Foto anterior">‹</button><button type="button" class="nav next" data-gal="1" aria-label="Foto siguiente">›</button>
<div class="thumbs" id="thumbs">${g.map((f, i) => `<button type="button" data-th="${i}" aria-label="Ver foto ${i + 1}"><img src="${ROOT}${esc(f)}" alt="" loading="lazy"></button>`).join("")}</div>` : ""}`
    : `<div class="gal ph0"><div class="ph">Foto próximamente</div></div>`;
  const incl = Array.isArray(p.incl) && p.incl.length
    ? `<ul>${p.incl.map(x => `<li>${esc(x)}</li>`).join("")}</ul>`
    : p.incl ? `<p>${esc(p.incl)}</p>`
    : `<p class="mut">El detalle de lo que incluye lo confirmamos por chat.</p>`;
  const info = (p.info || []).length ? `<p class="spec">${p.info.map(([k, v]) => `<b>${esc(k)}:</b> ${esc(v)}`).join("<br>")}</p>` : "";
  return `<div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dt"><button type="button" class="x" data-close aria-label="Cerrar">×</button>
<div class="dg">${gal}</div>
<div class="di"><h2 id="dt">${titleHtml(p.name)}</h2><div class="price">${priceTxt(p)}</div>${minTxt(p)}<p>${esc(p.desc)}</p>
<h3>Qué incluye</h3>${incl}${info}${p.note ? `<p>${esc(p.note)}</p>` : ""}
${qtyHtml(p, "Agregar al carrito", ' aria-live="polite"')}<button type="button" class="lnk" data-link="${p.id}">Copiar link</button></div>
<a class="btn btn-line2" target="_blank" rel="noopener" href="${wa("Hola Gatherings, quisiera información sobre " + p.name + ".")}">Preguntar por este producto</a>
<button type="button" class="btn btn-wa" data-cart>Ver carrito</button></div></div>`;
}

function setGal(i){
  const g = $("#gal"); if (!g) return;
  const n = g.children.length, k = Math.max(0, Math.min(n - 1, i));
  g.scrollTo({left: k * g.clientWidth, behavior: "smooth"});
}
function markThumb(){
  const g = $("#gal"), t = $("#thumbs"); if (!g || !t) return;
  const k = Math.round(g.scrollLeft / (g.clientWidth || 1));
  [...t.children].forEach((b, j) => b.classList.toggle("on", j === k));
}

/* Ventana sobre la página: un detalle (?p=id) o el carrito (history.state.c). Abrir agrega un solo paso al historial (w) y las demás ventanas lo
   reemplazan: «Atrás» y × siempre regresan a la página. movido: cuándo cambió lo que hay debajo del dedo; avisado: cuándo un mensaje bajó los botones
   del formulario (ver el clic en init). */
let view = "", lastFocus = null, movido = 0, avisado = 0;
const estado = () => history.state || {};
const vista = () => { const p = prod(new URLSearchParams(location.search).get("p")); return p ? p.id : estado().c ? "carrito" : ""; };
function show(v){
  const box = $("#detail"); if (v === view) return;
  if (!view) lastFocus = document.activeElement;
  else if (document.activeElement) document.activeElement.blur();   /* guarda la cantidad que se estaba escribiendo */
  view = v; movido = Date.now();
  box.innerHTML = v === "carrito" ? cartHtml() : v ? detailHtml(prod(v)) : "";
  box.hidden = !v; box.classList.toggle("lado", v === "carrito"); document.body.classList.toggle("noscroll", !!v);
  [...document.body.children].forEach(e => { if (e !== box && e.id !== "toast") e.inert = !!v; });
  const g = $("#gal"); if (g){ g.addEventListener("scroll", markThumb, {passive:true}); markThumb(); }
  render();
  if (v) box.querySelector(".x").focus(); else if (lastFocus) lastFocus.focus({preventScroll:true});
}
function paso(st, params){
  const w = estado().w;
  /* Debajo queda la página, sin el link directo por el que se llegó y sin #menu ni #pedido: al cerrar, el navegador saltaría a esa sección. */
  if (!w) history.replaceState(null, "", view ? pageUrl({}) : location.pathname + location.search);
  history[w ? "replaceState" : "pushState"](st, "", pageUrl(params));
  show(vista());
}
function closeWin(){
  const w = estado().w;
  show("");
  if (w) history.back(); else history.replaceState(null, "", pageUrl({}));
}
/* Cierra y baja a una sección. Nunca con history.back(): Chrome restaura la posición al volver y cancela este desplazamiento. */
function goTo(sel){
  history.replaceState(null, "", pageUrl({})); show("");
  const h = $(sel + " h2"); h.tabIndex = -1; h.focus({preventScroll:true});
  $(sel).scrollIntoView({behavior:"smooth"});
}

const lines = (o = cart) => PRODUCTS.filter(p => o[p.id] > 0).map(p => ({p, n: o[p.id], nota: String(notas[p.id] || "").trim()}));
const itemTxt = x => `${x.p.unit ? unitsTxt(x.p, x.n) : x.n} × ${x.p.name}`;
const numTxt = n => n + (n === 1 ? " producto" : " productos");
/* «Q585», «Q585 + por confirmar» (algo no tiene precio) o «por confirmar». */
function totTxt(L){
  const t = L.reduce((a,x) => a + (x.p.price || 0) * x.n, 0);
  return [t && money(t), L.some(x => !x.p.price) && "por confirmar"].filter(Boolean).join(" + ");
}

/* Productos del pedido que Andrea cotiza a mano: el pedido completo pasa por revisión y la cotización llega después. */
const revNames = L => L.filter(x => x.p.rev).map(x => x.p.name);
const revList = ns => ns.length > 1 ? ns.slice(0, -1).join(", ") + " y " + ns[ns.length - 1] : ns[0];
const revMsg = ns => `Tu pedido incluye ${revList(ns)}, que ${ns.length > 1 ? "se cotizan" : "se cotiza"} a la medida o con precio por confirmar. Te enviaremos la cotización completa por correo después de revisarla, no al instante.`;

/* HTML del carrito. El campo de la nota no lleva límite de letras: se mide todo junto antes de enviar (ver quote). */
const fotoHtml = p => `<a class="car-f" href="?p=${p.id}" data-open="${p.id}" tabindex="-1" aria-hidden="true">${p.photo ? `<img src="${ROOT}${esc(p.photo)}" alt="" decoding="async">` : ""}</a>`;
const nomHtml = p => `<h3><a href="?p=${p.id}" data-open="${p.id}">${titleHtml(p.name)}</a></h3>`;
const lnk = (k, p, t) => `<button type="button" class="car-l" data-${k}="${p.id}" aria-label="${t}: ${esc(p.name)}">${t}</button>`;
const lineHtml = ({p, n}) => `<div class="car-r">${fotoHtml(p)}${nomHtml(p)}<b data-t="${p.id}"></b><div class="car-p">${priceTxt(p)}${p.price && !p.unit && !p.min ? " c/u" : ""}${minTxt(p)}</div>
${qtyHtml(p)}</div>
<a class="car-l" data-max="${p.id}" target="_blank" rel="noopener" href="${wa(`Hola Gatherings, quiero cotizar ${p.name}: más de ${unitsTxt(p, tope(p))}.`)}"${n < tope(p) ? " hidden" : ""}>¿Necesitas más? Escríbenos por WhatsApp</a>
<input data-nota="${p.id}" value="${esc(notas[p.id] || "")}" placeholder="Nota para este producto (ej.: sin nueces)" aria-label="Nota para ${esc(p.name)}" autocomplete="off">
<div class="car-a">${lnk("luego", p, "Guardar para después")}${lnk("del", p, "Quitar")}</div></div>`;
const miniHtml = (p, sub, btns) => `<div class="car-r">${fotoHtml(p)}${nomHtml(p)}<div class="car-p">${sub}</div>${btns}</div>`;
const sugHtml = p => miniHtml(p, `${esc(p.desc.split(". ")[0].replace(/\.$/, ""))}<br>${priceTxt(p)}`, `<button type="button" class="btn btn-line2" data-chg="${p.id}" data-d="1" aria-label="Agregar: ${esc(p.name)}">Agregar</button>`);
const luegoHtml = x => miniHtml(x.p, `${unitsTxt(x.p, x.n)} · ${totTxt([x])}`, `<div class="car-a">${lnk("mover", x.p, "Mover al carrito")}${lnk("del", x.p, "Quitar")}</div>`);
const cartHtml = () => `<div class="dlg car" role="dialog" aria-modal="true" aria-labelledby="dt"><button type="button" class="x" data-close aria-label="Cerrar">×</button>
<div class="car-h"><h2 id="dt" tabindex="-1">${titleHtml("The Cart")}</h2><span id="carN"></span></div><div class="car-b" id="carB"></div>
<div class="car-pie" id="carPie"><div class="car-t"><span>Subtotal</span><b id="carT" aria-live="polite"></b></div><div class="car-p">${ENVIO_NOTA}</div>
<button type="button" class="btn btn-wa" data-go="#pedido">Continuar con mi pedido</button></div></div>`;
function cartBody(L, S){
  const guardado = S.length ? "<h3>Guardado para después</h3>" + S.map(luegoHtml).join("") : "";
  if (!L.length) return `<p>Tu carrito está vacío. Elige algo del menú y aquí verás tu pedido.</p><button type="button" class="btn btn-wa" data-go="#menu">Ver el menú</button>${guardado}`;
  const sug = SUGERIDOS.map(id => prod(id)).filter(p => p && !cart[p.id] && !luego[p.id]).slice(0, 2).map(sugHtml).join("");
  const rv = revNames(L), regalo = $("#f").elements.regalo;
  return `${L.map(lineHtml).join("")}${rv.length ? `<p class="car-p">${esc(revMsg(rv))}</p>` : ""}${sug && "<h3>¿Te gustaría agregar algo más?</h3>" + sug}
${regalo ? `<label class="ck"><input type="checkbox" id="esRegalo"${regalo.checked ? " checked" : ""}><span>Es un regalo<small>Al continuar escribes para quién es, de parte de quién y el mensaje de la tarjeta.</small></span></label>` : ""}${guardado}
<div class="car-a"><button type="button" class="car-l" id="saveLink">Compartir carrito</button><button type="button" class="car-l" id="clearCart">Vaciar carrito</button></div><p class="car-p">El link lleva productos y cantidades, no tus notas.</p>`;
}

/* Sin reescribir el mismo texto: el lector de pantalla repetiría el total con cada letra que se escribe. */
const pon = (e, t) => { if (e.textContent !== t) e.textContent = t; };
function render(){
  const L = lines(), S = lines(luego), n = L.reduce((a,x) => a + (x.p.unit ? 1 : x.n), 0), tot = totTxt(L);   /* por persona = 1 producto */
  /* El carrito abierto se dibuja de nuevo solo si entra o sale un producto; lo demás se actualiza en su sitio, para no perder el foco ni lo que se escribe. */
  const b = $("#carB"), key = [L, S].map(a => a.map(x => x.p.id)).join("|");
  if (b && b.dataset.key !== key){
    b.dataset.key = key; b.innerHTML = cartBody(L, S); $("#carPie").hidden = !n; movido = Date.now();
    if (!$("#detail").contains(document.activeElement)) $("#dt").focus({preventScroll:true});
  }
  if (b){ pon($("#carN"), n ? numTxt(n) : ""); pon($("#carT"), tot); }
  document.querySelectorAll("[data-q]").forEach(e => {
    const p = prod(e.dataset.q), c = cart[p.id] || 0, q = e.parentElement, mas = q.querySelector("[data-txt]");
    if (e.tagName === "INPUT") e.value = c; else pon(e, String(c));
    /* En la cantidad mínima el siguiente toque quita el producto: «−» se llama «Quitar» y en el carrito se ve como basurero. */
    q.classList.toggle("ult", c === piso(p)); q.querySelector('[data-d="-1"]').setAttribute("aria-label", (c === piso(p) ? "Quitar: " : "Menos: ") + p.name);
    if (mas){ q.classList.toggle("cero", !c); mas.textContent = c ? "+" : mas.dataset.txt; }
  });
  document.querySelectorAll("[data-t]").forEach(e => { e.textContent = totTxt(L.filter(x => x.p.id === e.dataset.t)); });
  /* Un momento después: si entrara o saliera a medio toque, movería el botón que se está tocando y ese toque se perdería. */
  document.querySelectorAll("[data-max]").forEach(e => setTimeout(() => { e.hidden = (cart[e.dataset.max] || 0) < tope(prod(e.dataset.max)); }, 250));
  document.querySelectorAll("[data-n]").forEach(e => { e.textContent = n; e.hidden = !n; e.parentElement.setAttribute("aria-label", "Ver carrito" + (n ? ": " + numTxt(n) : "")); });
  document.querySelectorAll("#detail [data-cart]").forEach(e => { e.hidden = !n; });
  $("#cart").classList.toggle("on", n > 0);
  pon($("#cartTxt"), n ? `${numTxt(n)} · ${tot}` : "");
  const f = new FormData($("#f")), para = (f.get("para") || "").trim();
  $("#sum").innerHTML = n ? `${L.map(x => `<b>${esc(itemTxt(x))}</b> · ${totTxt([x])}<br>${x.nota ? `Nota: ${esc(x.nota)}<br>` : ""}`).join("")}${f.get("regalo") ? `Es un regalo${para && " para " + esc(para)}<br>` : ""}<b>Subtotal: ${tot}</b><br>${ENVIO_NOTA}`
    : "Aún no has agregado nada. También puedes escribirnos directo para cotizar un evento.";
  $("#saveBox").hidden = !n;
  const rn = $("#revNote"), rv = revNames(L);
  if (rn){ rn.hidden = !rv.length; rn.textContent = rv.length ? revMsg(rv) : ""; }
}

/* Única función que pone cantidades; 0 = quitar, también de lo guardado. La nota se queda: si el producto vuelve, vuelve con ella. */
function put(id, n){
  const p = prod(id), antes = cart[id];
  if ($("#nuevo")) say("");   /* «Empezar un pedido nuevo» era del pedido anterior: no debe borrar este */
  if (n > tope(p)) toast(`Para más de ${unitsTxt(p, tope(p))}, escríbenos por WhatsApp.`);
  delete cart[id]; delete luego[id];
  if (n > 0) cart[id] = ajustar(p, n);
  if (!antes !== !cart[id]) movido = Date.now();
  save(); render();
}
/* Con pedido mínimo: «+» desde 0 salta al mínimo y «−» desde el mínimo vuelve a 0. */
function change(id, d){
  const n = (cart[id] || 0) + d;
  if (n >= 0) put(id, d < 0 && n < piso(prod(id)) ? 0 : n);
}
/* Cantidad escrita a mano. Vacía, 0 o con letras: regresa a la que había. */
function typed(id, v){
  const p = prod(id), n = parseInt(v, 10);
  if (n > 0 && n < piso(p)) toast(`El pedido mínimo es de ${unitsTxt(p, piso(p))}.`);
  put(id, n > 0 ? n : cart[id]);
}
function later(id){ luego[id] = cart[id]; delete cart[id]; save(); render(); }
/* Salen los productos y sus notas, y los datos del regalo con su mensaje: una tarjeta no debe salir con el nombre de otra persona. Lo guardado para
   después se queda. a mano = «Vaciar carrito»: conserva el mensaje personalizado si no es un regalo. */
function clearCart(ids, aMano){
  const e = $("#f").elements;
  ids.forEach(id => delete cart[id]);
  Object.keys(notas).forEach(id => { if (!cart[id] && !luego[id]) delete notas[id]; });
  if (!aMano || e.regalo && e.regalo.checked) ["para","de","mensaje"].forEach(k => { if (e[k]) e[k].value = ""; });
  if (e.regalo) e.regalo.checked = false;
  save(); saveDraft(); render();
}

function toast(msg){
  const t = $("#toast"); t.textContent = msg; t.classList.add("on");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), Math.max(2200, msg.length * 60));
}
function copy(text, okMsg){
  const done = () => toast(okMsg);
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, () => prompt("Copia este link:", text));
  else prompt("Copia este link:", text);
}
/* En el teléfono abre el menú de compartir; si no hay o falla, copia el link. */
function share(url, okMsg){
  if (!navigator.share) return copy(url, okMsg);
  navigator.share({url}).catch(e => { if (e.name !== "AbortError") copy(url, okMsg); });
}

/* Lo que lee el equipo. El regalo va dentro de «mensaje» y las notas por producto dentro de «notas»: el Worker y Odoo solo aceptan esos textos.
   En un renglón, porque Odoo y el correo de aviso juntan los renglones. */
const linea = t => String(t || "").trim().replace(/\s*\n\s*/g, " / ");
function textos(f, L){
  const m = linea(f.get("mensaje"));
  return {
    mensaje: f.get("regalo") ? `REGALO · Para: ${linea(f.get("para")) || "sin indicar"} · De parte de: ${linea(f.get("de")) || "sin indicar"} · Tarjeta: ${m || "sin mensaje"}` : m,
    notas: [linea(f.get("notas")), ...L.filter(x => x.nota).map(x => `«${x.p.name}»: ${x.nota}`)].filter(Boolean).join(" · ")
  };
}
function waText(f, L){
  const v = k => (f.get(k) || "").trim() || "-";
  const items = L.length ? L.map(x => `• ${itemTxt(x)} (${x.p.price ? totTxt([x]) : "precio por confirmar"})${x.nota ? "\n   Nota: " + x.nota : ""}`).join("\n") : "• (sin productos: quiero cotizar)";
  const tot = L.length ? `\nSubtotal: ${totTxt(L)}\n${ENVIO_NOTA}` : "";
  const msg = f.get("regalo") ? `Es un regalo\nPara: ${v("para")}\nDe parte de: ${v("de")}\nMensaje de la tarjeta: ${v("mensaje")}` : `Mensaje personalizado: ${v("mensaje")}`;
  return `Hola Gatherings, quiero hacer un pedido:\n${items}${tot}\n\nNombre: ${f.get("nombre")}\nFecha: ${f.get("fecha")}\nHorario de entrega: ${f.get("horario")}\nDirección: ${v("dir")}\n${msg}\nNotas: ${v("notas")}`;
}

/* Cloudflare Turnstile (anti-bots): se carga al tocar el formulario, no al abrir la página. */
let tsToken = "", tsWidget = null;
function loadTurnstile(){
  if (!TURNSTILE_KEY || document.getElementById("tsScript")) return;
  const s = document.createElement("script");
  s.id = "tsScript"; s.async = true; s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  s.onload = () => { tsWidget = window.turnstile.render("#ts", {sitekey: TURNSTILE_KEY, callback: t => { tsToken = t; }, "expired-callback": () => { tsToken = ""; }, "error-callback": () => { tsToken = ""; }}); };
  document.head.appendChild(s);
}

function say(text, cls, waLink){
  const m = $("#qmsg"); m.className = "qmsg" + (cls ? " " + cls : ""); m.textContent = text;
  if (waLink){ m.appendChild(document.createTextNode(" ")); const a = document.createElement("a"); a.href = waLink; a.target = "_blank"; a.rel = "noopener"; a.textContent = "Continuar por WhatsApp"; m.appendChild(a); }
  if (view && text) toast(text);   /* se abrió el carrito mientras se enviaba: el mensaje quedó detrás */
  else if (text) avisado = Date.now();
}

/* «Recibir cotización por correo»: el pedido va a Odoo, que arma la cotización con los precios oficiales y la envía. */
async function quote(f, L){
  const btns = document.querySelectorAll("#f button[type=submit]"), correo = (f.get("correo") || "").trim();
  if (!L.length) return say("Agrega al menos un producto para recibir tu cotización por correo. Para un evento a la medida, escríbenos por WhatsApp.", "err");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(correo)){ $("#f").elements.correo.focus(); return say("Escribe un correo válido para enviarte la cotización.", "err"); }
  /* El Worker y Odoo cortarían lo que pase de MAX_TXT letras sin avisar (se podría perder una alergia): no se envía y se ofrece el chat, que no tiene ese límite. */
  const t = {dir: (f.get("dir") || "").trim(), ...textos(f, L)}, num = n => n.toLocaleString("es-GT");
  const largo = [["dir", "La dirección tiene"], ["mensaje", `El mensaje${f.get("regalo") ? ", con los datos del regalo," : ""} tiene`],
    ["notas", `Las notas${L.some(x => x.nota) ? ", con las de cada producto," : ""} tienen`]].find(([k]) => t[k].length > MAX_TXT);
  if (largo) return say(`${largo[1]} ${num(t[largo[0]].length)} letras y por correo caben ${num(MAX_TXT)}. Acorta el texto o envía tu pedido completo por chat:`, "err", wa(waText(f, L)));
  if (TURNSTILE_KEY && !tsToken){ loadTurnstile(); return say("Un momento: estamos verificando que eres una persona. Vuelve a pulsar el botón en unos segundos o, si no avanza,", "espera", wa(waText(f, L))); }
  const body = {items: L.map(x => ({id: x.p.id, qty: x.n})), turnstile: tsToken, empresa: f.get("empresa") || "", ...t};
  ["nombre","correo","telefono","fecha","horario"].forEach(k => { body[k] = (f.get(k) || "").trim(); });
  btns.forEach(b => { b.disabled = true; });
  say("Preparando tu cotización…");
  const rv = revNames(L);
  const alWa = () => say("No pudimos generar la cotización automática en este momento.", "err", wa(waText(f, L)));
  try {
    const r = await fetch(API_COTIZAR, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});
    const j = await r.json().catch(() => ({}));
    if (j.ok){
      if (j.estado === "pendiente") say(`¡Recibimos tu pedido! Te enviaremos la cotización a ${correo} en cuanto esté lista. ¿La necesitas pronto?`, "", wa(waText(f, L)));
      else say(j.estado === "enviada"
        ? `¡Listo! Te enviamos la cotización a ${correo}. Si no la ves, revisa tu carpeta de spam o promociones.`
        : `Recibimos tu solicitud.${rv.length ? ` ${revList(rv)} ${rv.length > 1 ? "requieren" : "requiere"} revisión: ` : " "}Te enviaremos la cotización completa a ${correo} en breve.`, "");
      const ya = lines();   /* sale lo enviado; lo que se agregó, o cambió de cantidad o de nota mientras tanto, se queda */
      clearCart(L.filter(x => ya.some(y => y.p === x.p && y.n === x.n && y.nota === x.nota)).map(x => x.p.id));
      $("#qmsg").scrollIntoView({block: "center"});   /* al vaciarse el resumen, la página se acorta */
    } else if (j.fallback || !r.ok && !j.error) alWa();
    else say(j.error || "Revisa los datos de tu pedido.", "err");
  } catch (e) {   // se cortó la conexión: el pedido pudo haber llegado
    say("Se cortó la conexión y no sabemos si tu pedido llegó. Revisa tu correo en unos minutos antes de enviarlo otra vez. ¿Te urge?", "err", wa(waText(f, L)));
  } finally {
    btns.forEach(b => { b.disabled = false; });
    tsToken = ""; if (tsWidget !== null && window.turnstile) window.turnstile.reset(tsWidget);
  }
}

/* Anticipo mínimo: cada horario cuenta desde su hora de inicio (hora de Guatemala, UTC-6 sin cambio de hora). */
const GT_OFFSET_H = 6, ANTICIPO_H = 12, SLOTS = {"Durante la mañana": 8, "Durante la tarde": 13};
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);
function slotOk(fecha, horario, now = Date.now()){
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || "") || !Object.prototype.hasOwnProperty.call(SLOTS, horario)) return false;
  const h = SLOTS[horario];
  return Date.parse(fecha + "T00:00:00Z") + (h + GT_OFFSET_H) * 36e5 - now >= ANTICIPO_H * 36e5;
}
/* Primer día con algún horario disponible y habilitación de horarios según la fecha elegida. */
function refreshSlots(){
  const form = $("#f"), fecha = form.elements.fecha, sel = form.elements.horario, now = Date.now();
  let d = now - GT_OFFSET_H * 36e5;
  while (!Object.keys(SLOTS).some(h => slotOk(isoDay(d), h, now))) d += 864e5;
  fecha.min = isoDay(d);
  [...sel.options].filter(o => o.value).forEach(o => {
    o.disabled = !!fecha.value && !slotOk(fecha.value, o.value, now);
    o.textContent = o.value + (o.disabled ? " (no disponible)" : "");
  });
  if (sel.selectedOptions[0] && sel.selectedOptions[0].disabled) sel.value = "";
}

function send(e){
  e.preventDefault();
  const f = new FormData($("#f")), L = lines();
  refreshSlots();
  if (!slotOk(f.get("fecha"), f.get("horario"))){
    $("#f").elements.fecha.focus(); say("Necesitamos al menos 12 horas de anticipación: elige otra fecha u horario.", "err");
    return false;
  }
  if (e.submitter && e.submitter.dataset.via === "quote"){ quote(f, L); return false; }
  window.open(wa(waText(f, L)), "_blank", "noopener");
  if (L.length){   /* no se sabe si el chat se envió: el carrito se vacía solo si la persona lo pide */
    say("¿Ya enviaste tu pedido por WhatsApp? ");
    $("#qmsg").insertAdjacentHTML("beforeend", `<button type="button" class="car-l" id="nuevo">Empezar un pedido nuevo</button>`);
  }
  return false;
}

/* Borrador del formulario. La clase «regalo» muestra para quién es, de parte de quién y «Mensaje de la tarjeta». */
function saveDraft(){
  const form = $("#f"), d = {};
  new FormData(form).forEach((v,k) => { d[k] = v; });
  store.set(FORM_KEY, d); form.classList.toggle("regalo", !!d.regalo);
}

function init(){
  const params = new URLSearchParams(location.search);
  $("#grid").innerHTML = PRODUCTS.map(cardHtml).join("");
  const box = document.createElement("div"); box.id = "detail"; box.className = "detail"; box.hidden = true; document.body.appendChild(box);
  ["waTop","waFoot","fab"].forEach(i => { const e = $("#" + i); if (e) e.href = wa("Hola Gatherings, quisiera información sobre sus tablas."); });

  /* carrito: el link (?pedido=) manda sobre lo guardado; ya guardado, se quita de la dirección para que recargar no borre los cambios
     (si el navegador no deja guardar, se queda: es la única copia) */
  const link = cartFromParam(params.get("pedido")), c0 = Object.keys(link).length ? link : store.get(CART_KEY) || {}, l0 = store.get(LUEGO_KEY) || {};
  PRODUCTS.forEach(p => { if (c0[p.id] > 0) cart[p.id] = ajustar(p, c0[p.id]); else if (l0[p.id] > 0) luego[p.id] = ajustar(p, l0[p.id]); });
  Object.assign(notas, store.get(NOTAS_KEY));
  save();
  if (params.has("pedido")){
    if (store.get(CART_KEY)) params.delete("pedido");
    history.replaceState({c:1}, "", location.pathname + (String(params) && "?" + params) + location.hash);
  }

  /* borrador del formulario */
  const draft = store.get(FORM_KEY) || {}, form = $("#f");
  Object.keys(draft).forEach(k => { const c = form.elements[k]; if (c && c.type === "checkbox") c.checked = true; else if (c && c.type !== "date") c.value = draft[k]; });
  saveDraft();
  form.addEventListener("input", () => { saveDraft(); render(); });   /* el resumen dice si es un regalo y para quién */
  [...form.elements.horario.options].forEach(o => { if (!o.hasAttribute("value")) o.value = o.text; });   /* el texto cambia a «no disponible»; el valor no */
  refreshSlots();
  form.elements.fecha.addEventListener("change", refreshSlots);
  form.addEventListener("focusin", refreshSlots);
  form.addEventListener("submit", send);
  form.addEventListener("focusin", loadTurnstile, {once: true});

  /* carrito: notas, cantidad escrita y «Es un regalo» (la misma casilla del formulario) */
  box.addEventListener("input", ev => { const id = ev.target.dataset.nota; if (id){ notas[id] = ev.target.value; save(); render(); } });
  box.addEventListener("change", ev => {
    const c = ev.target;
    if (c.dataset.q) typed(c.dataset.q, c.value);
    else if (c.id === "esRegalo"){ form.elements.regalo.checked = c.checked; saveDraft(); render(); }
  });
  box.addEventListener("click", ev => { if (ev.target.matches("input[data-q]")) ev.target.setSelectionRange(0, 9); });   /* para que escribir 150 sobre 20 no dé 20150 */

  let abajo = null;   /* dónde empezó el toque: seleccionar texto y soltar afuera no debe cerrar la ventana */
  document.addEventListener("pointerdown", ev => { abajo = ev.target; });
  document.addEventListener("click", ev => {
    /* doble toque: el segundo caería en lo que apareció debajo del dedo (otro botón, otro renglón, otra ventana). En el formulario, de «Enviar por
       WhatsApp» caería en «Recibir cotización por correo» y el pedido saldría dos veces */
    const t = Date.now();
    if (t - movido < 400 || t - avisado < 400 && form.contains(ev.target)){ ev.preventDefault(); return; }
    const q = document.activeElement;   /* en iPhone tocar un botón no siempre saca del campo: antes se guarda la cantidad que se estaba escribiendo */
    if (q && q !== ev.target && q.matches("input[data-q]")) q.blur();
    const o = ev.target.closest("[data-open]");
    if (o){ ev.preventDefault(); paso({w:1}, {p: o.dataset.open}); return; }
    if (ev.target === box && abajo === box || ev.target.closest("[data-close]")){ closeWin(); return; }
    const chat = ev.target.closest(".err a, .espera a");   /* «Continuar por WhatsApp» lleva el pedido de ahora, no el de cuando salió el aviso */
    if (chat) chat.href = wa(waText(new FormData(form), lines()));
    const b = ev.target.closest("button"); if (!b) return;
    const d = b.dataset;
    if (d.gal){ const g = $("#gal"); if (g) setGal(Math.round(g.scrollLeft / g.clientWidth) + +d.gal); }
    else if (d.th) setGal(+d.th);
    else if (d.chg){
      change(d.chg, +d.d);
      if (b.isConnected && !b.offsetParent) b.parentElement.querySelector(".mas").focus({preventScroll:true});   /* «−» se escondió al llegar a 0 */
    }
    else if (d.del) put(d.del, 0);
    else if (d.luego) later(d.luego);
    else if (d.mover) put(d.mover, luego[d.mover]);
    else if (d.go) goTo(d.go);
    else if (b.id === "finish" || "cart" in d) paso({w:1, c:1}, {});   /* #finish: «Ver carrito» de la barra inferior */
    else if (d.link) copy(pageUrl({p: d.link}), "Link del producto copiado");
    else if (b.id === "saveLink") share(pageUrl({pedido: cartToParam()}), "Link copiado. Ábrelo en cualquier dispositivo para continuar.");
    else if (b.id === "nuevo"){ clearCart(Object.keys(cart)); say("Listo, tu carrito está vacío."); }
    else if (b.id === "clearCart"){
      if (d.ok) clearCart(Object.keys(cart), true);
      else {
        const txt = b.textContent; d.ok = 1; movido = Date.now(); b.textContent = "¿Vaciar carrito, notas y regalo? Toca otra vez";
        setTimeout(() => { delete d.ok; b.textContent = txt; }, 5000);
      }
    }
  });

  document.addEventListener("keydown", ev => {
    const g = $("#gal"), d = {ArrowRight: 1, ArrowLeft: -1}[ev.key];
    if (ev.key === "Escape" && view) closeWin();
    else if (g && d) setGal(Math.round(g.scrollLeft / g.clientWidth) + d);
  });
  window.addEventListener("popstate", () => show(vista()));
  window.addEventListener("storage", ev => {   /* otra pestaña cambió el carrito: sin esto, el siguiente cambio de esta lo borraría */
    const o = {[CART_KEY]: cart, [NOTAS_KEY]: notas, [LUEGO_KEY]: luego}[ev.key]; if (!o) return;
    Object.keys(o).forEach(k => delete o[k]); Object.assign(o, store.get(ev.key)); render();
  });

  render();
  show(vista());
}
init();
