// D1 en miniatura para las pruebas: la misma tabla de pedidos-web/schema.sql sobre SQLite en memoria (node:sqlite, Node 22.13+).
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const ESQUEMA = readFileSync(new URL("../../pedidos-web/schema.sql", import.meta.url), "utf8");

export function d1Local() {
  const db = new DatabaseSync(":memory:");
  db.exec(ESQUEMA);
  const sentencia = (sql, valores = []) => {
    const nombrada = db.prepare(sql.replace(/\?(\d+)/g, ":p$1"));
    const args = Object.fromEntries(valores.map((v, i) => [`p${i + 1}`, v]).filter(([k]) => new RegExp(`:${k}\\b`).test(sql.replace(/\?(\d+)/g, ":p$1"))));
    const todo = () => nombrada.all(args).map(f => ({ ...f }));
    return {
      bind: (...v) => sentencia(sql, v),
      run: async () => ({ success: true, meta: { changes: Number(nombrada.run(args).changes) } }),
      all: async () => ({ success: true, results: todo() }),
      deLote: () => /^\s*select/i.test(sql) ? { results: todo() } : { results: [], meta: { changes: Number(nombrada.run(args).changes) } }
    };
  };
  return {
    prepare: sql => sentencia(sql),
    batch: async lista => lista.map(s => s.deLote()),
    filas: (donde = "1 = 1") => db.prepare(`SELECT * FROM pedidos WHERE ${donde} ORDER BY creado`).all().map(f => ({ ...f })),
    sql: texto => db.exec(texto)
  };
}
