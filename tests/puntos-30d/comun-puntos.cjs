'use strict';
/* Ayudas de las pruebas de Puntos 30 dias. PostgreSQL TEMPORAL local y datos ficticios; nunca staging ni produccion. */
const assert = require('node:assert/strict');
const path = require('node:path'), crypto = require('node:crypto');
const base = require('../hotfix-cotizaciones/pg/pg-temporal.cjs');
const { SEMILLA } = require('../hotfix-cotizaciones/pg/comun.cjs');
const { lit, RAIZ } = base;
const A = n => path.join(RAIZ, n);
const clave = () => 'pts-' + crypto.randomUUID();

/* Tablas que el esquema minimo del hotfix no trae, copiadas de la estructura de produccion del 19-nov-2026. */
const ESQUEMA_EXTRA = `
SET ROLE supa_postgres;
CREATE TABLE puntos_clientes (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, created_at timestamptz DEFAULT now(), id_licencia text DEFAULT 'lacava' NOT NULL, nombre text NOT NULL, whatsapp text NOT NULL,
  puntos_saldo integer DEFAULT 0, puntos_ganados_total integer DEFAULT 0, puntos_canjeados_total integer DEFAULT 0, total_compras numeric(12,2) DEFAULT 0, num_pedidos integer DEFAULT 0,
  ultima_compra timestamptz, ultima_actividad timestamptz DEFAULT now(), UNIQUE (id_licencia, whatsapp));
CREATE TABLE puntos_transacciones (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, created_at timestamptz DEFAULT now(), id_licencia text DEFAULT 'lacava' NOT NULL, cliente_whatsapp text NOT NULL, tipo text NOT NULL,
  puntos integer NOT NULL, saldo_anterior integer NOT NULL, saldo_nuevo integer NOT NULL, venta_id uuid, valor_venta numeric(12,2), descripcion text, registrado_por text DEFAULT 'sistema');
CREATE TABLE gastos (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, id_licencia text NOT NULL, fecha date NOT NULL, categoria text NOT NULL, descripcion text NOT NULL, valor numeric(12,2) NOT NULL, created_at timestamptz DEFAULT now(), medio_pago text);
CREATE TABLE canje_puntos_config (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, id_licencia text DEFAULT 'lacava' NOT NULL, producto_id text NOT NULL REFERENCES inventario(id), valor_puntos integer NOT NULL CHECK (valor_puntos > 0),
  created_at timestamptz DEFAULT now() NOT NULL, updated_at timestamptz DEFAULT now() NOT NULL, UNIQUE (id_licencia, producto_id));
ALTER TABLE inventario ADD COLUMN IF NOT EXISTS oculto boolean NOT NULL DEFAULT false;
ALTER TABLE gastos ENABLE ROW LEVEL SECURITY; CREATE POLICY "licencia propia" ON gastos USING (true) WITH CHECK (true);
ALTER TABLE canje_puntos_config ENABLE ROW LEVEL SECURITY; CREATE POLICY pol_canje ON canje_puntos_config TO anon USING (true) WITH CHECK (true);
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
REVOKE ALL ON cotizacion_conversiones FROM anon, authenticated, service_role;
RESET ROLE;`;
/* Reloj controlable SOLO en pruebas: prueba_reloj.ahora (NULL = reloj real). */
const RELOJ = `
CREATE TABLE IF NOT EXISTS prueba_reloj (ahora timestamptz); ALTER TABLE prueba_reloj OWNER TO postgres; GRANT SELECT ON prueba_reloj TO PUBLIC;
DELETE FROM prueba_reloj; INSERT INTO prueba_reloj VALUES (NULL);
CREATE OR REPLACE FUNCTION public.puntos__ahora() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path = public, pg_temp AS $f$ SELECT COALESCE((SELECT ahora FROM public.prueba_reloj), clock_timestamp()) $f$;`;
const WA = '3001112233', WB = '3005556677', HIST = '2026-11-20 10:00-05';
const DATOS = `
SET session_replication_role = replica;
DO $$ BEGIN IF to_regclass('public.puntos_programa') IS NOT NULL THEN TRUNCATE puntos_programa, puntos_reinicio_saldos, puntos_reinicios, puntos_ventas, puntos_resoluciones; END IF; END $$;
TRUNCATE puntos_transacciones, puntos_clientes, gastos, canje_puntos_config CASCADE;
INSERT INTO inventario (id,nombre,categoria,precio_venta,precio_costo,stock,uds_sueltas,uds_empaque,id_licencia) VALUES ('vino','Vino',   'Vinos',8000,5000,20,0,1,'lacava'), ('gin','Gin','Licores',16000,9000,3,0,1,'lacava');
UPDATE clientes_frecuentes SET puntos = 900 WHERE id_licencia = 'lacava';
INSERT INTO puntos_clientes (id,nombre,whatsapp,puntos_saldo,puntos_ganados_total,puntos_canjeados_total,ultima_compra,ultima_actividad) VALUES
 ('a0000000-0000-4000-8000-000000000001','Ana Pérez','${WA}',1200,2000,800,'${HIST}','${HIST}'),('b0000000-0000-4000-8000-000000000002','Beto','${WB}',300,300,0,'${HIST}','${HIST}');
INSERT INTO ventas (id,created_at,id_cliente,cliente_nombre,total,subtotal,metodo_pago,estado,numero_venta) VALUES ('cccccccc-0000-4000-8000-000000000001','${HIST}','lacava','Ana Pérez',0,0,'puntos','canje',5);
INSERT INTO detalle_ventas (venta_id,prod_id,producto_nombre,cantidad,precio_unitario,precio_total) VALUES ('cccccccc-0000-4000-8000-000000000001','vino','Vino (CANJE)',1,0,0);
INSERT INTO gastos (id_licencia,fecha,categoria,descripcion,valor) VALUES ('lacava','2026-11-20','Fidelización','Fidelización - Canje de puntos: 1x Vino (cliente: Ana) [canje:cccccccc-0000-4000-8000-000000000001]',5000);
INSERT INTO puntos_transacciones (id,created_at,cliente_whatsapp,tipo,puntos,saldo_anterior,saldo_nuevo,venta_id,descripcion,registrado_por) VALUES
 ('d0000000-0000-4000-8000-000000000001','2026-11-01','${WA}','acumulacion',2000,0,2000,gen_random_uuid(),'compra','pos'),
 ('d0000000-0000-4000-8000-000000000002','${HIST}','${WA}','canje',800,2000,1200,'cccccccc-0000-4000-8000-000000000001','Canje: 1x Vino','admin'),
 ('d0000000-0000-4000-8000-000000000003','2026-11-02','${WB}','acumulacion',300,0,300,gen_random_uuid(),'compra','pos');
RESET session_replication_role;`;

function preparar() {
  const pg = base.iniciar();
  base.prepararBase(pg);
  let r = pg.sql(ESQUEMA_EXTRA); assert.ok(r.ok, r.err);
  return pg;
}
function ayudas(getPg) {
  const uno = q => { const r = getPg().sql(q); assert.ok(r.ok, r.err); return r.out.split(String.fromCharCode(13)).join(''); };
  const t = {
    uno, num: q => Number(uno(q)),
    instalar(conReloj) { getPg().archivo(A('PUNTOS_30D_INSTALAR.sql')); if (conReloj !== false) uno(RELOJ); },
    semilla() { uno(SEMILLA + DATOS); if (uno(`SELECT to_regclass('prueba_reloj') IS NOT NULL`) === 't') uno('UPDATE prueba_reloj SET ahora = NULL'); },
    corte() { return getPg().archivoSeguro(A('PUNTOS_30D_REINICIO.sql')); },
    reloj(s) { uno(`UPDATE prueba_reloj SET ahora = ${s ? lit(s) : 'NULL'}`); },
    /* Estado completo del negocio, para comprobar que no cambio nada */
    foto() { return ['inventario', 'ventas', 'detalle_ventas', 'gastos', 'puntos_clientes', 'puntos_transacciones', 'clientes_frecuentes', 'cotizaciones', 'cotizacion_conversiones', 'cartera', 'cartera_abonos', 'puntos_ventas', 'puntos_resoluciones'].map(x => x + ':' + uno(`SELECT md5(COALESCE(string_agg(x::text,'|' ORDER BY x::text),'')) FROM ${x} x`)).join(' '); },
    cli(wa) { const o = uno(`SELECT row_to_json(x) FROM (SELECT puntos_saldo, ciclo, to_char(vence_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS') AS vence, to_char(ciclo_inicio AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS') AS inicio FROM puntos_clientes WHERE whatsapp=${lit(wa || WA)} AND id_licencia='lacava') x`); return o ? JSON.parse(o) : null; },
    movs(wa, tipo) { return t.num(`SELECT count(*) FROM puntos_transacciones WHERE cliente_whatsapp=${lit(wa || WA)} AND tipo=${lit(tipo)} AND created_at >= '2026-12-01 00:00-05'`); },
    /* Venta como la registra la pantalla nueva (rol anon); la fecha se fija como administrador, igual que la pondria el servidor. */
    venta(o) {
      o = Object.assign({ wa: WA, total: 80000, estado: 'completada', mayorista: false, desc: 0, descuento: 0, fecha: null, det: true, dom: 0, bolsa: 0, nombre: 'Ana Pérez', cot: null }, o);
      const id = crypto.randomUUID(), total = o.total, sub = total - o.dom - o.bolsa, pts = o.pts !== undefined ? o.pts : Math.floor(total / 800);
      const antes = o.fecha ? uno('SELECT ahora FROM prueba_reloj') : null; if (o.fecha) t.reloj(o.fecha);   /* la base sella la venta con SU reloj */
      const r = getPg().sql(`INSERT INTO ventas (id,id_cliente,cliente_nombre,cliente_whatsapp,total,subtotal,descuento,domicilio,metodo_pago,estado,puntos_ganados,es_mayorista) VALUES
        ('${id}','lacava',${lit(o.nombre)},${lit(o.wa)},${total},${sub},${o.descuento},${o.dom},'efectivo','${o.estado}',${pts},${o.mayorista === null ? 'NULL' : o.mayorista});`
        + (o.det ? `INSERT INTO detalle_ventas (venta_id,prod_id,producto_nombre,cantidad,precio_unitario,precio_total,desc_item) VALUES ('${id}','ron','Ron',1,${sub},${sub},${o.desc === null ? 'NULL' : o.desc});` : ''), { rol: 'anon' });
      assert.ok(r.ok, r.err);
      if (o.fecha) t.reloj(antes || null);
      return id;
    },
    rpc(sql, rol) { const r = getPg().sql(sql, { rol: rol || 'anon' }); if (r.ok) r.json = JSON.parse(r.out.split('\n').pop()); return r; },
    acreditar(id) { return t.rpc(sqlAcreditar(id)); },
    comprar(fecha, o) { t.reloj(fecha); const id = t.venta(Object.assign({ fecha }, o)); const r = t.acreditar(id); assert.ok(r.ok, r.err); return Object.assign({ id }, r.json); },
    descuento(pts, k, wa) { return t.rpc(sqlDescuento(pts, k || clave(), wa)); },
    productos(items, pts, k, wa) { return t.rpc(sqlProductos(items, pts, k || clave(), wa)); },
    revertir(id, k) { return t.rpc(sqlRevertir(id, k || clave())); }
  };
  return t;
}
const sqlAcreditar = id => `SELECT public.puntos_acreditar_venta('lacava','${id}');`;
const sqlDescuento = (pts, k, wa) => `SELECT public.puntos_canjear_descuento('lacava',${lit(wa || WA)},${pts},${lit(k)});`;
const sqlProductos = (items, pts, k, wa) => `SELECT public.puntos_canjear_productos('lacava',${lit(wa || WA)},${lit(JSON.stringify(items))}::jsonb,${pts},${lit(k)});`;
const sqlRevertir = (id, k) => `SELECT public.puntos_revertir_canje('lacava','${id}',${lit(k)});`;
module.exports = Object.assign({}, base, { A, clave, preparar, ayudas, WA, WB, DATOS, RELOJ, sqlAcreditar, sqlDescuento, sqlProductos, sqlRevertir });
