'use strict';
/* Puntos 30 dias: instalacion, corte, vigencia, cotizaciones, canjes, reversion, concurrencia y fallos, en PostgreSQL TEMPORAL real.
   Instala un administrador SIN superusuario; las operaciones se hacen como anon (como produccion). */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const K = require('./comun-puntos.cjs');
const { crearAyudas, COT, COT2, ANA, clave: claveConv } = require('../hotfix-cotizaciones/pg/comun.cjs');
const { WA, WB, A, clave, lit } = K;
const SKIP = !K.disponible() && 'PostgreSQL portable no disponible';
let pg = null; const t = K.ayudas(() => pg), C = crearAyudas(() => pg);
const op = { skip: SKIP, timeout: 120000 };
before(() => { if (SKIP) return; pg = K.preparar(); t.instalar(); });
after(() => { if (pg) pg.detener(); });
beforeEach(() => { if (pg) t.semilla(); });
const activo = () => { const r = t.corte(); assert.ok(r.ok, r.err); };
const D1 = '2026-12-02 15:00:00-05', LIM = '2027-01-01 15:00:00-05', LIM_UTC = '2027-01-01 20:00:00';
const canjeHist = 'd0000000-0000-4000-8000-000000000002';
const pausa = ms => new Promise(r => setTimeout(r, ms));

/* ---------------------------------------------------------------- estructura y corte */
test('la estructura sola deja todo inerte: saldos intactos, la versión publicada sigue operando y nada nuevo opera', op, () => {
  assert.equal(t.cli().puntos_saldo, 1200);
  assert.ok(pg.sql(`UPDATE puntos_clientes SET puntos_saldo=700 WHERE whatsapp='${WA}'; INSERT INTO puntos_transacciones(cliente_whatsapp,tipo,puntos,saldo_anterior,saldo_nuevo) VALUES ('${WA}','canje',500,1200,700);
    UPDATE inventario SET stock=stock-1 WHERE id='vino'; INSERT INTO ventas(estado,total,metodo_pago) VALUES ('canje',0,'puntos'); UPDATE clientes_frecuentes SET puntos=5 WHERE id='${ANA}'; DELETE FROM puntos_transacciones WHERE cliente_whatsapp='${WB}';`, { rol: 'anon' }).ok);
  assert.equal(t.descuento(500).codigo, 'PU001'); assert.equal(t.productos([{ prod_id: 'vino', cantidad: 1 }], 500).codigo, 'PU001'); assert.equal(t.revertir(canjeHist).codigo, 'PU001');
  assert.equal(t.acreditar(t.venta()).json.codigo, 'INACTIVO');
  const r = C.convertir({ cot: COT2 }); assert.ok(r.ok, r.err); assert.equal(r.json.puntos_ganados, 100); assert.equal(t.num(`SELECT count(*) FROM puntos_transacciones WHERE tipo='acumulacion' AND descripcion LIKE '%cotización%'`), 0);
});
test('corte: ambos saldos en cero (también nulos y negativos), copia de los anteriores, un movimiento por saldo e historial idéntico', op, () => {
  pg.sql(`INSERT INTO puntos_clientes(nombre,whatsapp,puntos_saldo,ultima_actividad) VALUES ('Nulo','1',NULL,'2026-11-01'),('Neg','2',-50,'2026-11-01'),('Cero','3',0,'2026-11-01')`);
  const antes = t.uno(`SELECT md5(string_agg(to_jsonb(x)::text,'' ORDER BY id)) FROM puntos_transacciones x`);
  const r = t.corte(); assert.ok(r.ok, r.err); assert.match(r.err, /4 cliente\(s\) con 1450 puntos y 1 ficha\(s\) con 900 puntos en cero; 3 movimientos/);
  assert.equal(t.num(`SELECT count(*) FROM puntos_clientes WHERE puntos_saldo IS DISTINCT FROM 0`), 0); assert.equal(t.num(`SELECT count(*) FROM clientes_frecuentes WHERE id_licencia='lacava' AND puntos<>0`), 0);
  assert.equal(t.uno(`SELECT md5(string_agg(to_jsonb(x)::text,'' ORDER BY id)) FROM puntos_transacciones x WHERE tipo<>'reinicio'`), antes);
  assert.equal(t.uno(`SELECT string_agg(saldo_anterior||'>'||saldo_nuevo||'/'||puntos, ',' ORDER BY saldo_anterior) FROM puntos_transacciones WHERE tipo='reinicio'`), '-50>0/50,300>0/300,1200>0/1200');
  assert.equal(t.uno(`SELECT origen||':'||count(*)||':'||sum(saldo_anterior) FROM puntos_reinicio_saldos GROUP BY origen ORDER BY origen DESC`), 'programa:5:1450\nficha:1:900');
  assert.equal(t.uno(`SELECT puntos_ganados_total||'|'||puntos_canjeados_total FROM puntos_clientes WHERE whatsapp='${WA}'`), '2000|800', 'los totales históricos no cambian');
});
test('corte: no puede repetirse (ni a la vez) y la repetición no cambia nada', op, async () => {
  const rs = await Promise.all([0, 1].map(() => new Promise(res => setImmediate(() => res(pg.sqlAsync(require('node:fs').readFileSync(A('PUNTOS_30D_REINICIO.sql'), 'utf8'), { rol: 'supa_postgres' }))))));
  assert.equal(rs.filter(x => x.ok).length, 1); assert.match(rs.find(x => !x.ok).err, /ya se ejecutó|lock timeout/);
  const f = t.foto(), r = t.corte(); assert.equal(r.ok, false); assert.match(r.err, /ya se ejecutó/); assert.equal(t.foto(), f);
});
test('corte: rechaza sin modificar nada si hay ventas, movimientos o saldos desde las 00:00 del 1-dic Bogotá, o filas sin fecha; justo antes no', op, () => {
  for (const s of [`INSERT INTO ventas(total,created_at) VALUES (1,'2026-12-01 00:00:00-05')`, `INSERT INTO ventas(total,created_at) VALUES (1,NULL)`,
    `INSERT INTO puntos_transacciones(cliente_whatsapp,tipo,puntos,saldo_anterior,saldo_nuevo,created_at) VALUES ('${WA}','canje',1,1,0,'2026-12-01 05:00:00+00')`,
    `INSERT INTO puntos_transacciones(cliente_whatsapp,tipo,puntos,saldo_anterior,saldo_nuevo,created_at) VALUES ('${WA}','canje',1,1,0,NULL)`, `UPDATE puntos_clientes SET ultima_actividad='2026-12-01 08:00-05' WHERE whatsapp='${WA}'`]) {
    t.semilla(); t.uno(s); const f = t.foto(), r = t.corte();
    assert.equal(r.ok, false, s); assert.match(r.err, /decisión de Michel/); assert.equal(t.foto(), f); assert.equal(t.num('SELECT count(*) FROM puntos_programa') + t.num('SELECT count(*) FROM puntos_reinicios'), 0);
  }
  t.semilla(); t.uno(`INSERT INTO ventas(total,created_at) VALUES (1,'2026-11-30 23:59:59.999-05')`); assert.ok(t.corte().ok);
});
test('corte con operaciones en curso: espera a la venta sin confirmar y entonces se rechaza; la acumulación antigua que esperaba queda bloqueada', op, async () => {
  const v = pg.sqlAsync(`BEGIN; INSERT INTO ventas(id_cliente,total,estado) VALUES ('lacava',80000,'completada'); SELECT pg_sleep(1.5); COMMIT;`, { rol: 'anon' });
  await pausa(500); const r = t.corte(); await v; assert.equal(r.ok, false); assert.match(r.err, /1 venta/);
  t.semilla();
  /* un PATCH antiguo que llega durante el corte: espera el bloqueo y, al continuar, ya ve las protecciones */
  const corte = pg.sqlAsync(require('node:fs').readFileSync(A('PUNTOS_30D_REINICIO.sql'), 'utf8').replace(/COMMIT;\s*$/, 'SELECT pg_sleep(1.5); COMMIT;'), { rol: 'supa_postgres' });
  await pausa(500);
  const old = await pg.sqlAsync(`UPDATE puntos_clientes SET puntos_saldo=1300 WHERE whatsapp='${WA}'`, { rol: 'anon' }); const c = await corte;
  assert.ok(c.ok, c.err); assert.equal(old.codigo, 'PU090'); assert.equal(t.cli().puntos_saldo, 0);
});
test('corte: un fallo a mitad deshace todo', op, () => {
  t.uno(`CREATE FUNCTION prueba_corte() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falla inyectada' USING ERRCODE='XX999'; END $$; CREATE TRIGGER prueba_corte BEFORE UPDATE ON clientes_frecuentes FOR EACH ROW EXECUTE FUNCTION prueba_corte();`);
  const f = t.foto(), r = t.corte(); t.uno('DROP TRIGGER prueba_corte ON clientes_frecuentes; DROP FUNCTION prueba_corte();');
  assert.equal(r.codigo, 'XX999'); assert.equal(t.foto(), f); assert.equal(t.num('SELECT count(*) FROM puntos_reinicios') + t.num('SELECT count(*) FROM puntos_programa'), 0);
});

/* ---------------------------------------------------------------- vigencia */
test('compra elegible: acredita y vence a las 720 horas exactas (hora mostrada en America/Bogota)', op, () => {
  activo(); const r = t.comprar(D1); assert.equal(r.puntos, 100); assert.equal(r.cliente.puntos_saldo, 100); assert.equal(r.cliente.vence_bogota, '2027-01-01 15:00:00'); assert.equal(t.cli().vence, LIM_UTC);
});
test('justo antes se canjea; exactamente en el límite y después ya no (descuento, productos y consulta)', op, () => {
  for (const [cuando, ok] of [['2027-01-01 14:59:59.999999-05', true], [LIM, false], ['2027-01-01 15:00:00.000001-05', false]]) for (const tipo of ['desc', 'prod']) {
    t.semilla(); activo(); t.comprar(D1, { total: 800000 }); t.reloj(cuando);
    assert.equal(t.rpc(`SELECT public.puntos_consultar('lacava','${WA}')`).json[0].puntos_saldo, ok ? 1000 : 0);
    const r = tipo === 'desc' ? t.descuento(500) : t.productos([{ prod_id: 'vino', cantidad: 1 }], 500); assert.ok(r.ok, r.err);
    assert.equal(r.json.ok, ok, cuando + tipo); if (!ok) { assert.equal(r.json.codigo, 'VENCIDO'); assert.equal(t.movs(WA, 'vencimiento'), 1); assert.equal(t.movs(WA, 'canje'), 0); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 20); assert.equal(t.num(`SELECT count(*) FROM ventas WHERE estado='canje'`), 1); }
    assert.equal(t.cli().puntos_saldo, ok ? 500 : 0);
  }
});
test('el vencimiento se registra una sola vez, aunque se intente muchas veces y a la vez', op, async () => {
  activo(); t.comprar(D1, { total: 800000 }); t.reloj('2027-01-05 00:00-05');
  await Promise.all([...Array(4)].map(() => pg.sqlAsync(`SELECT public.puntos_registrar_vencidos('lacava')`, { rol: 'anon' })).concat([pg.sqlAsync(K.sqlDescuento(500, clave()), { rol: 'anon' })]));
  t.descuento(500); t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`);
  assert.equal(t.movs(WA, 'vencimiento'), 1); assert.equal(t.uno(`SELECT puntos||'|'||saldo_anterior||'|'||saldo_nuevo FROM puntos_transacciones WHERE tipo='vencimiento'`), '1000|1000|0');
});
test('una compra elegible renueva TODO el saldo otros 30 días', op, () => {
  activo(); t.comprar(D1, { total: 800000 }); const r = t.comprar('2026-12-31 23:00:00-05'); assert.equal(r.cliente.puntos_saldo, 1100); assert.equal(t.cli().vence, '2027-01-31 04:00:00'); assert.equal(t.cli().ciclo, 1);
  t.reloj('2027-01-20 00:00-05'); assert.equal(t.descuento(1000).json.ok, true);
});
test('no renuevan ni acreditan: crédito, descuento de factura o por línea, mayorista, sin WhatsApp, bajo el mínimo, versión antigua, detalle o total incoherentes', op, () => {
  activo(); t.comprar(D1, { total: 800000 }); const antes = JSON.stringify(t.cli());
  for (const [n, o] of [['crédito', { estado: 'credito' }], ['descuento', { descuento: 5000 }], ['línea', { desc: 1000 }], ['mayorista', { mayorista: true }], ['sin WhatsApp', { wa: null }], ['bajo mínimo', { total: 49999 }],
    ['mayorista sin informar', { mayorista: null }], ['línea sin informar', { desc: null }], ['sin detalle', { det: false }], ['sin puntos declarados', { pts: 0 }], ['puntos inflados', { pts: 500 }], ['canje', { estado: 'otro' }]]) {
    t.reloj('2026-12-20 10:00-05'); const r = t.acreditar(t.venta(Object.assign({ fecha: '2026-12-20 10:00-05' }, o)));
    assert.ok(r.ok, n + r.err); assert.equal(r.json.ok, false, n); assert.equal(r.json.codigo, /sin informar|sin detalle/.test(n) ? 'REVISION' : 'NO_ELEGIBLE', n); assert.equal(JSON.stringify(t.cli()), antes, n);
  }
  assert.equal(t.movs(WA, 'acumulacion'), 1);
});
test('reglas de acumulación conservadas: mínimo exacto, 1 punto por $800 hacia abajo, domicilio y bolsa cuentan en el total', op, () => {
  activo(); assert.equal(t.comprar(D1, { total: 50000 }).puntos, 62); assert.equal(t.comprar(D1, { total: 80799 }).puntos, 100); assert.equal(t.comprar(D1, { total: 60000, dom: 8000, bolsa: 500 }).puntos, 75);
});
test('canje, reversión y registro de cliente no renuevan', op, () => {
  activo(); t.comprar(D1, { total: 1600000 }); t.reloj('2026-12-20 10:00-05');
  const a = t.descuento(500), b = t.productos([{ prod_id: 'vino', cantidad: 1 }], 500); t.revertir(a.json.canje_id); t.revertir(b.json.canje_id);
  assert.ok(pg.sql(`UPDATE puntos_clientes SET nombre='Ana P.' WHERE whatsapp='${WA}'`, { rol: 'anon' }).ok);
  assert.equal(t.cli().vence, LIM_UTC); assert.equal(t.cli().puntos_saldo, 2000);
});
test('compra posterior al vencimiento: primero vence lo anterior y solo quedan los puntos nuevos', op, () => {
  activo(); t.comprar(D1, { total: 800000 }); const r = t.comprar(LIM); assert.equal(r.vencidos, 1000); assert.equal(r.cliente.puntos_saldo, 100); assert.equal(t.cli().ciclo, 2);
  assert.equal(t.uno(`SELECT string_agg(tipo||':'||saldo_anterior||'>'||saldo_nuevo, ' ' ORDER BY created_at) FROM puntos_transacciones WHERE cliente_whatsapp='${WA}' AND created_at>='2026-12-01 00:00-05' AND tipo<>'reinicio'`), 'acumulacion:0>1000 vencimiento:1000>0 acumulacion:0>100');
});
test('acreditación tardía: no reduce la vigencia de una compra posterior y no cuenta dos veces', op, () => {
  activo(); t.reloj(D1); const vieja = t.venta({ fecha: D1 }); t.comprar('2026-12-10 10:00-05', { total: 800000 }); const v = t.cli().vence;
  t.reloj('2026-12-12 10:00-05'); assert.equal(t.acreditar(vieja).json.cliente.puntos_saldo, 1100); assert.equal(t.cli().vence, v);
  const r = t.acreditar(vieja); assert.equal(r.json.repetida, true); assert.equal(t.cli().puntos_saldo, 1100);
});
test('acreditación tardía cuando sus puntos ya habrían vencido: se registran y vencen, sin tocar el ciclo vigente', op, () => {
  activo(); t.reloj(D1); const vieja = t.venta({ fecha: D1 }); t.comprar('2027-01-10 10:00-05', { total: 800000 }); const antes = t.cli();
  assert.ok(t.acreditar(vieja).json.ok); assert.deepEqual(Object.assign(t.cli(), { ciclo: 0 }), Object.assign(antes, { ciclo: 0 })); assert.equal(t.movs(WA, 'vencimiento'), 1);
  t.semilla(); activo(); t.reloj(D1); const sola = t.venta({ fecha: D1 }); t.reloj('2027-02-10 10:00-05'); assert.ok(t.acreditar(sola).json.ok); assert.equal(t.cli().puntos_saldo, 0); assert.equal(t.descuento(500).json.codigo, 'VENCIDO');
});
test('acreditación tardía de una compra ANTERIOR al vencimiento: el saldo no venció y conserva la fecha de esa compra', op, () => {
  activo(); t.comprar(D1, { total: 800000 }); t.reloj('2026-12-31 10:00-05'); const tarde = t.venta({ fecha: '2026-12-31 10:00-05' }); t.reloj('2027-01-03 10:00-05');
  const r = t.acreditar(tarde); assert.equal(r.json.cliente.puntos_saldo, 1100); assert.equal(r.json.vencidos, 0); assert.equal(t.movs(WA, 'vencimiento'), 0); assert.equal(t.cli().vence, '2027-01-30 15:00:00');
});
test('una venta anterior al corte no acredita, y una fecha futura no alarga la vigencia', op, () => {
  const previa = t.venta(); t.uno(`UPDATE ventas SET created_at='2026-11-30 23:59:59-05' WHERE id='${previa}'`); activo(); assert.equal(t.acreditar(previa).json.motivo, 'la venta es anterior al reinicio');
  t.reloj(D1); const v = t.venta(); assert.ok(pg.sql(`UPDATE ventas SET created_at='2030-01-01' WHERE id='${v}'`, { rol: 'anon' }).ok); t.acreditar(v); assert.equal(t.cli().vence, LIM_UTC, 'la fecha es la sellada por la base, no created_at');
});
test('pendientes: la venta cuya acreditación se perdió aparece y desaparece al acreditarla', op, () => {
  activo(); const id = t.venta(); t.venta({ mayorista: true, pts: 0 }); let p = t.rpc(`SELECT public.puntos_pendientes('lacava')`).json; assert.deepEqual(p.map(x => x.venta_id), [id]);
  t.acreditar(id); p = t.rpc(`SELECT public.puntos_pendientes('lacava')`).json; assert.equal(p.length, 0);
});

/* ---------------------------------------------------------------- cotizaciones */
test('cotización elegible: acredita y renueva dentro de la conversión, una sola vez (reintento incluido)', op, () => {
  activo(); const k = claveConv(); const r = C.convertir({ cot: COT2, clave: k }); assert.ok(r.ok, r.err); assert.equal(r.json.puntos_ganados, 100); assert.equal(t.cli().puntos_saldo, 100);
  assert.equal(t.uno(`SELECT extract(epoch FROM p.vence_at - v.created_at)::int FROM puntos_clientes p, ventas v WHERE p.whatsapp='${WA}' AND v.cotizacion_id='${COT2}'`), String(720 * 3600)); assert.equal(t.movs(WA, 'acumulacion'), 1);
  const r2 = C.convertir({ cot: COT2, clave: k }); assert.equal(r2.json.repetida, true); assert.equal(t.acreditar(r.json.venta_id).json.repetida, true);
  assert.equal(t.cli().puntos_saldo, 100); assert.equal(t.movs(WA, 'acumulacion'), 1);
  assert.deepEqual(Object.keys(r.json).sort(), ['abono', 'cartera_id', 'estado', 'metodo_pago', 'numero_venta', 'ok', 'puntos_ganados', 'repetida', 'saldo_pendiente', 'total', 'venta_id', 'verificada'], 'contrato sin cambios');
});
test('cotización no elegible: descuento por línea, crédito, mayorista o sin WhatsApp convierte igual y no acredita', op, () => {
  for (const a of [{ cot: COT }, { cot: COT2, pago: { tipo: 'credito', plazo: 30 } }, { cot: COT2, pago: { tipo: 'efectivo', mayorista: true } }, { cot: 'c0c0c0c0-0000-4000-8000-000000000003', cliente: null }]) {
    t.semilla(); activo(); if (a.cliente === null) t.uno(`UPDATE cotizaciones SET items=jsonb_set(items,'{0,tipo}','"emp"') WHERE id='${a.cot}'`); const r = C.convertir(a); assert.ok(r.ok, r.err); assert.equal(r.json.puntos_ganados, 0); assert.equal(t.cli().puntos_saldo, 0); assert.equal(t.movs(WA, 'acumulacion'), 0);
  }
  t.semilla(); activo(); assert.equal(C.convertir({ cot: COT2, pago: { tipo: 'efectivo', mayorista: 'si' } }).codigo, 'CV040');
});
test('cotización: renueva el saldo existente y misma clave con otro mayorista se rechaza', op, () => {
  activo(); t.comprar(D1, { total: 800000 }); t.reloj(null); const k = claveConv(); assert.ok(C.convertir({ cot: COT2, clave: k }).ok); assert.equal(t.cli().puntos_saldo, 1100);
  assert.equal(C.convertir({ cot: COT2, clave: k, pago: { tipo: 'efectivo', mayorista: true } }).codigo, 'CV020');
});
test('cotización: si la acreditación falla se deshace TODA la conversión; dos conversiones a la vez acreditan una vez', op, async () => {
  activo(); const f = t.foto();
  for (const tabla of ['puntos_transacciones', 'puntos_clientes']) { fallar(tabla, tabla === 'puntos_clientes' ? 'UPDATE' : 'INSERT'); const r = C.convertir({ cot: COT2 }); quitar(tabla); assert.equal(r.codigo, 'XX999'); assert.equal(t.foto(), f, tabla); }
  const rs = await Promise.all([0, 1].map(() => pg.sqlAsync(C.llamada({ cot: COT2 }).sql, { rol: 'anon' }))); assert.equal(rs.filter(x => x.ok).length, 1); assert.equal(t.movs(WA, 'acumulacion'), 1); assert.equal(t.cli().puntos_saldo, 100);
});

/* ---------------------------------------------------------------- canjes */
test('canje por descuento: múltiplos de 500, idempotente y la clave no se reutiliza con otros datos', op, () => {
  activo(); t.comprar(D1, { total: 1600000 }); t.reloj('2026-12-03'); for (const n of [0, 499, 750, -500]) assert.equal(t.descuento(n).codigo, 'PU030');
  const k = clave(), r = t.descuento(1000, k); assert.equal(r.json.ok, true); assert.equal(r.json.valor, 16000); assert.equal(r.json.cliente.puntos_saldo, 1000);
  assert.equal(t.descuento(1000, k).json.repetida, true); assert.equal(t.descuento(500, k).codigo, 'PU020'); assert.equal(t.descuento(1000, k, WB).codigo, 'PU020'); assert.equal(t.cli().puntos_saldo, 1000);
  assert.equal(t.descuento(1500).json.codigo, 'INSUFICIENTE'); assert.equal(t.descuento(500, 'x').codigo, 'PU002'); assert.equal(t.descuento(500, null, '999').codigo, 'PU011'); assert.equal(t.uno(`SELECT saldo_anterior||'>'||saldo_nuevo FROM puntos_transacciones WHERE op_clave='${k}'`), '2000>1000');
});
test('canje por productos: venta, detalle, inventario, gasto y puntos en una transacción, con valores de la base', op, () => {
  activo(); t.comprar(D1, { total: 1600000 }); t.reloj('2026-12-03 10:00-05'); t.uno(`INSERT INTO canje_puntos_config(producto_id,valor_puntos) VALUES ('gin',700)`);
  const items = [{ prod_id: 'vino', cantidad: 2 }, { prod_id: 'gin', cantidad: 1 }], k = clave(), r = t.productos(items, 1700, k); assert.equal(r.json.ok, true, JSON.stringify(r.json || r.err)); assert.equal(r.json.cliente.puntos_saldo, 300);
  assert.equal(t.uno(`SELECT estado||metodo_pago||total||cliente_whatsapp FROM ventas WHERE id='${r.json.venta_id}'`), 'canjepuntos0' + WA); assert.equal(t.num(`SELECT count(*) FROM detalle_ventas WHERE venta_id='${r.json.venta_id}'`), 2);
  assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 18); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='gin'`), 2); assert.equal(t.num(`SELECT valor FROM gastos WHERE descripcion LIKE '%${r.json.venta_id}%' AND categoria='Fidelización'`), 19000);
  assert.equal(t.productos(items, 1700, k).json.repetida, true); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 18); assert.equal(t.productos(items, 1600, k).codigo, 'PU020');
});
test('canje por productos: rechazos sin efectos (valor distinto, sin stock, producto inexistente, repetido, cantidades)', op, () => {
  activo(); t.comprar(D1, { total: 8000000 }); t.reloj('2026-12-03'); const f = t.foto();
  for (const [i, p, c] of [[[{ prod_id: 'vino', cantidad: 1 }], 400, 'PU034'], [[{ prod_id: 'gin', cantidad: 4 }], 4000, 'PU033'], [[{ prod_id: 'nada', cantidad: 1 }], 1, 'PU032'], [[{ prod_id: 'ajeno', cantidad: 1 }], 63, 'PU032'],
    [[{ prod_id: 'vino', cantidad: 1 }, { prod_id: 'vino', cantidad: 1 }], 1000, 'PU031'], [[{ prod_id: 'vino', cantidad: 0 }], 0, 'PU031'], [[{ prod_id: 'vino', cantidad: -1 }], -500, 'PU031'], [[{ prod_id: 'vino', cantidad: 1.5 }], 750, 'PU031'], [[], 0, 'PU031'], [[{ prod_id: 'vino', cantidad: 1 }], null, 'PU034']]) {
    assert.equal(t.productos(i, p).codigo, c, JSON.stringify(i)); assert.equal(t.foto(), f);
  }
});
/* ---------------------------------------------------------------- reversion */
test('reversión del ciclo vigente: devuelve puntos e inventario, retira venta y gasto, conserva el canje y no amplía la vigencia', op, () => {
  activo(); t.comprar(D1, { total: 800000 }); t.reloj('2026-12-20 10:00-05'); const a = t.productos([{ prod_id: 'vino', cantidad: 2 }], 1000).json, k = clave(), r = t.revertir(a.canje_id, k);
  assert.equal(r.json.puntos_devueltos, 1000); assert.equal(t.cli().puntos_saldo, 1000); assert.equal(t.cli().vence, LIM_UTC); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 20);
  assert.equal(t.num(`SELECT count(*) FROM ventas WHERE id='${a.venta_id}'`) + t.num(`SELECT count(*) FROM detalle_ventas WHERE venta_id='${a.venta_id}'`) + t.num(`SELECT count(*) FROM gastos WHERE descripcion LIKE '%${a.venta_id}%'`), 0);
  assert.equal(t.num(`SELECT count(*) FROM puntos_transacciones WHERE id='${a.canje_id}' AND tipo='canje'`), 1); assert.equal(t.movs(WA, 'devolucion'), 1); assert.equal(t.num(`SELECT puntos_canjeados_total FROM puntos_clientes WHERE whatsapp='${WA}'`), 800);
  assert.equal(t.revertir(a.canje_id, k).json.repetida, true); assert.equal(t.revertir(a.canje_id).codigo, 'PU013'); assert.equal(t.cli().puntos_saldo, 1000);
});
test('reversión de un ciclo vencido (exactamente en el límite y con ciclo nuevo): revierte todo menos los puntos', op, () => {
  for (const nuevo of [false, true]) {
    t.semilla(); activo(); t.comprar(D1, { total: 800000 }); const a = t.productos([{ prod_id: 'vino', cantidad: 1 }], 500).json; t.reloj(LIM); if (nuevo) t.comprar(LIM); const antes = nuevo ? t.cli() : null;
    const r = t.revertir(a.canje_id); assert.equal(r.json.ok, true); assert.equal(r.json.puntos_devueltos, 0); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 20); assert.equal(t.num(`SELECT count(*) FROM ventas WHERE id='${a.venta_id}'`), 0);
    if (nuevo) assert.deepEqual(t.cli(), antes); else assert.equal(t.cli().puntos_saldo, 0);
    assert.match(t.uno(`SELECT descripcion FROM puntos_transacciones WHERE tipo='devolucion'`), /sin devolver 500 pts/);
  }
});
test('reversión de un canje anterior al corte: devuelve inventario, conserva el movimiento y no devuelve puntos (aunque haya ciclo vigente)', op, () => {
  activo(); t.comprar(D1, { total: 800000 }); const r = t.revertir(canjeHist); assert.equal(r.json.puntos_devueltos, 0); assert.equal(r.json.lineas[0].cantidad, 1); assert.equal(r.json.gastos_revertidos, 1); assert.equal(t.cli().puntos_saldo, 1000);
  assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 21); assert.equal(t.num(`SELECT count(*) FROM puntos_transacciones WHERE id='${canjeHist}'`), 1);
});
test('reversión: una compra que renovó el mismo ciclo permite devolver los puntos', op, () => {
  activo(); t.comprar(D1, { total: 800000 }); const a = t.descuento(500).json; t.comprar('2026-12-31 10:00-05'); t.reloj('2027-01-15'); assert.equal(t.revertir(a.canje_id).json.puntos_devueltos, 500); assert.equal(t.cli().puntos_saldo, 1100);
});

/* ---------------------------------------------------------------- concurrencia */
const par = (...s) => Promise.all(s.map(x => pg.sqlAsync(x, { rol: 'anon' })));
test('dos canjes a la vez del mismo saldo: solo uno', op, async () => {
  for (let i = 0; i < 4; i++) { t.semilla(); activo(); t.comprar(D1, { total: 800000 }); t.reloj('2026-12-03');
    const rs = await par(K.sqlDescuento(1000, clave()), K.sqlProductos([{ prod_id: 'vino', cantidad: 2 }], 1000, clave())); assert.equal(rs.filter(r => r.ok && JSON.parse(r.out).ok).length, 1); assert.equal(t.cli().puntos_saldo, 0); }
});
test('misma clave enviada a la vez (doble clic): un solo canje y la misma respuesta', op, async () => {
  activo(); t.comprar(D1, { total: 1600000 }); t.reloj('2026-12-03'); const k = clave(), s = K.sqlProductos([{ prod_id: 'vino', cantidad: 1 }], 500, k), rs = await par(s, s, s); assert.ok(rs.every(r => r.ok), JSON.stringify(rs)); assert.equal(new Set(rs.map(r => JSON.parse(r.out).canje_id)).size, 1); assert.equal(t.cli().puntos_saldo, 1500);
});
test('compra frente a canje, acreditación repetida a la vez y reversión a la vez: saldo exacto', op, async () => {
  activo(); t.comprar(D1, { total: 800000 }); t.reloj('2026-12-03'); const id = t.venta({ fecha: '2026-12-03' });
  let rs = await par(K.sqlAcreditar(id), K.sqlDescuento(1000, clave()), K.sqlAcreditar(id)); assert.ok(rs.every(r => r.ok)); assert.equal(t.cli().puntos_saldo, 100); assert.equal(t.movs(WA, 'acumulacion'), 2);
  const c = t.uno(`SELECT id FROM puntos_transacciones WHERE tipo='canje' AND ciclo=1`); rs = await par(K.sqlRevertir(c, clave()), K.sqlRevertir(c, clave())); assert.equal(rs.filter(r => r.ok).length, 1); assert.equal(t.cli().puntos_saldo, 1100);
});
test('primera compra de un cliente nuevo desde dos equipos: una ficha de puntos y ambos acreditan', op, async () => {
  activo(); t.reloj(D1); const a = t.venta({ wa: '777', fecha: D1 }), b = t.venta({ wa: '777', fecha: D1 }); const rs = await par(K.sqlAcreditar(a), K.sqlAcreditar(b)); assert.ok(rs.every(r => r.ok), JSON.stringify(rs)); assert.equal(t.cli('777').puntos_saldo, 200);
});
test('vencimiento frente a canje que espera el bloqueo: la hora se mide al obtenerlo', op, async () => {
  activo(); t.comprar(D1, { total: 800000 }); t.reloj('2027-01-01 14:59:59-05'); const b = pg.sqlAsync(`BEGIN; SELECT 1 FROM puntos_clientes WHERE whatsapp='${WA}' FOR UPDATE; SELECT pg_sleep(1); COMMIT;`); await pausa(300);
  const p = pg.sqlAsync(K.sqlDescuento(500, clave()), { rol: 'anon' }); await pausa(200); t.reloj(LIM); const r = await p; await b; assert.equal(JSON.parse(r.out).codigo, 'VENCIDO');
});
test('cotización y canje de los mismos productos y cliente a la vez: sin interbloqueo ni estados a medias', op, async () => {
  for (let i = 0; i < 4; i++) { t.semilla(); activo(); t.comprar(D1, { total: 8000000 }); t.reloj(null); t.uno(`UPDATE inventario SET stock=1 WHERE id='ron'`);
    const rs = await par(C.llamada({ cot: COT2 }).sql, K.sqlProductos([{ prod_id: 'ron', cantidad: 1 }, { prod_id: 'vino', cantidad: 1 }], 5500, clave())); assert.equal(rs.filter(r => r.ok).length, 1); assert.ok(!rs.some(r => r.codigo === '40P01')); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='ron'`), 0); assert.equal(t.num(`SELECT min(stock) FROM inventario`), 0); }
});
test('tiempo de espera: si el cliente está ocupado se rechaza con un mensaje claro y sin efectos', op, async () => {
  activo(); t.comprar(D1, { total: 800000 }); t.reloj('2026-12-03'); const f = t.foto(), b = pg.sqlAsync(`BEGIN; SELECT 1 FROM puntos_clientes WHERE whatsapp='${WA}' FOR UPDATE; SELECT pg_sleep(4.5); COMMIT;`); await pausa(400); const r = await pg.sqlAsync(K.sqlDescuento(500, clave()), { rol: 'anon' }); assert.equal(r.codigo, 'PU050'); await b; assert.equal(t.foto(), f);
});

/* ---------------------------------------------------------------- fallos inyectados */
function fallar(tabla, ev) { t.uno(`CREATE OR REPLACE FUNCTION prueba_f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falla inyectada' USING ERRCODE='XX999'; END $$; CREATE TRIGGER prueba_f BEFORE ${ev} ON ${tabla} FOR EACH ROW EXECUTE FUNCTION prueba_f();`); }
function quitar(tabla) { t.uno(`DROP TRIGGER prueba_f ON ${tabla}`); }
test('fallos inyectados en cada escritura de acreditación, canjes, vencimiento y reversión: nada queda a medias', op, () => {
  activo(); t.comprar(D1, { total: 1600000 }); t.reloj('2026-12-03'); const a = t.productos([{ prod_id: 'vino', cantidad: 1 }], 500).json, v = t.venta({ fecha: '2026-12-03' }), vNueva = t.venta({ fecha: '2026-12-03', wa: '888' }), f = t.foto();
  const casos = [['puntos_transacciones', 'INSERT', () => t.acreditar(v)], ['puntos_clientes', 'UPDATE', () => t.acreditar(v)], ['puntos_clientes', 'INSERT', () => t.acreditar(vNueva)], ['puntos_transacciones', 'INSERT', () => t.descuento(500)], ['puntos_clientes', 'UPDATE', () => t.descuento(500)]];
  for (const [tb, ev] of [['ventas', 'INSERT'], ['detalle_ventas', 'INSERT'], ['inventario', 'UPDATE'], ['gastos', 'INSERT'], ['puntos_clientes', 'UPDATE'], ['puntos_transacciones', 'INSERT']]) casos.push([tb, ev, () => t.productos([{ prod_id: 'vino', cantidad: 1 }], 500)]);
  for (const [tb, ev] of [['inventario', 'UPDATE'], ['detalle_ventas', 'DELETE'], ['ventas', 'DELETE'], ['gastos', 'DELETE'], ['puntos_clientes', 'UPDATE'], ['puntos_transacciones', 'INSERT']]) casos.push([tb, ev, () => t.revertir(a.canje_id)]);
  for (const [tb, ev, fn] of casos) { fallar(tb, ev); const r = fn(); quitar(tb); assert.equal(r.codigo, 'XX999', tb + ev); assert.equal(t.foto(), f, tb + ev); }
  t.reloj('2027-02-01'); for (const [tb, ev] of [['puntos_transacciones', 'INSERT'], ['puntos_clientes', 'UPDATE']]) { fallar(tb, ev); const r = t.rpc(`SELECT public.puntos_registrar_vencidos('lacava')`); quitar(tb); assert.equal(r.codigo, 'XX999'); assert.equal(t.foto(), f); }
});

/* ---------------------------------------------------------------- protecciones frente a versiones antiguas */
test('escrituras antiguas directas (anon y authenticated): todas rechazadas y sin efecto', op, () => {
  activo(); const c = t.comprar(D1, { total: 800000 }); t.reloj('2026-12-03'); const a = t.productos([{ prod_id: 'vino', cantidad: 1 }], 500).json, f = t.foto();
  for (const rol of ['anon', 'authenticated']) for (const s of [`UPDATE puntos_clientes SET puntos_saldo=5000 WHERE whatsapp='${WA}'`, `UPDATE puntos_clientes SET vence_at='2030-01-01' WHERE whatsapp='${WA}'`, `UPDATE puntos_clientes SET whatsapp='1' WHERE whatsapp='${WA}'`,
    `INSERT INTO puntos_clientes(nombre,whatsapp,puntos_saldo) VALUES ('x','9',100)`, `INSERT INTO puntos_transacciones(cliente_whatsapp,tipo,puntos,saldo_anterior,saldo_nuevo) VALUES ('${WA}','acumulacion',1,0,1)`, `INSERT INTO puntos_transacciones(cliente_whatsapp,tipo,puntos,saldo_anterior,saldo_nuevo) VALUES ('${WA}','canje',1,1,0)`,
    `DELETE FROM puntos_transacciones WHERE cliente_whatsapp='${WA}'`, `UPDATE puntos_transacciones SET puntos=1`, `DELETE FROM puntos_clientes WHERE whatsapp='${WA}'`, `TRUNCATE puntos_transacciones`, `TRUNCATE puntos_clientes`]) {
    const r = pg.sql(s, { rol }); assert.equal(r.codigo, 'PU090', rol + s + r.err); assert.equal(t.foto(), f, s);
  }
  for (const s of [`INSERT INTO ventas(estado,total,metodo_pago) VALUES ('canje',0,'puntos')`, `INSERT INTO ventas(total,metodo_pago) VALUES (0,'puntos')`, `UPDATE ventas SET estado='completada' WHERE id='${a.venta_id}'`, `DELETE FROM ventas WHERE id='${a.venta_id}'`, `DELETE FROM ventas WHERE id='${c.id}'`,
    `UPDATE inventario SET stock=0 WHERE id='vino'`, `INSERT INTO gastos(id_licencia,fecha,categoria,descripcion,valor) VALUES ('lacava',now(),'Fidelización','Fidelización - Canje de puntos: x [canje:]',1)`, `DELETE FROM clientes_frecuentes WHERE id='${ANA}'`]) { assert.equal(pg.sql(s, { rol: 'anon' }).codigo, 'PU090', s); assert.equal(t.foto(), f, s); }
  for (const s of [`DELETE FROM detalle_ventas WHERE venta_id='${a.venta_id}'`, `UPDATE detalle_ventas SET cantidad=9 WHERE venta_id='${a.venta_id}'`, `INSERT INTO detalle_ventas(venta_id,producto_nombre,cantidad,precio_unitario,precio_total) VALUES ('${a.venta_id}','x',1,0,0)`, `UPDATE detalle_ventas SET venta_id='${a.venta_id}' WHERE venta_id='${c.id}'`, `UPDATE ventas SET total=5 WHERE id='${a.venta_id}'`]) { assert.equal(pg.sql(s, { rol: 'anon' }).codigo, 'PU090', s); assert.equal(t.foto(), f, s); }
  assert.equal(pg.sql(`DELETE FROM puntos_transacciones`, { rol: 'supa_postgres' }).codigo, 'PU090', 'el historial es de solo añadir también para el administrador');
});
test('operación normal intacta con las protecciones activas', op, () => {
  activo(); t.comprar(D1, { total: 800000 }); const ok = s => { const r = pg.sql(s, { rol: 'anon' }); assert.ok(r.ok, s + r.err); };
  ok(`UPDATE inventario SET stock=stock-1, uds_sueltas=uds_sueltas WHERE id='vino'`); ok(`UPDATE inventario SET precio_costo=1 WHERE id='vino'`); ok(`UPDATE inventario SET oculto=true WHERE id='vino'`); ok(`INSERT INTO inventario(id,nombre,stock) VALUES ('nuevo','N',3)`);
  ok(`INSERT INTO gastos(id_licencia,fecha,categoria,descripcion,valor) VALUES ('lacava',now(),'Fidelización','Regalo a cliente',1)`);
  ok(`INSERT INTO clientes_frecuentes(nombre,whatsapp,puntos) VALUES ('Nueva','5',300)`); ok(`UPDATE clientes_frecuentes SET nombre='Ana P', direccion='x', puntos=puntos+50, total_compras=1 WHERE id='${ANA}'`); assert.equal(t.uno(`SELECT string_agg(nombre||':'||puntos, ',' ORDER BY nombre) FROM clientes_frecuentes WHERE id_licencia='lacava'`), 'Ana P:0,Nueva:0');
  ok(`INSERT INTO puntos_clientes(nombre,whatsapp,puntos_saldo,puntos_ganados_total,puntos_canjeados_total,total_compras,num_pedidos) VALUES ('Nueva','5',0,0,0,0,0)`); ok(`DELETE FROM puntos_clientes WHERE whatsapp='5'`); ok(`DELETE FROM clientes_frecuentes WHERE whatsapp='5'`);
  const v = t.venta({ total: 20000, pts: 0 }); ok(`UPDATE ventas SET total=21000 WHERE id='${v}'`); ok(`DELETE FROM detalle_ventas WHERE venta_id='${v}'`); ok(`DELETE FROM ventas WHERE id='${v}'`); assert.equal(t.num(`SELECT count(*) FROM ventas WHERE id='${v}'`), 0);
  assert.ok(pg.sql(`UPDATE inventario SET stock=9 WHERE id='gin'`, { rol: 'supa_postgres' }).ok, 'el administrador y las funciones de la base no se limitan');
});
test('marca de inventario: no se arrastra a otra sentencia de la misma transacción', op, () => {
  activo(); const r = pg.sql(`BEGIN; UPDATE inventario SET stock=19, uds_sueltas=0 WHERE id='vino'; UPDATE inventario SET stock=0 WHERE id='vino'; COMMIT;`, { rol: 'anon' }); assert.equal(r.codigo, 'PU090'); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 20);
});
test('permisos: anon no ejecuta funciones internas ni lee las tablas de control', op, () => {
  activo(); for (const s of [`SELECT public.puntos__acreditar('lacava',gen_random_uuid(),'pos')`, `SELECT public.puntos__vencer(gen_random_uuid(),now())`, `SELECT * FROM puntos_programa`, `SELECT * FROM puntos_reinicio_saldos`, `DELETE FROM puntos_reinicios`, `SELECT * FROM puntos_instalacion`]) assert.equal(pg.sql(s, { rol: 'anon' }).codigo, '42501', s);
  assert.equal(t.rpc(`SELECT public.puntos_consultar('otra')`).json.length, 0); assert.equal(pg.sql(`SELECT public.puntos_canjear_descuento('otra','${WA}',500,'${clave()}')`, { rol: 'anon' }).codigo, 'PU001');
});
test('el contador de la ficha nunca se consulta como saldo: la consulta del programa usa solo el saldo vigente', op, () => {
  activo(); t.uno(`UPDATE clientes_frecuentes SET puntos=5000 WHERE id='${ANA}'`); assert.equal(t.rpc(`SELECT public.puntos_consultar('lacava','Ana')`).json[0].puntos_saldo, 0); assert.equal(t.descuento(500).json.codigo, 'VENCIDO');
});

/* ---------------------------------------------------------------- reversiones de la instalacion */
test('reversión del corte sin actividad posterior: restaura saldos, conserva historial y no permite repetir la clave', op, () => {
  activo(); let r = pg.archivoSeguro(A('PUNTOS_30D_REVERTIR_CORTE.sql')); assert.ok(r.ok, r.err); assert.equal(t.cli().puntos_saldo, 1200); assert.equal(t.num(`SELECT sum(puntos) FROM clientes_frecuentes WHERE id_licencia='lacava'`), 900);
  assert.equal(t.uno(`SELECT string_agg(tipo||n,',' ORDER BY tipo) FROM (SELECT tipo,count(*) n FROM puntos_transacciones GROUP BY tipo) x`), 'acumulacion2,canje1,reinicio2,reversion_reinicio2'); r = t.corte(); assert.match(r.err, /ya se ejecutó/);
});
test('reversión del corte con actividad posterior: se rechaza sin tocar nada', op, () => {
  activo(); t.reloj(null); t.acreditar(t.venta()); const f = t.foto(), r = pg.archivoSeguro(A('PUNTOS_30D_REVERTIR_CORTE.sql')); assert.equal(r.ok, false); assert.match(r.err, /posteriores al corte/); assert.equal(t.foto(), f);
});
test('reversión de la estructura: se rechaza con el corte activo; sin él restaura la conversión exacta y permite reinstalar', op, () => {
  activo(); assert.equal(pg.archivoSeguro(A('PUNTOS_30D_REVERTIR.sql')).ok, false); t.semilla();
  const orig = t.uno(`SELECT valor FROM puntos_instalacion WHERE clave='convertir_original_md5'`); const r = pg.archivoSeguro(A('PUNTOS_30D_REVERTIR.sql')); assert.ok(r.ok, r.err);
  assert.equal(t.uno(`SELECT md5(prosrc) FROM pg_proc WHERE proname='convertir_cotizacion_atomica'`), orig); assert.equal(t.num(`SELECT count(*) FROM pg_proc WHERE proname LIKE 'puntos\\_%'`) + t.num(`SELECT count(*) FROM pg_roles WHERE rolname='puntos_ejecutor'`) + t.num(`SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'puntos\\_g%'`), 0);
  assert.equal(t.uno(`SELECT proowner::regrole::text||has_function_privilege('anon',oid,'EXECUTE') FROM pg_proc WHERE proname='convertir_cotizacion_atomica'`), 'cotconv_ejecutortrue'); assert.ok(C.convertir({ cot: COT2 }).ok);
  t.semilla(); t.instalar(); activo(); t.comprar(D1); assert.equal(t.cli().puntos_saldo, 100); assert.match(pg.archivo(A('PUNTOS_30D_VERIFICAR.sql')), /PROGRAMA\|ACTIVO\|clave=reinicio-2026-12-01\|corte_bogota=2026-12-01 00:00/);
});
test('instalación: el administrador sin superusuario instala; una segunda vez o con un cuerpo inesperado se rechaza entera', op, () => {
  assert.equal(pg.archivoSeguro(A('PUNTOS_30D_INSTALAR.sql')).ok, false); assert.ok(pg.archivoSeguro(A('PUNTOS_30D_REVERTIR.sql')).ok);
  const d = t.uno(`SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname='convertir_cotizacion_atomica'`); t.uno(d.replace("v_res := jsonb_build_object('ok', true, 'venta_id', v_venta_id", "v_res :=  jsonb_build_object('ok', true, 'venta_id', v_venta_id")); const r = pg.archivoSeguro(A('PUNTOS_30D_INSTALAR.sql')); t.uno(d);
  assert.match(r.err, /cuerpo esperado/); assert.equal(t.num(`SELECT count(*) FROM pg_roles WHERE rolname='puntos_ejecutor'`), 0); t.instalar();
});
test('el hotfix de cotizaciones no se puede revertir por debajo: se rechaza entero y todo sigue igual', op, () => {
  activo(); const r = pg.archivoSeguro(A('HOTFIX_COT_CONVERSION_ATOMICA_REVERTIR.sql')); assert.equal(r.ok, false); assert.ok(C.convertir({ cot: COT2 }).ok); assert.equal(t.cli().puntos_saldo, 100);
});
