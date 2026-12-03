'use strict';
/* Puntos 30 dias, diseño B: (1) transicion sin centinelas ni 307 y protecciones comunes, (2) ventas de versiones anteriores, (3) acreditacion tardia por cronologia.
   PostgreSQL TEMPORAL real; anon para la aplicacion y supa_postgres (administrador sin superusuario) para resolver. Datos ficticios. */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const K = require('./comun-puntos.cjs');
const { crearAyudas, COT2, ANA } = require('../hotfix-cotizaciones/pg/comun.cjs');
const { WA, WB, A, clave, lit } = K;
const op = { skip: !K.disponible() && 'PostgreSQL portable no disponible', timeout: 300000 };
let pg = null; const t = K.ayudas(() => pg), C = crearAyudas(() => pg);
before(() => { if (op.skip) return; pg = K.preparar(); t.instalar(); });
after(() => { if (pg) pg.detener(); });
beforeEach(() => { if (!pg) return; t.semilla(); const r = t.corte(); assert.ok(r.ok, r.err); });
const anon = s => pg.sql(s, { rol: 'anon' });
const dia = (n, h) => new Date(Date.UTC(2026, 11, 2, 12 + (h || 0)) + n * 864e5).toISOString();   /* dia(0) = 2-dic 12:00 UTC */
const lim = (n, h) => dia(n + 30, h).replace('T', ' ').slice(0, 19);
const reloj = n => t.reloj(typeof n === 'number' ? dia(n) : n);
const compra = (n, o) => t.venta(Object.assign({ fecha: typeof n === 'number' ? dia(n) : n, total: 800000 }, o));   /* 1000 puntos */
const ok = r => { assert.ok(r.ok, r.err); assert.equal(r.json.ok, true, JSON.stringify(r.json)); return r.json; };
const tipos = () => t.uno(`SELECT string_agg(tipo||':'||saldo_anterior||'>'||saldo_nuevo, ' ' ORDER BY created_at) FROM puntos_transacciones WHERE cliente_whatsapp='${WA}' AND created_at>='2026-12-01 00:00-05' AND tipo<>'reinicio'`);
/* invariante: el saldo guardado es el ultimo del historial y la cadena de saldos no tiene saltos */
function cuadra() {
  assert.equal(t.num(`SELECT count(*) FROM (SELECT saldo_anterior, lag(saldo_nuevo) OVER (PARTITION BY cliente_whatsapp ORDER BY created_at, id) p FROM puntos_transacciones WHERE created_at>='2026-12-01 00:00-05') x WHERE p IS NOT NULL AND p<>saldo_anterior`), 0, 'cadena de saldos: ' + tipos());
  assert.equal(t.num(`SELECT count(*) FROM puntos_clientes c WHERE puntos_saldo < 0 OR puntos_saldo IS DISTINCT FROM COALESCE((SELECT saldo_nuevo FROM puntos_transacciones x WHERE x.cliente_whatsapp=c.whatsapp ORDER BY created_at DESC, id DESC LIMIT 1),0)`), 0, 'saldo = historial');
}

/* ================================================================ 1. TRANSICION B */
const VC = 'cccccccc-0000-4000-8000-000000000001';
test('1. no queda ninguna dependencia de centinelas, 307 ni espera: archivos, columna, políticas, disparadores, permisos y filas', op, () => {
  const fs = require('node:fs'), path = require('node:path'), SQL = fs.readdirSync(K.RAIZ).filter(f => /^PUNTOS_30D_.*\.sql$/.test(f)); assert.ok(!SQL.includes('PUNTOS_30D_PROTEGER_CANJES.sql')); assert.equal(SQL.length, 6);
  for (const f of SQL) assert.ok(!/centinela|bloqueo_canje|canjes_protegidos|PGRST'|lacava-actualizar|\b307\b|10 minutes|public\.cartera\b/i.test(fs.readFileSync(path.join(K.RAIZ, f), 'utf8')), f);
  assert.ok(!/lacava-actualizar|bloqueo_canje/.test(fs.readFileSync(path.join(K.RAIZ, 'dashboard_lacava.html'), 'utf8')));
  assert.equal(t.num("SELECT count(*) FROM information_schema.columns WHERE table_name='cartera' AND column_name LIKE 'bloqueo%'") + t.num("SELECT count(*) FROM pg_policies WHERE tablename='cartera' AND policyname LIKE 'puntos%'") + t.num("SELECT count(*) FROM pg_trigger WHERE tgrelid='cartera'::regclass AND tgname LIKE 'puntos%'"), 0);
  for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) assert.equal(t.uno("SELECT has_table_privilege('puntos_ejecutor','public.cartera','" + p + "')"), 'f');
  reloj(0); ok(t.acreditar(compra(0))); const c = ok(t.productos([{ prod_id: 'vino', cantidad: 1 }], 500)); assert.equal(t.num('SELECT count(*) FROM cartera'), 0, 'ni el corte ni un canje escriben en Cartera'); ok(t.revertir(c.canje_id));
});
test('1. el corte ya no exige pasos previos ni espera, y sigue siendo único y rechazando actividad', op, () => { t.semilla(); assert.ok(t.corte().ok); assert.match(t.corte().err, /ya se ejecutó/); t.semilla(); t.uno("INSERT INTO ventas(total,created_at) VALUES (1,'2026-12-01 00:00:00-05')"); const f = t.foto(); assert.match(t.corte().err, /decisión de Michel/); assert.equal(t.foto(), f); });
test('1. protecciones comunes activas: ninguna edición directa de un canje (detalle o venta) cambia nada; error normal PU090 con explicación', op, () => {
  const f = t.foto();
  for (const rol of ['anon', 'authenticated']) for (const s of [`DELETE FROM detalle_ventas WHERE venta_id='${VC}'`, `INSERT INTO detalle_ventas(venta_id,prod_id,producto_nombre,cantidad,precio_unitario,precio_total) VALUES ('${VC}','vino','Vino',3,0,0)`,
    `UPDATE detalle_ventas SET cantidad=5 WHERE venta_id='${VC}'`, `UPDATE ventas SET total=1,subtotal=1,puntos_ganados=0 WHERE id='${VC}'`, `DELETE FROM ventas WHERE id='${VC}'`]) {
    const r = pg.sql(s, { rol }); if (rol === 'anon') { assert.equal(r.codigo, 'PU090', s); assert.match(r.err, /Actualiza la aplicación/); } assert.equal(t.foto(), f, rol + ' ' + s);
  }
});
test('1. la reversión controlada sigue completa', op, () => { const r = ok(t.revertir('d0000000-0000-4000-8000-000000000002')); assert.equal(r.lineas.length, 1); assert.equal(t.num(`SELECT count(*) FROM ventas WHERE id='${VC}'`) + t.num(`SELECT count(*) FROM detalle_ventas WHERE venta_id='${VC}'`), 0); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 21); });
test('1. ediciones normales y cartera real intactas', op, () => {
  const v = t.venta({ estado: 'credito', pts: 0 }); assert.ok(anon(`INSERT INTO cartera(id_licencia,venta_id,total,saldo_pendiente) VALUES ('lacava','${v}',80000,80000); UPDATE cartera SET saldo_pendiente=70000 WHERE venta_id='${v}'; DELETE FROM detalle_ventas WHERE venta_id='${v}'; INSERT INTO detalle_ventas(venta_id,prod_id,producto_nombre,cantidad,precio_unitario,precio_total) VALUES ('${v}','vino','Vino',1,9,9); UPDATE ventas SET total=9 WHERE id='${v}'`).ok);
  assert.equal(t.num(`SELECT total FROM ventas WHERE id='${v}'`), 9); assert.ok(anon(`DELETE FROM cartera WHERE venta_id='${v}'`).ok);
});
test('1. RIESGO ACEPTADO (pérdida de garantía frente a A): el ajuste de inventario que haría una pestaña anterior al editar un canje NO se puede rechazar; detalle, venta, saldo y movimientos sí', op, () => {
  const f = t.foto().replace(/inventario:\S+/, ''); assert.ok(anon(`UPDATE inventario SET stock=21,uds_sueltas=0 WHERE id='vino' AND stock=20 AND uds_sueltas=0`).ok); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 21); assert.equal(anon(`DELETE FROM detalle_ventas WHERE venta_id='${VC}'`).codigo, 'PU090'); assert.equal(t.foto().replace(/inventario:\S+/, ''), f);
});

/* ================================================================ 2. VENTAS DE VERSIONES ANTERIORES */
/* Lo que hace la version publicada: venta sin WhatsApp ni mayorista, detalle sin desc_item y, despues, el intento de acumular. */
function antigua(o) {
  o = Object.assign({ total: 80000, precio: null, prod: 'ron', wa: WA, reclama: true, fecha: 0, und: false, pts: undefined, desc: 0, estado: 'completada', detalle: true }, o);
  const id = crypto.randomUUID(), pts = o.pts === undefined ? Math.floor(o.total / 800) : o.pts, precio = o.precio === null ? o.total : o.precio; reloj(o.fecha);
  let r = anon(`INSERT INTO ventas(id,id_cliente,cliente_nombre,total,subtotal,descuento,estado,puntos_ganados) VALUES ('${id}','lacava','Ana Pérez',${o.total},${o.total},${o.desc},'${o.estado}',${pts})`); assert.ok(r.ok, r.err);
  if (o.detalle) { r = anon(`INSERT INTO detalle_ventas(venta_id,prod_id,producto_nombre,cantidad,precio_unitario,precio_total,es_unidad,uds_empaque) VALUES ('${id}','${o.prod}','x',1,${precio},${precio},${o.und},1)`); assert.ok(r.ok, r.err); }
  if (o.reclama && o.wa && pts > 0) {   /* procesarPuntosPorVenta: GET, PATCH con valores absolutos, POST del movimiento */
    const c = t.uno(`SELECT puntos_saldo||'|'||puntos_ganados_total||'|'||num_pedidos FROM puntos_clientes WHERE whatsapp='${o.wa}'`).split('|').map(Number);
    r = anon(c.length === 3 ? `UPDATE puntos_clientes SET puntos_saldo=${c[0] + pts},puntos_ganados_total=${c[1] + pts},total_compras=total_compras+${o.total},num_pedidos=${c[2] + 1},ultima_compra=now(),ultima_actividad=now() WHERE id_licencia='lacava' AND whatsapp='${o.wa}'`
      : `INSERT INTO puntos_clientes(id_licencia,nombre,whatsapp,puntos_saldo,puntos_ganados_total,puntos_canjeados_total,total_compras,num_pedidos,ultima_compra,ultima_actividad) VALUES ('lacava','Nuevo','${o.wa}',${pts},${pts},0,${o.total},1,now(),now())`); assert.ok(r.ok, r.err);
    r = anon(`INSERT INTO puntos_transacciones(id_licencia,cliente_whatsapp,tipo,puntos,saldo_anterior,saldo_nuevo,venta_id,valor_venta,registrado_por) VALUES ('lacava','${o.wa}','acumulacion',${pts},0,${pts},'${id}',${o.total},'pos')`); assert.ok(r.ok, r.err);
  }
  return id;
}
const revisar = () => t.rpc(`SELECT public.puntos_por_revisar('lacava')`).json;
const resolver = (id, o, rol) => { o = Object.assign({ d: 'acreditar', wa: WA, may: true, desc: null, resp: 'Michel', mot: 'Factura revisada con el negocio' }, o); return t.rpc(`SELECT public.puntos__resolver_venta('lacava','${id}',${lit(o.d)},${lit(o.wa)},${o.may},${o.desc},${lit(o.resp)},${lit(o.mot)})`, rol || 'supa_postgres'); };
test('2. venta elegible antigua: no escribe saldo, no acredita sola, y queda identificada con la evidencia que la pestaña intentó registrar', op, () => {
  const id = antigua(), x = revisar(); assert.equal(x.length, 1); assert.equal(x[0].venta_id, id); assert.equal(x[0].estado, 'COMPLETA'); assert.equal(x[0].whatsapp, WA); assert.deepEqual(x[0].faltan, ['confirmar_no_mayorista']); assert.equal(Number(x[0].lineas[0].lista), 80000);
  assert.equal(t.cli().puntos_saldo, 0); assert.equal(t.movs(WA, 'acumulacion'), 0); assert.equal(t.acreditar(id).json.codigo, 'REVISION'); assert.equal(t.rpc(`SELECT public.puntos_pendientes('lacava')`).json.length, 0);
});
test('2. el administrador la acredita una sola vez, con la fecha ORIGINAL de la compra y constancia de quién, por qué y con qué evidencia', op, () => {
  const id = antigua(); reloj(5); const r = ok(resolver(id)); assert.equal(r.acreditacion.puntos, 100); assert.equal(t.cli().vence, lim(0)); assert.equal(t.cli().puntos_saldo, 100); assert.equal(revisar().length, 0);
  assert.equal(ok(resolver(id)).repetida, true); assert.equal(resolver(id, { d: 'descartar' }).codigo, 'PU061'); assert.equal(t.acreditar(id).json.repetida, true); assert.equal(t.movs(WA, 'acumulacion'), 1);
  assert.equal(t.uno(`SELECT decision||'|'||responsable||'|'||motivo||'|'||(evidencia->>'estado')||'|'||(creado IS NOT NULL) FROM puntos_resoluciones`), 'acreditar|Michel|Factura revisada con el negocio|COMPLETA|true'); cuadra();
});
test('2. datos insuficientes: precio menor que el de lista, precio no comprobable, sin WhatsApp o sin detalle se identifican y exigen comprobación expresa', op, () => {
  const casos = [['posible_descuento', { total: 75000 }], ['precio_no_comprobable', { prod: 'cerveza6', und: true }], ['whatsapp', { reclama: false }], ['detalle', { detalle: false }]];
  for (const [falta, o] of casos) { const id = antigua(o), x = revisar().find(y => y.venta_id === id); assert.equal(x.estado, 'INSUFICIENTE', falta); assert.ok(x.faltan.includes(falta), falta + JSON.stringify(x.faltan)); assert.equal(t.acreditar(id).json.ok, false);
    if (/descuento|precio/.test(falta)) { assert.equal(resolver(id).codigo, 'PU065'); ok(resolver(id, { desc: true })); }
    if (falta === 'whatsapp') { assert.equal(resolver(id, { wa: null }).codigo, 'PU063'); ok(resolver(id)); }
    if (falta === 'detalle') { assert.equal(resolver(id, { desc: true }).codigo, 'PU066'); ok(resolver(id, { d: 'descartar', wa: null, may: null })); } }
  assert.equal(revisar().length, 0); assert.equal(t.movs(WA, 'acumulacion'), 3); cuadra();
});
test('2. nada se elude: sin confirmar mayorista, con otro WhatsApp, sin responsable o motivo, o tras descartar, no se acredita', op, () => {
  const id = antigua(), f = t.foto(); for (const [o, c] of [[{ may: null }, 'PU064'], [{ may: false }, 'PU064'], [{ wa: WB }, 'PU063'], [{ resp: ' ' }, 'PU060'], [{ mot: 'corto' }, 'PU060'], [{ d: 'otra' }, 'PU060']]) { assert.equal(resolver(id, o).codigo, c, JSON.stringify(o)); assert.equal(t.foto(), f); }
  ok(resolver(id, { d: 'descartar', wa: null, may: null })); assert.equal(resolver(id).codigo, 'PU061'); assert.equal(t.acreditar(id).json.ok, false); assert.equal(t.cli().puntos_saldo, 0);
});
test('2. las exclusiones firmes no se pueden resolver: crédito, descuento de factura, bajo el mínimo, sin puntos declarados o puntos alterados', op, () => {
  for (const o of [{ estado: 'credito' }, { desc: 1000 }, { total: 49999 }, { pts: 0 }, { pts: 500 }]) { const id = antigua(o); assert.equal(revisar().length, 0, JSON.stringify(o)); assert.equal(resolver(id, { desc: true }).codigo, 'PU062'); assert.equal(t.movs(WA, 'acumulacion'), 0); }
});
test('2. anon y authenticated no pueden resolver ni escribir la evidencia; editar la venta después no cambia lo sellado', op, () => {
  const id = antigua(); for (const rol of ['anon', 'authenticated']) { assert.equal(resolver(id, {}, rol).codigo, '42501'); for (const s of [`UPDATE puntos_ventas SET es_mayorista=false`, `DELETE FROM puntos_ventas`, `SELECT * FROM puntos_resoluciones`, `INSERT INTO puntos_resoluciones(venta_id) VALUES (gen_random_uuid())`]) assert.equal(pg.sql(s, { rol }).codigo, '42501', s); }
  assert.ok(anon(`UPDATE ventas SET es_mayorista=false, cliente_whatsapp='${WB}', created_at='2030-01-01', puntos_ganados=0 WHERE id='${id}'; UPDATE detalle_ventas SET desc_item=0 WHERE venta_id='${id}'`).ok); assert.equal(t.acreditar(id).json.codigo, 'REVISION', 'no se convierte en "version nueva" editandola'); assert.equal(revisar()[0].whatsapp, WA, 'el sellado, no el cambiado'); assert.ok(revisar()[0].faltan.includes('whatsapp_cambiado')); assert.equal(resolver(id, { wa: WB, desc: true }).codigo, 'PU063');
});
test('2. el reclamo es solo evidencia: el primero queda, no se pisa, no se acepta en ventas nuevas ni inexistentes', op, () => {
  const id = antigua(), n = t.venta(); for (const v of [id, n, crypto.randomUUID()]) assert.ok(anon(`INSERT INTO puntos_transacciones(cliente_whatsapp,tipo,puntos,saldo_anterior,saldo_nuevo,venta_id) VALUES ('${WB}','acumulacion',9999,0,9999,'${v}')`).ok);
  assert.equal(revisar()[0].whatsapp, WA); assert.equal(t.uno(`SELECT reclamo_whatsapp IS NULL FROM puntos_ventas WHERE venta_id='${n}'`), 't'); assert.equal(t.cli(WB).puntos_saldo, 0); assert.equal(t.movs(WB, 'acumulacion'), 0);
});
test('2. intento perdido: si la pestaña antigua se cerró antes de reclamar, la venta sigue identificada; cliente nuevo no crea saldo', op, () => {
  const a = antigua({ reclama: false }), b = antigua({ wa: '777' }); assert.deepEqual(revisar().map(x => x.venta_id).sort(), [a, b].sort()); assert.equal(t.cli('777'), null); ok(resolver(b, { wa: '777' })); assert.equal(t.cli('777').puntos_saldo, 100);
});
test('2. escrituras antiguas de saldo o canje que NO son acumulación: rechazadas (también disfrazadas)', op, () => {
  reloj(0); ok(t.acreditar(compra(0))); const f = t.foto();
  for (const s of ['puntos_saldo=500,puntos_canjeados_total=1300', 'puntos_saldo=2000', 'puntos_saldo=2000,puntos_ganados_total=puntos_ganados_total+1000', "puntos_saldo=2000,puntos_ganados_total=puntos_ganados_total+1000,num_pedidos=num_pedidos+1,vence_at='2030-01-01'", "puntos_saldo=2000,puntos_ganados_total=puntos_ganados_total+1000,num_pedidos=num_pedidos+1,whatsapp='1'"]) assert.equal(anon(`UPDATE puntos_clientes SET ${s} WHERE whatsapp='${WA}'`).codigo, 'PU090', s);
  assert.ok(anon(`UPDATE puntos_clientes SET puntos_saldo=2000,puntos_ganados_total=puntos_ganados_total+1000,num_pedidos=num_pedidos+1 WHERE whatsapp='${WA}'`).ok); assert.equal(t.foto(), f, 'la forma de acumulación antigua tampoco escribe nada');
});
test('2. resoluciones a la vez: una acreditación; un fallo inyectado no deja nada a medias', op, async () => {
  const id = antigua(), s = `SELECT public.puntos__resolver_venta('lacava','${id}','acreditar','${WA}',true,NULL,'Michel','Factura revisada')`, f = t.foto();
  for (const [tb, ev] of [['puntos_transacciones', 'INSERT'], ['puntos_clientes', 'UPDATE'], ['puntos_resoluciones', 'INSERT']]) { fallar(tb, ev); const r = pg.sql(s, { rol: 'supa_postgres' }); quitar(tb); assert.equal(r.codigo, 'XX999'); assert.equal(t.foto(), f, tb); }
  const rs = await Promise.all([0, 1, 2].map(() => pg.sqlAsync(s, { rol: 'supa_postgres' }))); assert.ok(rs.every(r => r.ok), JSON.stringify(rs)); assert.equal(t.movs(WA, 'acumulacion'), 1); assert.equal(t.num('SELECT count(*) FROM puntos_resoluciones'), 1); cuadra();
});
test('2. una cotización convertida desde una pestaña antigua acredita igual (la base valida sus descuentos)', op, () => { reloj(0); assert.ok(C.convertir({ cot: COT2 }).ok); assert.equal(t.cli().puntos_saldo, 100); assert.equal(revisar().length, 0); });

/* ================================================================ 3. ACREDITACION TARDIA */
test('3. compra anterior al vencimiento acreditada después de REGISTRARSE el vencimiento: se corrige y conserva la fecha de la compra', op, () => {
  ok(t.acreditar(compra(0))); reloj(29); const b = compra(29); reloj(31); t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`); assert.equal(t.cli().puntos_saldo, 0);
  ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 2000); assert.equal(t.cli().vence, lim(29)); assert.equal(tipos(), 'acumulacion:0>1000 vencimiento:1000>0 acumulacion:0>1000 correccion_vencimiento:1000>2000'); cuadra(); assert.equal(ok(t.descuento(2000)).cliente.puntos_saldo, 0);
});
test('3. el resultado es el mismo con el vencimiento registrado o sin registrar, por consulta, canje rechazado o barrido', op, () => {
  for (const hacer of [() => { }, () => t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`), () => assert.equal(t.descuento(500).json.codigo, 'VENCIDO')]) { t.semilla(); assert.ok(t.corte().ok); ok(t.acreditar(compra(0))); const b = compra(29); reloj(31); hacer(); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 2000); assert.equal(t.cli().vence, lim(29)); cuadra(); }
});
test('3. límite exacto: compra un microsegundo antes une el periodo; en el instante exacto el saldo anterior venció de verdad', op, () => {
  for (const [f, s] of [['2027-01-01 11:59:59.999999+00', 2000], ['2027-01-01 12:00:00+00', 1000], ['2027-01-01 12:00:00.000001+00', 1000]]) { t.semilla(); assert.ok(t.corte().ok); ok(t.acreditar(compra(0))); const b = compra(f); reloj(35); t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, s, f); cuadra(); }
});
test('3. compra posterior a un vencimiento real, acreditada tarde: no resucita lo vencido', op, () => { ok(t.acreditar(compra(0))); const b = compra(32); reloj(40); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 1000); assert.equal(t.cli().vence, lim(32)); assert.equal(t.movs(WA, 'vencimiento'), 1); cuadra(); });
test('3. compra tardía que UNE dos periodos: se recupera lo que no venció de verdad', op, () => { ok(t.acreditar(compra(0))); const b = compra(25); reloj(35); ok(t.acreditar(compra(35))); assert.equal(t.cli().puntos_saldo, 1000); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 3000); assert.equal(t.cli().vence, lim(35)); assert.equal(t.movs(WA, 'correccion_vencimiento'), 1); cuadra(); });
test('3. compra tardía anterior al periodo vigente y ya vencida por sí misma: se registra, vence y no toca el periodo ni su fecha', op, () => { const v = compra(0); reloj(40); ok(t.acreditar(compra(40))); const a = t.cli(); ok(t.acreditar(v)); assert.equal(t.cli().puntos_saldo, 1000); assert.equal(t.cli().vence, a.vence); assert.equal(t.movs(WA, 'acumulacion'), 2); cuadra(); });
test('3. compra cuya vigencia ya terminó y era la única: acredita y vence en el acto; no se puede canjear', op, () => { const v = compra(0); reloj(30); ok(t.acreditar(v)); assert.equal(t.cli().puntos_saldo, 0); assert.equal(tipos(), 'acumulacion:0>1000 vencimiento:1000>0'); assert.equal(t.descuento(500).json.codigo, 'VENCIDO'); cuadra(); });
test('3. compra tardía que alargó el periodo pero cuya vigencia también terminó: todo queda vencido', op, () => { ok(t.acreditar(compra(0))); const b = compra(20); reloj(60); t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 0); assert.equal(t.movs(WA, 'correccion_vencimiento'), 0); cuadra(); });
test('3. nunca acorta: una compra más antigua acreditada después no cambia la fecha posterior', op, () => { const v = compra(0); ok(t.acreditar(compra(10))); const f = t.cli().vence; reloj(12); ok(t.acreditar(v)); assert.equal(t.cli().vence, f); assert.equal(t.cli().puntos_saldo, 2000); cuadra(); });
test('3. acreditación posterior a canjes: lo canjeado no vuelve', op, () => { ok(t.acreditar(compra(0))); reloj(5); ok(t.descuento(500)); const b = compra(28); reloj(31); t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 1500); cuadra(); });
test('3. canjes de ambos periodos y reversa: tras unirlos el saldo es exacto y la reversa del primer periodo vuelve a ser del vigente', op, () => {
  ok(t.acreditar(compra(0))); reloj(5); const x = ok(t.descuento(500)); const b = compra(25); reloj(35); ok(t.acreditar(compra(35))); reloj(36); ok(t.descuento(500)); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 2000); const v = t.cli().vence; assert.equal(ok(t.revertir(x.canje_id)).puntos_devueltos, 500); assert.equal(t.cli().puntos_saldo, 2500); assert.equal(t.cli().vence, v); cuadra();
});
test('3. la corrección es única: repetir la acreditación no vuelve a corregir', op, () => { ok(t.acreditar(compra(0))); const b = compra(29); reloj(31); t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`); ok(t.acreditar(b)); const f = t.foto(); for (let i = 0; i < 3; i++) assert.equal(ok(t.acreditar(b)).repetida, true); assert.equal(t.foto(), f); reloj(60); t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`); assert.equal(t.cli().puntos_saldo, 0); assert.equal(t.movs(WA, 'vencimiento'), 2); cuadra(); });
test('3. venta antigua resuelta tarde y cotización: misma cronología', op, () => { ok(t.acreditar(compra(0))); const b = antigua({ fecha: 29 }); reloj(31); t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`); ok(resolver(b)); assert.equal(t.cli().puntos_saldo, 1100); assert.equal(t.cli().vence, lim(29)); reloj(40); assert.ok(C.convertir({ cot: COT2 }).ok); assert.equal(t.cli().puntos_saldo, 1200); assert.equal(t.cli().vence, lim(40)); cuadra(); });
test('3. cualquier orden de llegada da el mismo saldo y la misma fecha (todas las permutaciones, con vencimientos registrados entre medias)', op, () => {
  const dias = [0, 20, 49, 85], per = a => a.length < 2 ? [a] : a.flatMap((x, i) => per([...a.slice(0, i), ...a.slice(i + 1)]).map(r => [x, ...r]));
  for (const ahora of [90, 112]) { const res = new Set(); for (const p of per([0, 1, 2, 3])) { t.semilla(); assert.ok(t.corte().ok); const ids = dias.map(d => compra(d)); reloj(ahora); for (const i of p) { ok(t.acreditar(ids[i])); t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`); } cuadra(); res.add(t.cli().puntos_saldo + '|' + t.cli().vence); } assert.deepEqual([...res], ['1000|' + lim(85)]); }
});
test('3. acreditaciones concurrentes y fuera de orden, con canje y barrido a la vez: saldo exacto', op, async () => {
  for (let n = 0; n < 3; n++) { t.semilla(); assert.ok(t.corte().ok); const ids = [0, 12, 24, 30].map(d => compra(d)); reloj(31); const s = [...ids, ...ids].sort(() => Math.random() - 0.5).map(K.sqlAcreditar).concat([`SELECT public.puntos_registrar_vencidos('lacava')`]); const rs = await Promise.all(s.map(x => pg.sqlAsync(x, { rol: 'anon' }))); assert.ok(rs.every(r => r.ok), JSON.stringify(rs.filter(r => !r.ok))); assert.equal(t.cli().puntos_saldo, 4000); assert.equal(t.cli().vence, lim(30)); assert.equal(t.movs(WA, 'acumulacion'), 4); cuadra();
    const b = compra(31); const r2 = await Promise.all([K.sqlAcreditar(b), K.sqlDescuento(4000, clave()), K.sqlDescuento(4000, clave())].map(x => pg.sqlAsync(x, { rol: 'anon' }))); assert.equal(r2.filter(r => r.ok && JSON.parse(r.out).ok).length, 2); assert.equal(t.cli().puntos_saldo, 1000); cuadra(); }
});
function fallar(tabla, ev) { t.uno(`CREATE OR REPLACE FUNCTION prueba_f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falla inyectada' USING ERRCODE='XX999'; END $$; CREATE TRIGGER prueba_f BEFORE ${ev} ON ${tabla} FOR EACH ROW EXECUTE FUNCTION prueba_f();`); }
function quitar(tabla) { t.uno(`DROP TRIGGER prueba_f ON ${tabla}`); }
test('3. fallo a mitad de una corrección: no quedan saldos, movimientos, inventario ni dinero a medias', op, () => {
  ok(t.acreditar(compra(0))); const b = compra(29); reloj(31); t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`); const f = t.foto(); t.uno(`CREATE OR REPLACE FUNCTION prueba_c() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tipo='correccion_vencimiento' THEN RAISE EXCEPTION 'x' USING ERRCODE='XX999'; END IF; RETURN NEW; END $$; CREATE TRIGGER prueba_c BEFORE INSERT ON puntos_transacciones FOR EACH ROW EXECUTE FUNCTION prueba_c();`);
  const r = t.acreditar(b); t.uno('DROP TRIGGER prueba_c ON puntos_transacciones'); assert.equal(r.codigo, 'XX999'); assert.equal(t.foto(), f); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 2000);
  t.semilla(); assert.ok(t.corte().ok); reloj(0); for (const tb of ['puntos_ventas']) { const g = t.foto(); fallar(tb, 'INSERT'); const x = anon(`INSERT INTO ventas(id_cliente,total) VALUES ('lacava',1)`); quitar(tb); if (x) { assert.equal(x.codigo, 'XX999'); assert.equal(t.foto(), g); } }
});
test('2. reescribir el detalle con otro precio después de vender no borra la evidencia original', op, () => {
  const id = antigua({ total: 75000 }), e = JSON.stringify(revisar()[0].lineas_originales); assert.ok(anon(`DELETE FROM detalle_ventas WHERE venta_id='${id}'; INSERT INTO detalle_ventas(venta_id,prod_id,producto_nombre,cantidad,precio_unitario,precio_total,desc_item) VALUES ('${id}','ron','x',1,80000,80000,0); UPDATE ventas SET total=80000,subtotal=80000 WHERE id='${id}'`).ok);
  assert.equal(JSON.stringify(revisar()[0].lineas_originales), e); assert.ok(revisar()[0].faltan.includes('posible_descuento')); assert.equal(t.acreditar(id).json.codigo, 'REVISION');
});
test('3. canje revertido y luego otra acreditación: los puntos devueltos siguen contando', op, () => {
  ok(t.acreditar(compra(0))); reloj(2); const x = ok(t.descuento(500)); assert.equal(ok(t.revertir(x.canje_id)).puntos_devueltos, 500); reloj(4); ok(t.acreditar(compra(3))); assert.equal(t.cli().puntos_saldo, 2000); assert.equal(t.movs(WA, 'vencimiento') + t.movs(WA, 'correccion_vencimiento'), 0); cuadra();
});

/* ================================================================ 4. VENTA EDITADA ANTES DE ACREDITARSE */
/* Edicion como la hace la pantalla: borra el detalle, inserta el nuevo y actualiza la venta (puntos_ganados queda en 0). lineas: [prod, cantidad, precio, desc_item, es_unidad] */
function editar(id, lineas, extra, rol) {
  const tot = lineas.reduce((s, l) => s + l[1] * l[2], 0), ins = lineas.map(l => `('${id}','${l[0]}','x',${l[1]},${l[2]},${l[1] * l[2]},${l[3] === undefined ? 0 : l[3]},${!!l[4]},1)`).join(',');
  const r = pg.sql(`DELETE FROM detalle_ventas WHERE venta_id='${id}';` + (ins ? `INSERT INTO detalle_ventas(venta_id,prod_id,producto_nombre,cantidad,precio_unitario,precio_total,desc_item,es_unidad,uds_empaque) VALUES ${ins};` : '') + `UPDATE ventas SET total=${tot},subtotal=${tot},puntos_ganados=0${extra ? ',' + extra : ''} WHERE id='${id}';`, { rol: rol || 'anon' }); assert.ok(r.ok, r.err);
}
const v160 = o => t.venta(Object.assign({ total: 160000, fecha: dia(0) }, o));   /* un ron de 160.000 -> 200 puntos */
const sinEfecto = (id, re) => { const f = t.foto(), r = t.acreditar(id); assert.equal(r.json.ok, false); if (re) assert.match(r.json.motivo, re); assert.equal(t.foto(), f); return r.json; };
const pend = () => t.rpc("SELECT public.puntos_pendientes('lacava')").json.length;
test('4. editada a la baja pero todavía elegible: acredita los puntos del estado FINAL con la fecha ORIGINAL', op, () => { const id = v160(); t.uno("UPDATE puntos_ventas SET lineas=jsonb_set(lineas,'{0,cantidad}','1')"); editar(id, [['ron', 1, 160000], ['vino', 1, 8000]]); reloj(3); editar(id, [['vino', 10, 8000], ]); reloj(5); assert.equal(pend(), 1); assert.equal(ok(t.acreditar(id)).puntos, 100); assert.equal(t.cli().vence, lim(0)); assert.equal(t.uno(`SELECT valor_venta::int||'|'||(momento='${dia(0)}') FROM puntos_transacciones WHERE venta_id='${id}'`), '80000|true'); cuadra(); });
test('4. editada por debajo del mínimo: no acredita (límite exacto) y no queda pendiente; si vuelve a cumplir, sí', op, () => { const id = v160(); reloj(1); editar(id, [['vino', 6, 8000]]); sinEfecto(id, /no llega al mínimo/); assert.equal(pend(), 0); assert.equal(revisar().length, 0); editar(id, [['vino', 6, 8000], ['gin', 1, 16000]]); assert.equal(ok(t.acreditar(id)).puntos, 80); const b = t.venta({ total: 160000, fecha: dia(0) }); editar(b, [['ron', 1, 50000]], null, 'supa_postgres'); assert.ok(t.acreditar(b).json.codigo === 'REVISION', 'bajar el precio del mismo producto no se da por bueno'); });
test('4. deja de cumplir por crédito, descuento, mayorista, rebaja o descuento de línea: no acredita', op, () => { for (const [e, re] of [["estado='credito'", /contado/], ['descuento=1000', /descuento/], ['es_mayorista=true', /mayorista/], ['total=total-5000', /rebaja/]]) { const id = v160(); assert.ok(anon(`UPDATE ventas SET ${e} WHERE id='${id}'`).ok); sinEfecto(id, re); } const id = v160(); editar(id, [['vino', 10, 8000, 500]]); sinEfecto(id, /descuento en un producto/); assert.equal(pend(), 0); });
test('4. una venta originalmente NO elegible no se vuelve elegible por editarla (todas las causas)', op, () => {
  for (const o of [{ total: 40000 }, { estado: 'credito', pts: 0 }, { descuento: 5000, pts: 0 }, { mayorista: true, pts: 0 }, { desc: 1000, pts: 0 }, { pts: 0 }, { desc: 1000 }]) { const id = t.venta(Object.assign({ total: 80000, fecha: dia(0) }, o, o.total ? { pts: 0 } : {})); editar(id, [['vino', 20, 8000]], "estado='completada',descuento=0,es_mayorista=false,cliente_whatsapp='" + WA + "'"); assert.ok(anon(`UPDATE ventas SET puntos_ganados=200 WHERE id='${id}'`).ok); sinEfecto(id); assert.equal(pend(), 0); assert.equal(revisar().length, 0); assert.equal(resolver(id, { desc: true }).codigo, 'PU062', JSON.stringify(o)); } assert.equal(t.movs(WA, 'acumulacion'), 0);
});
test('4. editada al alza siendo elegible: puntos del estado final, sin cambiar la fecha', op, () => { const id = v160(); reloj(2); editar(id, [['vino', 40, 8000]]); assert.equal(ok(t.acreditar(id)).puntos, 400); assert.equal(t.cli().vence, lim(0)); });
test('4. eliminada antes de acreditarse: no acredita, no queda pendiente ni por revisar', op, () => { const id = v160(), b = antigua(); for (const x of [id, b]) assert.ok(anon(`DELETE FROM detalle_ventas WHERE venta_id='${x}'; DELETE FROM ventas WHERE id='${x}'`).ok); assert.equal(t.acreditar(id).codigo, 'PU010'); assert.equal(resolver(b).codigo, 'PU010'); assert.equal(pend() + revisar().length, 0); assert.equal(t.movs(WA, 'acumulacion'), 0); });
test('4. datos insuficientes tras editar: sin dato de descuento, precio menor, no comprobable, WhatsApp cambiado o detalle perdido exigen resolución documentada', op, () => {
  for (const [falta, fn] of [['sin_dato_descuento', id => editar(id, [['vino', 10, 8000, 'NULL']])], ['posible_descuento', id => editar(id, [['vino', 10, 7000]])], ['posible_descuento', id => editar(id, [['ron', 1, 90000]])], ['precio_no_comprobable', id => editar(id, [['cerveza6', 10, 8000, 0, true]])],
    ['whatsapp_cambiado', id => assert.ok(anon(`UPDATE ventas SET cliente_whatsapp='${WB}' WHERE id='${id}'`).ok)], ['detalle', id => assert.ok(anon(`DELETE FROM detalle_ventas WHERE venta_id='${id}'`).ok)], ['precio_no_comprobable', id => { editar(id, [['vino', 10, 8000]]); assert.ok(anon(`UPDATE detalle_ventas SET precio_unitario=8500,precio_total=85000 WHERE venta_id='${id}'; UPDATE ventas SET total=85000,subtotal=85000 WHERE id='${id}'`).ok); }]]) {
    t.semilla(); assert.ok(t.corte().ok); const id = v160(); fn(id); assert.equal(sinEfecto(id).codigo, 'REVISION', falta); const x = revisar(); assert.equal(x.length, 1, falta); assert.ok(x[0].faltan.includes(falta), falta + JSON.stringify(x[0].faltan)); assert.equal(pend(), 0);
    if (falta === 'detalle') assert.equal(resolver(id, { desc: true }).codigo, 'PU066'); else { if (/descuento|precio/.test(falta)) assert.equal(resolver(id).codigo, 'PU065'); const f = Number(x[0].puntos); assert.equal(ok(resolver(id, { desc: true })).acreditacion.puntos, f); assert.equal(t.cli().vence, lim(0)); assert.equal(t.cli(WB).puntos_saldo, 0); cuadra(); } }
});
test('4. venta antigua editada: cuenta su estado final y sigue exigiendo resolución', op, () => { const id = antigua({ total: 160000, prod: 'vino', precio: 160000 }); editar(id, [['vino', 10, 8000, 'NULL']], 'puntos_ganados=100'.replace('puntos_ganados', 'domicilio').replace('100', '0')); assert.equal(sinEfecto(id).codigo, 'REVISION'); assert.equal(ok(resolver(id, { desc: true })).acreditacion.puntos, 100); const b = antigua({ total: 160000, prod: 'vino', precio: 160000 }); editar(b, [['vino', 6, 8000, 'NULL']]); sinEfecto(b, /mínimo/); assert.equal(resolver(b, { desc: true }).codigo, 'PU062'); });
test('4. descartada por el administrador: no revive aunque luego se edite con datos completos', op, () => { const id = v160(); editar(id, [['vino', 10, 8000, 'NULL']]); ok(resolver(id, { d: 'descartar', wa: null, may: null })); editar(id, [['vino', 10, 8000]]); sinEfecto(id, /descartó/); assert.equal(pend(), 0); });
test('4. guardar sin cambios no exige revisión aunque la versión anterior borre el dato de descuento', op, () => { const id = v160(); editar(id, [['ron', 1, 160000, 'NULL']]); assert.equal(ok(t.acreditar(id)).puntos, 200); });
test('4. lo ya acreditado queda fuera: editar o repetir después no cambia puntos, saldo ni evidencia', op, () => { const id = v160(); ok(t.acreditar(id)); const s = t.cli(), l = t.uno('SELECT md5(string_agg(x::text,\'\')) FROM puntos_ventas x'); editar(id, [['vino', 1, 8000]]); assert.equal(ok(t.acreditar(id)).repetida, true); assert.deepEqual(t.cli(), s); assert.equal(t.uno('SELECT md5(string_agg(x::text,\'\')) FROM puntos_ventas x'), l); });
test('4. edición a medias (detalle borrado y aún no reescrito) y edición concurrente: nunca se acredita un estado incoherente', op, async () => {
  const id = v160(); assert.ok(anon(`DELETE FROM detalle_ventas WHERE venta_id='${id}'`).ok); assert.equal(sinEfecto(id).codigo, 'REVISION'); editar(id, [['vino', 10, 8000]]); assert.equal(pend(), 1);
  for (let i = 0; i < 4; i++) { t.semilla(); assert.ok(t.corte().ok); const v = v160(); const ed = pg.sqlAsync(`BEGIN; DELETE FROM detalle_ventas WHERE venta_id='${v}'; INSERT INTO detalle_ventas(venta_id,prod_id,producto_nombre,cantidad,precio_unitario,precio_total,desc_item) VALUES ('${v}','vino','x',10,8000,80000,0); SELECT pg_sleep(0.4); UPDATE ventas SET total=80000,subtotal=80000 WHERE id='${v}'; COMMIT;`, { rol: 'anon' }); await new Promise(r => setTimeout(r, i * 120)); const a = await pg.sqlAsync(K.sqlAcreditar(v), { rol: 'anon' }); const e = await ed; assert.ok(a.ok && e.ok, a.err + e.err); const p = t.num(`SELECT COALESCE(sum(puntos),0) FROM puntos_transacciones WHERE venta_id='${v}'`); assert.ok([200, 100].includes(p), String(p)); cuadra(); }
});

/* ================================================================ 5. REVERSION Y ACREDITACION TARDIA */
const vencidos = () => t.rpc("SELECT public.puntos_registrar_vencidos('lacava')");
/* dia 0 gana 1000; dia 5 canjea; dia 29 compra sin acreditar; dia 31 se revierte y parece vencido (devuelve 0) */
function caso(canje) { ok(t.acreditar(compra(0))); reloj(5); const x = ok(canje ? canje() : t.descuento(500)); const b = compra(29); reloj(31); assert.equal(ok(t.revertir(x.canje_id)).puntos_devueltos, 0); return { x, b }; }
const comps = () => t.uno("SELECT COALESCE(string_agg(puntos||':'||saldo_anterior||'>'||saldo_nuevo, ' '),'') FROM puntos_transacciones WHERE tipo='compensacion_reversion'");
test('5. periodo vigente: compensa los 500, quedan 2.000 disponibles, no cambia la fecha límite ni el historial', op, () => {
  for (const canje of [null, () => t.productos([{ prod_id: 'vino', cantidad: 1 }], 500)]) { t.semilla(); assert.ok(t.corte().ok); const { x, b } = caso(canje), h = t.uno("SELECT md5(string_agg(y::text,'' ORDER BY id)) FROM puntos_transacciones y"), ids = t.uno("SELECT string_agg(''''||id||'''',',') FROM puntos_transacciones"), inv = t.num("SELECT stock FROM inventario WHERE id='vino'");
    const r = ok(t.acreditar(b)); assert.equal(r.compensados, 500); assert.equal(t.cli().puntos_saldo, 2000); assert.equal(t.cli().vence, lim(29)); assert.equal(t.uno("SELECT md5(string_agg(y::text,'' ORDER BY id)) FROM puntos_transacciones y WHERE id IN (" + ids + ')'), h, 'historial intacto'); assert.equal(t.num("SELECT stock FROM inventario WHERE id='vino'"), inv, 'el inventario no se vuelve a mover');
    assert.equal(t.uno(`SELECT (canje_id='${x.canje_id}')||'|'||(venta_id='${b}')||'|'||op_clave FROM puntos_transacciones WHERE tipo='compensacion_reversion'`), 'true|true|comp-rev-' + x.canje_id); assert.equal(t.num(`SELECT puntos_canjeados_total FROM puntos_clientes WHERE whatsapp='${WA}'`), 800); cuadra(); assert.equal(ok(t.descuento(2000)).cliente.puntos_saldo, 0); cuadra(); }
});
test('5. periodo ya vencido al acreditar: conserva la corrección histórica y NO crea saldo utilizable', op, () => { const { b } = caso(); reloj(60); const r = ok(t.acreditar(b)); assert.equal(r.compensados, 500); assert.equal(t.cli().puntos_saldo, 0); assert.equal(t.cli().vence, null); assert.equal(t.movs(WA, 'compensacion_reversion'), 1); assert.equal(t.num("SELECT count(*) FROM puntos_transacciones WHERE op_clave LIKE 'vence-comp-%'"), 1); assert.equal(t.descuento(500).json.codigo, 'VENCIDO'); cuadra(); });
test('5. límite exacto: un microsegundo antes queda disponible; al cumplirse, no', op, () => { for (const [cuando, s] of [['2027-01-30 11:59:59.999999+00', 2000], ['2027-01-30 12:00:00+00', 0]]) { t.semilla(); assert.ok(t.corte().ok); const { b } = caso(); reloj(cuando); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, s, cuando); assert.equal(t.movs(WA, 'compensacion_reversion'), 1); cuadra(); } });
test('5. periodo vencido con OTRO periodo vigente: no suma al nuevo ni acorta su fecha', op, () => { const { b } = caso(); ok(t.acreditar(compra(70))); const s = t.cli(); reloj(71); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 1000); assert.equal(t.cli().vence, s.vence); assert.equal(t.movs(WA, 'compensacion_reversion'), 1); assert.equal(t.descuento(1500).json.codigo, 'INSUFICIENTE'); cuadra(); });
test('5. la compra tardía UNE dos periodos: la reversión hecha en el segundo se compensa', op, () => { ok(t.acreditar(compra(0))); reloj(5); const x = ok(t.descuento(500)); const b = compra(25); reloj(35); ok(t.acreditar(compra(35))); reloj(36); assert.equal(ok(t.revertir(x.canje_id)).puntos_devueltos, 0); const v = t.cli().vence; ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 3000); assert.equal(t.cli().vence, v); cuadra(); });
test('5. reversión realmente posterior al vencimiento: no se compensa (en el límite y después)', op, () => { for (const r of ['2027-01-30 12:00:00+00', dia(70)]) { t.semilla(); assert.ok(t.corte().ok); ok(t.acreditar(compra(0))); reloj(5); const x = ok(t.descuento(500)); const b = compra(29); reloj(r); ok(t.revertir(x.canje_id)); ok(t.acreditar(b)); assert.equal(comps(), '', r); assert.equal(t.cli().puntos_saldo, 0); cuadra(); } });
test('5. compra tardía posterior al vencimiento real: no demuestra nada y no compensa', op, () => { ok(t.acreditar(compra(0))); reloj(5); const x = ok(t.descuento(500)); reloj(31); ok(t.revertir(x.canje_id)); const b = compra(32); reloj(33); ok(t.acreditar(b)); assert.equal(comps(), ''); assert.equal(t.cli().puntos_saldo, 1000); cuadra(); });
test('5. lo canjeado se conserva: solo se compensa el canje revertido, una vez, y lo no revertido sigue descontado', op, () => { ok(t.acreditar(compra(0))); reloj(5); ok(t.descuento(500)); const x = ok(t.descuento(500)); const b = compra(29); reloj(31); ok(t.revertir(x.canje_id)); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 1500); cuadra(); });
test('5. canje anterior al corte: nunca se compensa', op, () => { ok(t.acreditar(compra(0))); reloj(31); ok(t.revertir('d0000000-0000-4000-8000-000000000002')); ok(t.acreditar(compra(29))); assert.equal(comps(), ''); cuadra(); });
test('5. reintentos y más acreditaciones tardías: una sola compensación', op, () => { const { b } = caso(), b2 = compra(20), b3 = compra(10); reloj(32); for (const y of [b, b, b2, b, b3, b2]) ok(t.acreditar(y)); assert.equal(t.movs(WA, 'compensacion_reversion'), 1); assert.equal(t.cli().puntos_saldo, 4000); vencidos(); cuadra(); reloj(80); vencidos(); assert.equal(t.cli().puntos_saldo, 0); ok(t.acreditar(compra(81))); assert.equal(t.movs(WA, 'compensacion_reversion'), 1); assert.equal(t.cli().puntos_saldo, 1000); cuadra(); });
test('5. compensada como vencida y después otra compra tardía demuestra que el periodo seguía: vuelve a contar, sin segunda compensación', op, () => { const { b } = caso(); const b2 = compra(50); reloj(60); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 0); ok(t.acreditar(b2)); assert.equal(t.movs(WA, 'compensacion_reversion'), 1); assert.equal(t.cli().puntos_saldo, 3000); assert.equal(t.cli().vence, lim(50)); cuadra(); });
test('5. tres canjes revertidos en momentos distintos: se compensan exactamente los que correspondían', op, () => { ok(t.acreditar(compra(0, { total: 1600000 }))); reloj(5); const a = ok(t.descuento(500)), c = ok(t.descuento(500)), d = ok(t.descuento(500)); reloj(6); ok(t.revertir(a.canje_id)); const b = compra(29); reloj(31); ok(t.revertir(c.canje_id)); reloj(62); ok(t.revertir(d.canje_id)); ok(t.acreditar(b)); assert.equal(t.num("SELECT count(*) FROM puntos_transacciones WHERE tipo='compensacion_reversion' AND canje_id='" + c.canje_id + "'"), 1); assert.equal(t.movs(WA, 'compensacion_reversion'), 1); assert.equal(t.cli().puntos_saldo, 0); cuadra(); });
test('5. concurrencia: acreditaciones repetidas, barrido, reversión y canje a la vez; una compensación y saldo exacto', op, async () => {
  for (let i = 0; i < 4; i++) { t.semilla(); assert.ok(t.corte().ok); ok(t.acreditar(compra(0))); reloj(5); const x = ok(t.descuento(500)); const b = compra(29), b2 = compra(28); reloj(31); const rs = await Promise.all([K.sqlAcreditar(b), K.sqlRevertir(x.canje_id, clave()), K.sqlAcreditar(b2), K.sqlAcreditar(b), "SELECT public.puntos_registrar_vencidos('lacava')", K.sqlRevertir(x.canje_id, clave())].map(q => pg.sqlAsync(q, { rol: 'anon' }))); assert.equal(rs.filter(r => r.ok).length, 5, JSON.stringify(rs.filter(r => !r.ok).map(r => r.err))); assert.equal(t.cli().puntos_saldo, 3000); assert.equal(t.num("SELECT COALESCE(sum(puntos),0) FROM puntos_transacciones WHERE canje_id='" + x.canje_id + "'"), 500, 'devolución + compensación = lo canjeado'); cuadra(); }
});
test('5. fallo inyectado en la compensación, su vencimiento o el saldo: nada queda a medias y el reintento completa', op, () => {
  for (const [tipo, d, s] of [['compensacion_reversion', 31, 2000], ['vencimiento', 60, 0], [null, 31, 2000]]) { t.semilla(); assert.ok(t.corte().ok); const { b } = caso(); reloj(d); const f = t.foto(); if (tipo) t.uno(`CREATE OR REPLACE FUNCTION prueba_c() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tipo='${tipo}' THEN RAISE EXCEPTION 'x' USING ERRCODE='XX999'; END IF; RETURN NEW; END $$; CREATE TRIGGER prueba_c BEFORE INSERT ON puntos_transacciones FOR EACH ROW EXECUTE FUNCTION prueba_c();`); else fallar('puntos_clientes', 'UPDATE'); const r = t.acreditar(b); if (tipo) t.uno('DROP TRIGGER prueba_c ON puntos_transacciones'); else quitar('puntos_clientes'); assert.equal(r.codigo, 'XX999'); assert.equal(t.foto(), f); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, s); assert.equal(t.movs(WA, 'compensacion_reversion'), 1); cuadra(); }
});
test('5. mediante cotización o resolución de una venta antigua: misma compensación', op, () => { let { b } = caso(() => t.descuento(500)); t.uno('UPDATE puntos_ventas SET es_mayorista=NULL'); assert.equal(t.acreditar(b).json.codigo, 'REVISION'); ok(resolver(b, { desc: true })); assert.equal(t.cli().puntos_saldo, 2000); assert.equal(t.movs(WA, 'compensacion_reversion'), 1); cuadra(); });
test('4. cada regla de la venta ORIGINAL rechaza por sí sola, aunque declare los puntos correctos y la edición deje un estado final impecable', op, () => {
  for (const [que, o, re] of [['mínimo', { total: 40000 }, /^la compra no llega al mínimo$/], ['crédito', { estado: 'credito' }, /^la venta no es de contado$/], ['descuento', { descuento: 5000 }, /^la venta tiene descuento$/], ['mayorista', { mayorista: true }, /^cliente mayorista$/], ['línea', { desc: 1000 }, /^algún producto tiene descuento$/]]) {
    t.semilla(); assert.ok(t.corte().ok); const id = t.venta(Object.assign({ total: 80000, fecha: dia(0) }, o)); assert.equal(t.num(`SELECT puntos_ganados - floor(total/800) FROM ventas WHERE id='${id}'`), 0, que);
    editar(id, [['vino', 20, 8000]], "estado='completada',descuento=0,es_mayorista=false"); assert.ok(anon(`UPDATE ventas SET puntos_ganados=200 WHERE id='${id}'`).ok);
    sinEfecto(id, re); assert.equal(pend(), 0, que); assert.equal(revisar().length, 0, que); assert.equal(resolver(id, { desc: true }).codigo, 'PU062', que); assert.equal(t.movs(WA, 'acumulacion'), 0, que);
  }
});
test('3. compra anterior al límite acreditada tarde sin vencimiento registrado: el historial no inventa un vencimiento ni una corrección', op, () => {
  ok(t.acreditar(compra(0))); const b = compra(29); reloj(31); ok(t.acreditar(b)); assert.equal(t.cli().puntos_saldo, 2000); assert.equal(tipos(), 'acumulacion:0>1000 acumulacion:1000>2000'); cuadra();
});
