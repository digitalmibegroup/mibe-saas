'use strict';
/* Validacion final LOCAL de Puntos 30 dias: la pagina real de deploy/ y llamadas HTTP con la llave anon contra PostgREST y
   PostgreSQL REALES (ver entorno.cjs). Datos ficticios, solo 127.0.0.1.
   admin = e.pg (psql, llamadas ADMINISTRATIVAS: instalar, corte, fixtures, comprobaciones).  app = e.api / navegador (llave anon). */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const E = require('./entorno.cjs');
const K = require('../comun-puntos.cjs');
const { SEMILLA, COT, COT2, ANA, VER } = require('../../hotfix-cotizaciones/pg/comun.cjs');
const { lanzar, sleep } = require('../../aviso-actualizacion/cdp.cjs');
const { crear } = require('../../aviso-actualizacion/servidor-versiones.cjs');
const { WA, WB, lit, RAIZ } = K;
const A = n => path.join(RAIZ, n);
const EVID = process.env.LACAVA_EVIDENCIA || path.join(os.homedir(), 'LaCava-evidencia-local', 'puntos-30d', 'postgrest-real');
const SKIP = E.disponible() ? false : 'faltan Docker, las imagenes fijadas, PostgreSQL portable o la copia anonimizada';
const op = { skip: SKIP, timeout: 240000 };
let e, nav, srv, base, copia;

/* ---------------------------------------------------------------- ayudas ADMINISTRATIVAS */
const uno = q => e.pg.ok(q);
const num = q => Number(uno(q));
const CLIENTE_SQL = wa => `SELECT COALESCE(puntos_saldo,0)||'|'||COALESCE(to_char(vence_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'') FROM puntos_clientes WHERE id_licencia='lacava' AND whatsapp=${lit(wa || WA)}`;
const cli = wa => { const [s, v] = uno(CLIENTE_SQL(wa)).split('|'); return { saldo: Number(s), vence: v || null }; };
const movs = tipo => num(`SELECT count(*) FROM puntos_transacciones WHERE cliente_whatsapp='${WA}' AND tipo=${lit(tipo)} AND created_at>='2026-12-01 00:00-05' `);
const TABLAS = ['inventario', 'ventas', 'detalle_ventas', 'gastos', 'clientes_frecuentes', 'puntos_clientes', 'puntos_transacciones', 'cotizaciones', 'cartera', 'cartera_abonos', 'cotizacion_conversiones'];
const foto = () => uno(TABLAS.map(t => `SELECT '${t}:'||md5(COALESCE(string_agg(r::text,'|' ORDER BY r::text),'')) FROM (SELECT row_to_json(x) r FROM public.${t} x) z`).join(' UNION ALL '));
const stock = id => num(`SELECT stock FROM inventario WHERE id=${lit(id)}`);
const ventasNuevas = () => num(`SELECT count(*) FROM ventas WHERE created_at>='2026-12-01 00:00-05' AND estado<>'canje'`);
const reloj = iso => uno(`UPDATE prueba_fixture.reloj SET ahora=${iso ? lit(iso) : 'NULL'}`);
const dia = n => new Date(Date.UTC(2026, 11, 2, 12) + n * 864e5).toISOString();
function corte() { const r = e.pg.archivoSeguro(A('PUNTOS_30D_REINICIO.sql')); assert.ok(r.ok, r.err); }
function sembrar() {
  uno(SEMILLA + K.DATOS);
  uno(`UPDATE prueba_fixture.reloj SET ahora=NULL`);
}
const nuevoEstado = () => { sembrar(); corte(); };
/* Reloj controlable SOLO local: esquema aparte (PostgREST no lo publica). */
const FIXTURE = `
CREATE SCHEMA IF NOT EXISTS prueba_fixture; CREATE TABLE IF NOT EXISTS prueba_fixture.reloj (ahora timestamptz); DELETE FROM prueba_fixture.reloj; INSERT INTO prueba_fixture.reloj VALUES (NULL);
GRANT USAGE ON SCHEMA prueba_fixture TO PUBLIC; GRANT SELECT ON prueba_fixture.reloj TO PUBLIC;
CREATE OR REPLACE FUNCTION public.puntos__ahora() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path = public, pg_temp AS $f$ SELECT COALESCE((SELECT ahora FROM prueba_fixture.reloj), clock_timestamp()) $f$;`;

/* ---------------------------------------------------------------- ayudas de la APLICACION (HTTP, anon) */
const rpc = (fn, p) => e.api('POST', 'rpc/' + fn, p);
const consultar = async () => (await e.api('GET', 'rpc/puntos_consultar?p_id_licencia=lacava&p_limite=1000')).json;
const acreditar = id => rpc('puntos_acreditar_venta', { p_id_licencia: 'lacava', p_venta_id: id });
const clave = () => 'pts-' + crypto.randomUUID();
const descuento = (pts, k, wa) => rpc('puntos_canjear_descuento', { p_id_licencia: 'lacava', p_whatsapp: wa || WA, p_puntos: pts, p_op_clave: k || clave() });
const productos = (items, pts, k) => rpc('puntos_canjear_productos', { p_id_licencia: 'lacava', p_whatsapp: WA, p_items: items, p_puntos_esperados: pts, p_op_clave: k || clave() });
const revertir = (id, k) => rpc('puntos_revertir_canje', { p_id_licencia: 'lacava', p_canje_id: id, p_op_clave: k || clave() });
const ok = r => { assert.equal(r.status, 200, JSON.stringify(r.json)); assert.equal(r.json.ok, true, JSON.stringify(r.json)); return r.json; };
/* Venta como la escribe la pantalla nueva: POST /ventas y POST /detalle_ventas. */
async function vender(o) {
  o = Object.assign({ total: 80000, estado: 'completada', mayorista: false, desc: 0, descuento: 0, wa: WA }, o);
  const v = await e.api('POST', 'ventas', { id_cliente: 'lacava', cliente_nombre: 'Ana Pérez', cliente_whatsapp: o.wa, total: o.total, subtotal: o.total + o.descuento, descuento: o.descuento, domicilio: 0, metodo_pago: 'efectivo', estado: o.estado, puntos_ganados: Math.floor(o.total / 800), es_mayorista: o.mayorista });
  assert.equal(v.status, 201, JSON.stringify(v.json));
  const sub = o.total + o.descuento;
  const d = await e.api('POST', 'detalle_ventas', [{ venta_id: v.json[0].id, prod_id: 'ron', producto_nombre: 'Ron 750', cantidad: 1, precio_unitario: sub, precio_total: sub, desc_item: o.desc }]);
  assert.equal(d.status, 201, JSON.stringify(d.json));
  return v.json[0].id;
}
const comprar = async (fecha, o) => { reloj(fecha); const id = await vender(o); return Object.assign({ id }, ok(await acreditar(id))); };
const convertir = (cot, pago, k) => rpc('convertir_cotizacion_atomica', { p_id_licencia: 'lacava', p_cotizacion_id: cot, p_op_clave: k || ('conv-' + crypto.randomUUID()), p_cotizacion_updated_at: VER, p_pago: pago, p_cliente_id: ANA, p_entrega: { direccion: 'Calle 1 # 2-3', detalle: 'Apto 101' } });

before(async () => {
  if (SKIP) return;
  e = await E.levantar();
  uno(SEMILLA + K.DATOS.replace(/^\s*DO \$\$ BEGIN IF to_regclass.*$/m, ''));
  uno(`INSERT INTO licencias (id,cliente,activo,plan,id_cliente) VALUES (1,'lacava',true,'Prueba local','lacava')`);
  copia = E.pagina(e.url, e.llave);
  srv = crear({ nueva: copia.dir }, 'nueva'); base = await srv.iniciar(); nav = await lanzar();
  fs.mkdirSync(EVID, { recursive: true });
  console.log('# versiones locales de prueba: ' + JSON.stringify(e.versiones));
  console.log('# publicado: ' + e.publicado.replace(/\n/g, ' ; '));
  console.log('# lineas cambiadas en la copia de la pagina: ' + JSON.stringify(copia.cambiadas));
});
after(async () => {
  const registro = e ? e.puerta.registro.map(x => Object.assign({}, x, { consulta: x.consulta.slice(0, 120) })) : null;
  /* primero se detiene todo: nada que falle despues puede dejar servicios encendidos */
  if (nav) await nav.cerrar().catch(() => { }); if (srv) await srv.cerrar(); if (e) await e.detener(); if (copia) fs.rmSync(copia.dir, { recursive: true, force: true });
  if (registro) { fs.mkdirSync(EVID, { recursive: true }); fs.writeFileSync(path.join(EVID, 'peticiones.json'), JSON.stringify(registro)); }
});

/* ---------------------------------------------------------------- navegador */
async function abrir(o) {
  o = Object.assign({}, o);
  const ctx = await nav.contexto(), p = await nav.pagina(ctx, { movil: o.movil });
  await p.cmd('Page.addScriptToEvaluateOnNewDocument', { source: "window.__al=[];window.confirm=function(m){window.__al.push('C:'+m);return true;};window.alert=function(m){window.__al.push(m);};" });
  if (o.zona) await p.cmd('Emulation.setTimezoneOverride', { timezoneId: o.zona });
  await p.ir(base + '/');
  await p.esperar("getComputedStyle(document.getElementById('app')).display==='flex'&&INVENTARIO.length>3", 45000, 'aplicacion con inventario');
  p.fin = async () => { await p.cerrar(); await nav.cerrarContexto(ctx); };
  return p;
}
const con = async (o, fn) => {
  e.puerta.perder = () => 'ok';
  const p = await abrir(o);
  try { await fn(p); assert.deepEqual(p.supabase, [], 'ninguna peticion salio hacia Supabase'); }
  catch (x) { x.message += '\nCONSOLA: ' + p.consola.slice(-8).join(' | ') + '\nPETICIONES: ' + JSON.stringify(e.puerta.registro.slice(-8)); await p.captura(path.join(EVID, 'fallo-' + Date.now() + '.png')).catch(() => { }); throw x; }
  finally { e.puerta.perder = () => 'ok'; await p.fin(); }
};
const toast = p => p.evaluar("document.getElementById('toast').textContent");
const avisos = p => p.evaluar('window.__al.filter(function(x){return x.slice(0,2)!=="C:"}).join("\\n")');
const desborda = p => p.evaluar('document.documentElement.scrollWidth>document.documentElement.clientWidth+1');
const elegirAna = p => p.evaluar(`loadClis().then(function(){goView('pos');selCli(JSON.stringify(clisDB.find(function(c){return c.id==='${ANA}';})));return true;})`);
async function venderPantalla(p, extra) {
  await p.evaluar(`(async function(){goView('pos');await loadClis();selCli(JSON.stringify(clisDB.find(function(c){return c.id==='${ANA}';})));
    cart=[{id:'ron',nombre:'Ron 750',cat:'Licores',qty:1,precio:80000,total:80000,esUnidad:false,uds_empaque:1,descItem:0}];renderItems();updateTot();${extra || ''}
    window.__v=false;await doVenta();window.__v=true;})()`);
}
async function modulo(p, tab) {
  await p.evaluar("goView('puntos');true");
  await p.esperar("document.querySelectorAll('#ptsBuscaRes .pts-card').length>0", 20000, 'tarjetas');
  if (tab !== undefined) { await p.evaluar(`showPtsTab(${tab});true`); await sleep(400); }
}
async function elegirCanje(p) {
  await modulo(p, 4);
  await p.evaluar("document.getElementById('canjeCliSearch').value='Ana';buscarCliCanje()");
  await p.esperar("document.querySelector('#canjeCliDrop [onclick]')", 10000);
  await p.evaluar("document.querySelector('#canjeCliDrop [onclick]').click();true");
  await p.esperar("/Vencen el/.test(document.getElementById('canjeCliCard').textContent)", 10000, 'cliente del canje');
}
const enlaces = desde => e.puerta.registro.slice(desde);

/* ================================================================ 1. ANTES DE INSTALAR */
test('antes de instalar: las consultas no existen (404 PGRST202) y la pantalla lo dice sin inventar saldos', op, () => con({}, async p => {
  for (const f of ['puntos_consultar', 'puntos_pendientes', 'puntos_por_revisar']) { const r = await e.api('GET', 'rpc/' + f + '?p_id_licencia=lacava'); assert.equal(r.status, 404, f); assert.equal(r.codigo, 'PGRST202', f); }
  const f = foto();
  const m = await p.evaluar(`rpcPuntos('puntos_canjear_descuento',{p_id_licencia:CID,p_whatsapp:'${WA}',p_puntos:500,p_op_clave:nuevaClavePts()})`);
  assert.equal(m.estado, 'rechazo'); assert.match(m.msg, /todavía no está instalado/);
  await elegirAna(p); await p.esperar("/No se pudo consultar/.test(document.getElementById('cliPts').textContent)", 20000, 'POS sin saldo');
  await p.evaluar("goView('puntos');true"); await p.esperar("/Error al cargar/.test(document.getElementById('ptsBuscaRes').textContent)", 20000, 'Puntos con error visible');
  await p.captura(path.join(EVID, '1-sin-instalar.png'));
  assert.equal(foto(), f);
}));

/* ================================================================ 2. INSTALADO E INERTE */
test('instalar con PostgREST en marcha: recarga el esquema, no cambia saldos y queda inerte', op, async () => {
  const saldos = () => uno(`SELECT (SELECT sum(puntos_saldo) FROM puntos_clientes)||'|'||(SELECT sum(puntos) FROM clientes_frecuentes)||'|'||(SELECT count(*) FROM puntos_transacciones)`);
  const antes = saldos(); assert.equal(antes, '1500|900|3');
  e.pg.archivo(A('PUNTOS_30D_INSTALAR.sql'));
  let r; for (let i = 0; i < 60; i++) { r = await e.api('GET', 'rpc/puntos_consultar?p_id_licencia=lacava'); if (r.status === 200) break; await sleep(250); }
  assert.equal(r.status, 200, 'el NOTIFY pgrst del instalador recargo el esquema');
  uno(FIXTURE);
  assert.equal(saldos(), antes);
  for (const f of ['puntos_pendientes', 'puntos_por_revisar']) { const x = await e.api('GET', 'rpc/' + f + '?p_id_licencia=lacava'); assert.equal(x.status, 200, f); assert.deepEqual(x.json, [], f); }
  const v = await rpc('puntos_registrar_vencidos', { p_id_licencia: 'lacava' }); assert.equal(v.status, 200); assert.equal(v.json, 0);
  const c = await descuento(500); assert.equal(c.status, 400); assert.equal(c.codigo, 'PU001');
  const venta = await vender(); const a = await acreditar(venta); assert.equal(a.status, 200); assert.equal(a.json.ok, false); assert.equal(a.json.codigo, 'INACTIVO');
  assert.equal(saldos(), antes, 'inerte: ni la venta ni los intentos cambian saldos o historial');
  assert.match(e.pg.archivo(A('PUNTOS_30D_VERIFICAR.sql')), /PROGRAMA\|INACTIVO/);
});
test('pantalla con el programa inerte: la venta se registra y avisa que no sumó puntos', op, () => con({}, async p => {
  const saldo = cli().saldo, n = ventasNuevas();
  await venderPantalla(p);
  assert.equal(ventasNuevas(), n + 1); assert.match(await toast(p), /no sumó puntos.*todavía no está activado/i); assert.equal(cli().saldo, saldo);
}));

/* ================================================================ 3. CORTE Y CONSULTA */
test('corte (administrador): saldo cero por la consulta de la app, ficha en cero e historial conservado', op, async () => {
  sembrar(); const antes = uno(`SELECT md5(string_agg(x::text,'' ORDER BY id)) FROM puntos_transacciones x`);
  corte();
  const d = await consultar(); assert.equal(d.length, 2); assert.ok(d.every(c => c.puntos_saldo === 0 && c.vence_at === null), JSON.stringify(d));
  assert.equal(num('SELECT sum(puntos) FROM clientes_frecuentes WHERE id_licencia=\'lacava\''), 0);
  assert.equal(uno(`SELECT md5(string_agg(x::text,'' ORDER BY id)) FROM puntos_transacciones x WHERE tipo<>'reinicio'`), antes);
  assert.equal(num("SELECT count(*) FROM puntos_transacciones WHERE tipo='reinicio'"), 2);
  assert.match(e.pg.archivo(A('PUNTOS_30D_VERIFICAR.sql')), /PROGRAMA\|ACTIVO/);
  const dos = e.pg.archivoSeguro(A('PUNTOS_30D_REINICIO.sql')); assert.equal(dos.ok, false, 'el reinicio es único');
});
test('métodos HTTP reales: las tres consultas por GET (transacción de solo lectura) y por POST; vencimiento solo por POST', op, async () => {
  nuevoEstado(); await comprar(dia(-40)); reloj(null);
  const f = foto();
  for (const fn of ['puntos_consultar', 'puntos_pendientes', 'puntos_por_revisar']) {
    const g = await e.api('GET', 'rpc/' + fn + '?p_id_licencia=lacava'); assert.equal(g.status, 200, fn + ' ' + JSON.stringify(g.json));
    const q = await rpc(fn, { p_id_licencia: 'lacava' }); assert.equal(q.status, 200, fn); assert.equal(Array.isArray(q.json), true, fn);
  }
  const b = await e.api('GET', 'rpc/puntos_consultar?p_id_licencia=lacava&p_limite=1&p_busqueda=' + encodeURIComponent('Pérez'));
  assert.equal(b.status, 200); assert.equal(b.json.length, 1); assert.equal(b.json[0].whatsapp, WA);
  const g = await e.api('GET', 'rpc/puntos_registrar_vencidos?p_id_licencia=lacava'); assert.equal(g.status, 405); assert.equal(g.codigo, '25006');
  const gc = await e.api('GET', 'rpc/puntos_canjear_descuento?p_id_licencia=lacava&p_whatsapp=' + WA + '&p_puntos=500&p_op_clave=' + clave()); assert.ok(gc.status >= 400, 'un canje no entra por GET: ' + gc.status);
  assert.equal(foto(), f, 'ningun GET cambio datos');
  const v = await rpc('puntos_registrar_vencidos', { p_id_licencia: 'lacava' }); assert.equal(v.status, 200); assert.equal(v.json, 1); assert.equal(cli().saldo, 0); assert.equal(movs('vencimiento'), 1);
  assert.equal((await rpc('puntos_registrar_vencidos', { p_id_licencia: 'lacava' })).json, 0); assert.equal(movs('vencimiento'), 1);
  assert.equal(uno(`SELECT array_to_string(rolconfig,',') FROM pg_roles WHERE rolname='anon'`), 'statement_timeout=3s');
});

/* ================================================================ 4. ELEGIBILIDAD */
test('compra POS: elegible acredita una vez; crédito, descuentos, mayorista, mínimo y sin WhatsApp quedan excluidos', op, async () => {
  nuevoEstado();
  const id = await vender(); const r = ok(await acreditar(id)); assert.equal(r.puntos, 100); assert.equal(cli().saldo, 100);
  const vence = cli().vence;
  assert.equal(ok(await acreditar(id)).repetida, true); assert.equal(movs('acumulacion'), 1); assert.equal(cli().saldo, 100);
  for (const [que, o] of [['crédito', { estado: 'credito' }], ['descuento de factura', { descuento: 5000 }], ['descuento por línea', { desc: 1000 }], ['mayorista', { mayorista: true }], ['mínimo', { total: 40000 }], ['sin WhatsApp', { wa: null }]]) {
    const x = await acreditar(await vender(o)); assert.equal(x.status, 200, que); assert.equal(x.json.ok, false, que + ' ' + JSON.stringify(x.json));
  }
  assert.equal(cli().saldo, 100); assert.equal(cli().vence, vence, 'una compra no elegible no renueva'); assert.equal(movs('acumulacion'), 1);
  const p = await e.api('GET', 'rpc/puntos_pendientes?p_id_licencia=lacava'); assert.deepEqual(p.json, []);
  const no = await acreditar('aaaaaaaa-0000-4000-8000-00000000dead'); assert.equal(no.status, 400); assert.equal(no.codigo, 'PU010');
});
test('cotización: elegible acredita al convertirse (una vez); mayorista, con descuento y a crédito quedan excluidas', op, async () => {
  for (const [que, cot, pago, pts] of [['elegible', COT2, { tipo: 'efectivo' }, 100], ['mayorista', COT2, { tipo: 'efectivo', mayorista: true }, 0], ['descuento por línea', COT, { tipo: 'efectivo' }, 0], ['crédito', COT2, { tipo: 'credito', plazo: 15, abono: 0 }, 0]]) {
    nuevoEstado();
    const k = 'conv-' + crypto.randomUUID(), r = await convertir(cot, pago, k); assert.equal(r.status, 200, que + ' ' + JSON.stringify(r.json));
    assert.equal(Number(r.json.puntos_ganados) > 0, pts > 0, que + ' ' + JSON.stringify(r.json)); assert.equal(cli().saldo, pts, que); assert.equal(movs('acumulacion'), pts ? 1 : 0, que);
    const otra = await convertir(cot, pago, k); assert.equal(otra.status, 200, que); assert.equal(otra.json.repetida, true, que); assert.equal(cli().saldo, pts, que); assert.equal(num('SELECT count(*) FROM cotizacion_conversiones'), 1, que);
  }
});

/* ================================================================ 5. CANJE, REVERSA Y COMPENSACION */
test('canje por producto y por descuento, reintento, rechazos y reversa por la API', op, async () => {
  nuevoEstado(); await comprar(null, { total: 1600000 }); const vence = cli().vence, vino = stock('vino');
  const k1 = clave(), a = ok(await productos([{ prod_id: 'vino', cantidad: 2 }], 1000, k1)); assert.equal(cli().saldo, 1000); assert.equal(stock('vino'), vino - 2);
  assert.equal(ok(await productos([{ prod_id: 'vino', cantidad: 2 }], 1000, k1)).repetida, true); assert.equal(cli().saldo, 1000); assert.equal(stock('vino'), vino - 2); assert.equal(movs('canje'), 1);
  const k2 = clave(), b = ok(await descuento(500, k2)); assert.equal(ok(await descuento(500, k2)).repetida, true); assert.equal(cli().saldo, 500); assert.equal(movs('canje'), 2);
  const f = foto();
  const mal = await descuento(700); assert.equal(mal.status, 400); assert.equal(mal.codigo, 'PU030');
  const otra = await descuento(1000, k2); assert.equal(otra.status, 400); assert.equal(otra.codigo, 'PU020');
  const mas = await descuento(1000); assert.equal(mas.status, 200); assert.equal(mas.json.ok, false); assert.equal(mas.json.codigo, 'INSUFICIENTE');
  assert.equal(foto(), f);
  const kr = clave(); assert.equal(ok(await revertir(a.canje_id, kr)).puntos_devueltos, 1000); assert.equal(stock('vino'), vino); assert.equal(cli().saldo, 1500);
  assert.equal(ok(await revertir(a.canje_id, kr)).repetida, true); assert.equal(cli().saldo, 1500); assert.equal(stock('vino'), vino);
  const dosVeces = await revertir(a.canje_id); assert.equal(dosVeces.status, 400); assert.equal(dosVeces.codigo, 'PU013');
  assert.equal(ok(await revertir(b.canje_id)).puntos_devueltos, 500); assert.equal(cli().saldo, 2000); assert.equal(cli().vence, vence, 'la reversa no renueva');
});
test('compensación por acreditación tardía: la reversa que parecía vencida se compensa una sola vez', op, async () => {
  nuevoEstado(); await comprar(dia(0), { total: 800000 }); reloj(dia(5)); const x = ok(await descuento(500));
  reloj(dia(29)); const tardia = await vender({ total: 800000 });
  reloj(dia(31)); assert.equal(ok(await revertir(x.canje_id)).puntos_devueltos, 0);
  const r = ok(await acreditar(tardia)); assert.equal(r.compensados, 500); assert.equal(cli().saldo, 2000); assert.equal(cli().vence, dia(59)); assert.equal(movs('compensacion_reversion'), 1);
  assert.equal(ok(await acreditar(tardia)).repetida, true); assert.equal(movs('compensacion_reversion'), 1); assert.equal(cli().saldo, 2000);
});

/* ================================================================ 6. VENCIMIENTO */
test('vencimiento de 720 horas exactas (reloj de prueba): antes del límite hay saldo, en el límite no; solo una compra elegible renueva', op, async () => {
  nuevoEstado(); await comprar(dia(0)); const v = cli().vence; assert.equal(new Date(v) - new Date(dia(0)), 720 * 3600e3);
  reloj(dia(10)); await acreditar(await vender({ estado: 'credito' })); assert.equal(cli().vence, v);
  await comprar(dia(20)); const v2 = cli().vence; assert.equal(v2, dia(50)); assert.equal(cli().saldo, 200);
  const vigente = async () => (await consultar()).find(c => c.whatsapp === WA).puntos_saldo;
  reloj(new Date(new Date(v2) - 1).toISOString()); assert.equal(await vigente(), 200); assert.equal((await rpc('puntos_registrar_vencidos', { p_id_licencia: 'lacava' })).json, 0);
  reloj(v2); assert.equal(await vigente(), 0); const c = await descuento(500); assert.equal(c.json.ok, false); assert.equal(c.json.codigo, 'VENCIDO'); assert.equal(movs('vencimiento'), 1); assert.equal(cli().saldo, 0);
  assert.equal(movs('acumulacion'), 2, 'el historial se conserva');
});

/* ================================================================ 7. RED Y DUPLICADOS (API) */
test('respuesta perdida o petición que no llega: repetir con la misma clave no duplica', op, async () => {
  nuevoEstado(); await comprar(null, { total: 1600000 });
  const casos = [
    ['puntos_canjear_descuento', k => descuento(500, k), () => movs('canje')],
    ['puntos_canjear_productos', k => productos([{ prod_id: 'vino', cantidad: 1 }], 500, k), () => movs('canje')]
  ];
  for (const [fn, llamar, contar] of casos) for (const modo of ['despues', 'antes']) {
    const k = clave(), n = contar(), saldo = cli().saldo;
    e.puerta.perder = (m, r) => r.includes(fn) ? modo : 'ok';
    await assert.rejects(llamar(k), /fetch failed/, fn + ' ' + modo);
    assert.equal(contar(), n + (modo === 'despues' ? 1 : 0), fn + ' ' + modo);
    e.puerta.perder = () => 'ok';
    const r = ok(await llamar(k)); assert.equal(!!r.repetida, modo === 'despues'); assert.equal(contar(), n + 1); assert.equal(cli().saldo, saldo - 500);
  }
  const id = await vender(); e.puerta.perder = (m, r) => r.includes('acreditar') ? 'despues' : 'ok'; await assert.rejects(acreditar(id)); e.puerta.perder = () => 'ok';
  assert.equal(ok(await acreditar(id)).repetida, true); assert.equal(movs('acumulacion'), 2);
});

/* ================================================================ 8. PERMISOS Y ESCRITURA DIRECTA */
test('con la llave anon: escritura directa rechazada, tablas internas y funciones administrativas inaccesibles, sin cambios', op, async () => {
  nuevoEstado(); await comprar(null, { total: 1600000 }); const canje = ok(await descuento(500));
  const venta = uno(`SELECT venta_id FROM puntos_transacciones WHERE tipo='acumulacion' AND venta_id IS NOT NULL ORDER BY created_at DESC LIMIT 1`);
  const f = foto(), informe = [];
  const intento = async (que, metodo, ruta, cuerpo) => { const r = await e.api(metodo, ruta, cuerpo); informe.push(que + ' → ' + r.status + ' ' + r.codigo); return r; };
  for (const [que, metodo, ruta, cuerpo] of [
    ['PATCH saldo', 'PATCH', 'puntos_clientes?whatsapp=eq.' + WA, { puntos_saldo: 99999 }],
    ['PATCH vencimiento', 'PATCH', 'puntos_clientes?whatsapp=eq.' + WA, { vence_at: '2030-01-01T00:00:00Z' }],
    ['POST cliente con saldo', 'POST', 'puntos_clientes', { id_licencia: 'lacava', nombre: 'X', whatsapp: '999', puntos_saldo: 500 }],
    ['DELETE cliente con historial', 'DELETE', 'puntos_clientes?whatsapp=eq.' + WA],
    ['POST movimiento', 'POST', 'puntos_transacciones', { id_licencia: 'lacava', cliente_whatsapp: WA, tipo: 'acumulacion', puntos: 500, saldo_anterior: 0, saldo_nuevo: 500 }],
    ['PATCH movimiento', 'PATCH', 'puntos_transacciones?id=eq.' + canje.canje_id, { puntos: 1 }],
    ['DELETE historial', 'DELETE', 'puntos_transacciones?cliente_whatsapp=eq.' + WA]
  ]) {
    const r = await intento(que, metodo, ruta, cuerpo);
    assert.equal(r.status, 400, que + ' ' + JSON.stringify(r.json)); assert.equal(r.codigo, 'PU090', que); assert.ok(r.json.message, que);
  }
  /* La ficha se sigue guardando (la venta la actualiza), pero sus puntos NO cambian: por diseño se ignoran sin error. */
  const fi = await intento('PATCH puntos de ficha (se ignora)', 'PATCH', 'clientes_frecuentes?id=eq.' + ANA, { puntos: 5000 }); assert.equal(fi.status, 200); assert.equal(fi.json[0].puntos, 0);
  assert.equal(num(`SELECT puntos FROM clientes_frecuentes WHERE id='${ANA}'`), 0);
  for (const t of ['puntos_programa', 'puntos_reinicios', 'puntos_reinicio_saldos', 'puntos_ventas', 'puntos_resoluciones', 'puntos_instalacion', 'cotizacion_conversiones']) {
    const r = await intento('GET ' + t, 'GET', t + '?select=*'); assert.equal(r.status, 401, t + ' ' + JSON.stringify(r.json)); assert.equal(r.codigo, '42501', t);
    const w = await intento('DELETE ' + t, 'DELETE', t + '?' + (t === 'puntos_instalacion' || t === 'puntos_reinicio_saldos' ? 'clave=neq.x' : t === 'cotizacion_conversiones' ? 'op_clave=neq.x' : 'id_licencia=neq.x')); assert.equal(w.status, 401, t + ' ' + JSON.stringify(w.json)); assert.equal(w.codigo, '42501', t);
  }
  for (const [fn, p] of [
    ['puntos__resolver_venta', { p_lic: 'lacava', p_venta: venta, p_decision: 'acreditar', p_whatsapp: WA, p_no_mayorista: true, p_sin_descuento: true, p_responsable: 'x', p_motivo: 'intento desde la app' }],
    ['puntos__pendientes', { p_id_licencia: 'lacava' }], ['puntos__por_revisar', { p_id_licencia: 'lacava' }],
    ['puntos__acreditar', { p_lic: 'lacava', p_venta: venta, p_origen: 'pos' }],
    ['puntos__vencer', { p_id: 'a0000000-0000-4000-8000-000000000001', p_ahora: '2030-01-01T00:00:00Z' }]
  ]) { const r = await intento('RPC ' + fn, 'POST', 'rpc/' + fn, p); assert.equal(r.status, 401, fn + ' ' + JSON.stringify(r.json)); assert.equal(r.codigo, '42501', fn); }
  assert.equal(foto(), f);
  const anon = uno(`SELECT string_agg(proname, ',' ORDER BY proname) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'puntos%' AND has_function_privilege('anon', oid, 'EXECUTE')`);
  assert.equal(anon, 'puntos__activo,puntos__directo,puntos__rechazar,puntos__tiene_movimientos,puntos__venta_con_movimientos,puntos_acreditar_venta,puntos_canjear_descuento,puntos_canjear_productos,puntos_consultar,puntos_pendientes,puntos_por_revisar,puntos_registrar_vencidos,puntos_revertir_canje');
  /* Ayudas de disparador publicadas por PostgREST (permiso documentado): llamadas sueltas no revelan movimientos ni escriben. */
  const tm = await intento('RPC puntos__tiene_movimientos', 'POST', 'rpc/puntos__tiene_movimientos', { p_lic: 'lacava', p_wa: WA }); assert.ok(tm.status >= 400 || tm.json === false || tm.json === null, JSON.stringify(tm.json));
  const vm = await intento('RPC puntos__venta_con_movimientos', 'POST', 'rpc/puntos__venta_con_movimientos', { p_venta: venta }); assert.ok(vm.status >= 400 || vm.json === false || vm.json === null, JSON.stringify(vm.json));
  const ac = await intento('RPC puntos__activo', 'POST', 'rpc/puntos__activo', { p_lic: 'lacava' });
  const re = await intento('RPC puntos__rechazar', 'POST', 'rpc/puntos__rechazar', { p_msg: 'prueba' }); assert.equal(re.codigo, 'PU090');
  informe.push('puntos__activo devuelve ' + JSON.stringify(ac.json));
  assert.equal(foto(), f);
  fs.writeFileSync(path.join(EVID, 'permisos.txt'), informe.join('\n') + '\n');
});

/* ================================================================ 9. PANTALLA CON PROGRAMA ACTIVO */
for (const movil of [false, true]) {
  const n = movil ? 'pantalla móvil' : 'pantalla escritorio';
  test(n + ': venta POS acredita, muestra saldo y límite en Bogotá; consultas por GET y vencimiento por POST', op, async () => {
    nuevoEstado();
    await con({ movil, zona: 'Asia/Tokyo' }, async p => {
      const desde = e.puerta.registro.length;
      await venderPantalla(p);
      assert.equal(cli().saldo, 100); assert.match(await p.evaluar("document.getElementById('mNum').textContent"), /\+100 pts/); assert.equal(await avisos(p), '');
      await p.evaluar("document.getElementById('modal').classList.remove('o');true");
      const esperado = await p.evaluar(`new Date('${cli().vence}').toLocaleString('es-CO',{timeZone:'America/Bogota',day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true})`);
      await elegirAna(p); await p.esperar("/pts vigentes/.test(document.getElementById('cliPts').textContent)", 15000, 'saldo en POS');
      const pos = await p.evaluar("document.getElementById('cliPts').textContent"); assert.match(pos, /^100 pts vigentes/); assert.ok(pos.includes(esperado), pos + ' / ' + esperado);
      await modulo(p); const card = await p.evaluar("document.querySelector('#ptsBuscaRes .pts-card').textContent"); assert.ok(card.includes('Vencen el ' + esperado), card); assert.match(card, /hora Colombia/); assert.equal(await desborda(p), false);
      await sleep(1500); await p.captura(path.join(EVID, '9-saldo-' + (movil ? 'movil' : 'escritorio') + '.png'));
      const l = enlaces(desde);
      for (const f of ['/rpc/puntos_consultar', '/rpc/puntos_pendientes', '/rpc/puntos_por_revisar']) { const x = l.filter(y => y.ruta === f); assert.ok(x.length > 0, f); assert.ok(x.every(y => y.metodo === 'GET' && y.status === 200), f + JSON.stringify(x)); }
      const venc = l.filter(y => y.ruta === '/rpc/puntos_registrar_vencidos'); assert.ok(venc.length > 0 && venc.every(y => y.metodo === 'POST' && y.status === 200), JSON.stringify(venc));
      assert.ok(l.filter(y => y.ruta.startsWith('/rpc/puntos')).every(y => y.status === 200), JSON.stringify(l.filter(y => y.status >= 400)));
    });
  });
  test(n + ': canje por producto y por descuento, y reversa', op, async () => {
    nuevoEstado(); await comprar(null, { total: 1600000 }); const vino = stock('vino');
    await con({ movil }, async p => {
      await elegirCanje(p);
      await p.evaluar("addCanjeCart('vino');addCanjeCart('vino');true"); await p.evaluar('confirmarCanje()');
      assert.match(await toast(p), /Canje exitoso — 1\.000 pts/); assert.equal(cli().saldo, 1000); assert.equal(stock('vino'), vino - 2);
      await modulo(p, 0); await p.evaluar("document.getElementById('ptsBusca').value='Ana';buscarPtsCliente()");
      await p.esperar("document.querySelector('#ptsBuscaRes .pts-canje-row .pts-btn.grn')", 15000, 'boton de descuento');
      await p.clic('#ptsBuscaRes .pts-canje-row .pts-btn.grn');
      await p.esperar("/Canje aplicado/.test(document.getElementById('toast').textContent)", 15000, 'canje por descuento');
      assert.equal(cli().saldo, 500); assert.equal(movs('canje'), 2);
      const id = uno(`SELECT id FROM puntos_transacciones WHERE tipo='canje' AND ciclo=1 AND puntos=1000 ORDER BY created_at LIMIT 1`);
      await p.evaluar(`revertirCanje(${lit(JSON.stringify({ id, puntos: 1000, wa: WA }))})`);
      assert.match(await toast(p), /1\.000 pts devueltos/); assert.equal(cli().saldo, 1500); assert.equal(stock('vino'), vino);
      await p.evaluar('renderPtsHistorialCanjes()'); await p.esperar("/revertido/i.test(document.getElementById('ptsHistCanjeCont').textContent)", 15000, 'historial muestra la reversa');
      await p.captura(path.join(EVID, '9-historial-' + (movil ? 'movil' : 'escritorio') + '.png'));
    });
  });
  test(n + ': cotización elegible acredita y marcada mayorista no', op, async () => {
    for (const may of [false, true]) {
      nuevoEstado();
      await con({ movil }, async p => {
        await p.evaluar("goView('cotizaciones');true"); await p.evaluar('cargarCotizacionesSB()');
        await p.evaluar(`convertirCotVenta(COTIZACIONES.find(function(c){return c._sbId==='${COT2}';}).id)`);
        await p.esperar("document.getElementById('convMayorista')", 15000); if (may) await p.clic('#convMayorista');
        await p.evaluar('confirmarConversionCot()');
        const body = await p.evaluar("document.getElementById('convCotBody').textContent");
        assert.match(body, /Venta registrada/, body); assert.equal(/Puntos de esta venta: 100/.test(body), !may, body); assert.equal(cli().saldo, may ? 0 : 100);
      });
    }
  });
}
test('pantalla: exclusiones (mayorista, descuento por línea, crédito) registran la venta sin puntos ni llamada de acreditación', op, async () => {
  nuevoEstado();
  await con({}, async p => {
    const desde = e.puerta.registro.length;
    await venderPantalla(p, "document.getElementById('chkMayorista').checked=true;");
    await venderPantalla(p, 'cart[0].descItem=1000;');
    await venderPantalla(p, "document.getElementById('chkCartera').checked=true;document.getElementById('abonoInicial').value='0';");
    assert.equal(ventasNuevas(), 3); assert.equal(cli().saldo, 0); assert.equal(movs('acumulacion'), 0);
    assert.ok(!enlaces(desde).some(y => y.ruta === '/rpc/puntos_acreditar_venta'));
  });
});
test('pantalla: respuesta de acreditación perdida y petición que no llega; aviso visible y una sola acreditación', op, async () => {
  nuevoEstado();
  await con({}, async p => {
    let c = 0; e.puerta.perder = (m, r) => r.includes('puntos_acreditar_venta') && c++ === 0 ? 'despues' : 'ok';
    await venderPantalla(p); assert.ok(c >= 2, 'reintento: ' + c); assert.equal(cli().saldo, 100); assert.equal(movs('acumulacion'), 1); assert.equal(await avisos(p), '');
    e.puerta.perder = (m, r) => r.includes('puntos_acreditar_venta') ? 'antes' : 'ok';
    await venderPantalla(p); assert.match(await toast(p), /pendientes de acreditar/); assert.equal(cli().saldo, 100);
    await p.captura(path.join(EVID, '9-pendiente.png'));
    e.puerta.perder = () => 'ok'; await p.evaluar('sincronizarPuntos()'); await p.evaluar('sincronizarPuntos()');
    assert.equal(cli().saldo, 200); assert.equal(movs('acumulacion'), 2); assert.equal(ventasNuevas(), 2);
  });
});
test('pantalla: canje por productos y por descuento sin confirmación; "Reintentar" no descuenta dos veces', op, async () => {
  nuevoEstado(); await comprar(null, { total: 1600000 }); const vino = stock('vino');
  await con({}, async p => {
    await elegirCanje(p); await p.evaluar("addCanjeCart('vino');true");
    e.puerta.perder = (m, r) => r.includes('puntos_canjear_productos') ? 'despues' : 'ok';
    await p.evaluar('confirmarCanje()');
    assert.match(await p.evaluar("document.getElementById('btnConfirmarCanje').textContent"), /Reintentar/); assert.equal(cli().saldo, 1500);
    await p.captura(path.join(EVID, '9-reintentar.png'));
    e.puerta.perder = () => 'ok'; await p.evaluar('confirmarCanje()'); assert.match(await toast(p), /Canje exitoso/);
    assert.equal(cli().saldo, 1500); assert.equal(movs('canje'), 1); assert.equal(stock('vino'), vino - 1);
    e.puerta.perder = (m, r) => r.includes('puntos_canjear_descuento') ? 'despues' : 'ok';
    await p.evaluar(`aplicarCanje('${WA}','Ana',500,'${WA}')`); assert.match(await avisos(p), /No llegó la confirmación/);
    e.puerta.perder = () => 'ok'; await p.evaluar(`aplicarCanje('${WA}','Ana',500,'${WA}')`);
    assert.equal(cli().saldo, 1000); assert.equal(movs('canje'), 2);
  });
});
test('pantalla: vencido muestra 0, no canjea, lo explica y el vencimiento queda registrado una vez', op, async () => {
  nuevoEstado(); await comprar(new Date(Date.now() - 721 * 3600e3).toISOString()); reloj(null); const f = stock('vino');
  await con({ zona: 'Pacific/Auckland' }, async p => {
    await p.evaluar('loadClis()'); assert.equal(await p.evaluar(`saldoPtsDe({whatsapp:'${WA}'})`), 0);
    await p.evaluar(`aplicarCanje('${WA}','Ana',500,'${WA}')`);
    assert.match(await avisos(p), /no tiene puntos vigentes/i);
    await modulo(p); await sleep(800);
    assert.equal(cli().saldo, 0); assert.equal(movs('vencimiento'), 1); assert.equal(movs('canje'), 0); assert.equal(stock('vino'), f);
    await p.captura(path.join(EVID, '9-vencido.png'));
  });
});
test('pantalla: ventas por revisar visibles; eliminar cliente con historial y editar un canje se rechazan con mensaje', op, async () => {
  nuevoEstado();
  const v = await e.api('POST', 'ventas', { id_cliente: 'lacava', total: 75000, subtotal: 75000, puntos_ganados: 93 }); assert.equal(v.status, 201);
  await e.api('POST', 'detalle_ventas', { venta_id: v.json[0].id, prod_id: 'ron', producto_nombre: 'Ron', cantidad: 1, precio_unitario: 75000, precio_total: 75000 });
  await con({}, async p => {
    await modulo(p);
    await p.esperar("document.getElementById('ptsPorRevisar')&&/por comprobar/.test(document.getElementById('ptsPorRevisar').textContent)", 15000, 'por revisar');
    assert.match(await p.evaluar("document.getElementById('ptsPorRevisar').textContent"), /93 pts.*falta:/);
    const f = foto();
    await p.evaluar(`eliminarCliente('${ANA}','Ana','${WA}')`); assert.match(await avisos(p), /tiene movimientos de puntos y no se puede eliminar/);
    await p.evaluar("VENTAS_MES=[{id:'cccccccc-0000-4000-8000-000000000001',id_cliente:'lacava',estado:'canje'}];abrirEditarVenta('cccccccc-0000-4000-8000-000000000001')");
    assert.match(await avisos(p), /Un canje no se edita/);
    const directo = await p.evaluar(`fetch(SB+'/rest/v1/puntos_clientes?whatsapp=eq.${WA}',{method:'PATCH',headers:H,body:JSON.stringify({puntos_saldo:9999})}).then(function(r){return r.json().then(function(j){return r.status+' '+j.code;});})`);
    assert.equal(directo, '400 PU090');
    assert.equal(foto(), f);
  });
});
test('el registro de PostgREST no muestra errores internos', op, () => {
  const log = e.registroRest();
  fs.writeFileSync(path.join(EVID, 'postgrest.log'), log);
  assert.ok(!/panic|PGRST00[0-3]/i.test(log), log.slice(-1500));
});
