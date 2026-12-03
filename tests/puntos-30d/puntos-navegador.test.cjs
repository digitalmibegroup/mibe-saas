'use strict';
/* Puntos 30 dias en un Chrome/Edge REAL (escritorio y movil): la pagina real de deploy/ y la version PUBLICADA (8515e55, "pestana antigua")
   contra el SQL real en PostgreSQL TEMPORAL, a traves de un adaptador con forma de PostgREST (rol anon). Datos ficticios; sin red externa. */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');
const K = require('./comun-puntos.cjs');
const { crearFetch } = require('../hotfix-cotizaciones/pg/postgrest-shim.cjs');
const { COT2, ANA } = require('../hotfix-cotizaciones/pg/comun.cjs');
const { lanzar, sleep } = require('../aviso-actualizacion/cdp.cjs');
const { crear } = require('../aviso-actualizacion/servidor-versiones.cjs');
const { WA, WB, lit } = K;
const ANTERIOR = process.env.LACAVA_REV_ANTERIOR || '8515e55';
const EVID = process.env.LACAVA_EVIDENCIA || path.join(os.homedir(), 'LaCava-evidencia-local', 'puntos-30d');
const SKIP = K.disponible() ? false : 'PostgreSQL portable no disponible';
const op = { skip: SKIP, timeout: 180000 };
let pg, nav, srv, base, tmp; const t = K.ayudas(() => pg);
before(async () => {
  if (SKIP) return;
  pg = K.preparar(); t.instalar();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-puntos-'));
  const vieja = path.join(tmp, 'vieja'); fs.mkdirSync(vieja);
  for (const f of ['dashboard_lacava.html', 'sw.js', 'manifest.json']) fs.writeFileSync(path.join(vieja, f), execFileSync('git', ['show', ANTERIOR + ':deploy/' + f], { cwd: K.RAIZ, maxBuffer: 1 << 27 }));
  srv = crear({ nueva: path.join(K.RAIZ, 'deploy'), vieja }, 'nueva'); base = await srv.iniciar(); nav = await lanzar();
});
after(async () => { if (nav) await nav.cerrar(); if (srv) await srv.cerrar(); if (pg) pg.detener(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { if (!pg) return; t.semilla(); const r = t.corte(); assert.ok(r.ok, r.err); });

const CORS = [['access-control-allow-origin', '*'], ['access-control-allow-headers', '*'], ['access-control-allow-methods', '*'], ['access-control-expose-headers', '*'], ['content-type', 'application/json']].map(([name, value]) => ({ name, value }));
/* perder: fn(metodo, ruta) -> 'antes' (no llega), 'despues' (se aplica y se pierde la respuesta), 'ok'. */
async function abrir(o) {
  o = Object.assign({ version: 'nueva' }, o); srv.cambiar(o.version);
  const ctx = await nav.contexto(), p = await nav.pagina(ctx, { movil: o.movil }); p.perder = () => 'ok'; p.log = [];
  const f = crearFetch(pg), original = p._pausada.bind(p);
  p._pausada = async q => {
    const u = new URL(q.request.url), m = q.request.method;
    if (!u.hostname.endsWith('.supabase.co') || m === 'OPTIONS' || u.pathname.endsWith('/licencias')) return original(q);
    p.log.push(m + ' ' + u.pathname.replace('/rest/v1/', ''));
    const dar = (c, txt, extra) => p.cmd('Fetch.fulfillRequest', { requestId: q.requestId, responseCode: c, responseHeaders: CORS.concat(extra || []), body: Buffer.from(txt || '').toString('base64') });
    const caer = () => p.cmd('Fetch.failRequest', { requestId: q.requestId, errorReason: 'ConnectionReset' });
    const modo = p.perder(m, u.pathname); if (modo === 'antes') return caer();
    let r;
    try {
      const rpc = u.pathname.match(/\/rpc\/([a-z_]+)$/);
      if (rpc && m === 'GET') r = await f(u.origin + u.pathname, { method: 'POST', body: JSON.stringify(Object.fromEntries(u.searchParams)), headers: {} });
      else { u.searchParams.delete('or'); r = await f(u.href, { method: m, body: q.request.postData, headers: { Prefer: q.request.headers.Prefer || '' } }); }
    } catch (e) { return dar(400, '{"message":"no simulado"}'); }
    const txt = await r.text();
    if (modo === 'despues') return caer();
    if (r.status >= 400) {
      const j = JSON.parse(txt || '{}');
      if (j.code === '42P01' || /no simulado/.test(txt)) return dar(m === 'GET' ? 200 : 400, '[]');
    }
    return dar(r.status, txt);
  };
  await p.cmd('Page.addScriptToEvaluateOnNewDocument', { source: "window.__al=[];window.confirm=function(m){window.__al.push('C:'+m);return true;};window.alert=function(m){window.__al.push(m);};" });
  if (o.zona) await p.cmd('Emulation.setTimezoneOverride', { timezoneId: o.zona });
  await p.ir(base + '/');
  await p.esperar("getComputedStyle(document.getElementById('app')).display==='flex'&&INVENTARIO.length>3", 45000, 'aplicacion con inventario');
  p.fin = async () => { await p.cerrar(); await nav.cerrarContexto(ctx); };
  return p;
}
const con = async (o, fn) => { const p = await abrir(o); try { await fn(p); } catch (e) { e.message += '\nCONSOLA: ' + p.consola.slice(-8).join(' | ') + '\nAVISOS: ' + JSON.stringify(await p.evaluar('window.__al').catch(() => null)); throw e; } finally { await p.fin(); } };
const toast = p => p.evaluar("document.getElementById('toast').textContent");
const avisos = p => p.evaluar('window.__al.filter(function(x){return x.slice(0,2)!=="C:"}).join("\\n")');
const desborda = p => p.evaluar('document.documentElement.scrollWidth>document.documentElement.clientWidth+1');
/* venta real del POS: un ron de $80.000 a Ana */
async function vender(p, extra) {
  await p.evaluar(`(async function(){goView('pos');await loadClis();selCli(JSON.stringify(clisDB.find(function(c){return c.id==='${ANA}';})));
    cart=[{id:'ron',nombre:'Ron 750',cat:'Licores',qty:1,precio:80000,total:80000,esUnidad:false,uds_empaque:1,descItem:0}];renderItems();updateTot();${extra || ''}
    window.__v=false;await doVenta();window.__v=true;})()`);
}
async function modulo(p, tab) { await p.evaluar("goView('puntos');true"); await p.esperar("document.querySelectorAll('#ptsBuscaRes .pts-card').length>0", 20000, 'tarjetas'); if (tab) { await p.evaluar(`showPtsTab(${tab});true`); await sleep(700); } }
const ACUM = o => { const id = t.venta(Object.assign({ total: 1600000 }, o)); const r = t.acreditar(id); assert.ok(r.json.ok, JSON.stringify(r.json)); return id; };

for (const movil of [false, true]) {
  const n = movil ? 'móvil' : 'escritorio';
  test(n + ': venta de POS acredita, guarda los datos de elegibilidad y muestra fecha y hora límite en Bogotá', op, () => con({ movil, zona: 'Asia/Tokyo' }, async p => {
    await vender(p);
    assert.equal(t.cli().puntos_saldo, 100); assert.equal(t.uno(`SELECT es_mayorista||'|'||cliente_whatsapp||'|'||puntos_ganados FROM ventas WHERE created_at>='2026-12-01 00:00-05'`), 'false|' + WA + '|100'); assert.equal(t.num(`SELECT d.desc_item FROM detalle_ventas d JOIN ventas v ON v.id=d.venta_id AND v.puntos_ganados=100`), 0);
    assert.match(await p.evaluar("document.getElementById('mNum').textContent"), /\+100 pts/); assert.equal(await avisos(p), ''); await p.evaluar("document.getElementById('modal').classList.remove('o');true");
    assert.equal(t.num(`SELECT puntos FROM clientes_frecuentes WHERE id='${ANA}'`), 0, 'la ficha no acumula'); assert.equal(t.num(`SELECT num_pedidos FROM clientes_frecuentes WHERE id='${ANA}'`), 1, 'la ficha se actualiza');
    const esperado = await p.evaluar(`new Date('${t.uno(`SELECT to_char(vence_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') FROM puntos_clientes WHERE whatsapp='${WA}'`)}').toLocaleString('es-CO',{timeZone:'America/Bogota',day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true})`);
    await p.evaluar(`loadClis().then(function(){selCli(JSON.stringify(clisDB.find(function(c){return c.id==='${ANA}';})));})`); await sleep(900);
    const pos = await p.evaluar("document.getElementById('cliPts').textContent"); assert.match(pos, /^100 pts vigentes/); assert.ok(pos.includes(esperado), pos + ' / ' + esperado);
    await modulo(p); const card = await p.evaluar("document.querySelector('#ptsBuscaRes .pts-card').textContent"); assert.ok(card.includes('Vencen el ' + esperado), card); assert.match(card, /hora Colombia/); assert.equal(await desborda(p), false); await p.captura(path.join(EVID, n + '-tarjeta.png'));
    await modulo(p, 3); const reglas = await p.evaluar("document.getElementById('ptsReglasCont').textContent"); assert.match(reglas, /30 días exactos \(720 horas\)/); assert.ok(!/180/.test(reglas)); assert.equal(await desborda(p), false); await p.captura(path.join(EVID, n + '-reglas.png'));
    await p.evaluar("goView('clientes');true"); await p.esperar("/100puntos vigentes/.test(document.getElementById('cliTable').textContent)", 15000, 'Clientes muestra el saldo vigente'); assert.equal(await desborda(p), false);
  }));
  test(n + ': canje por productos, por descuento y reversión desde la pantalla', op, () => con({ movil }, async p => {
    ACUM(); await modulo(p, 4); await p.evaluar("document.getElementById('canjeCliSearch').value='Ana';buscarCliCanje()"); await p.esperar("document.querySelector('#canjeCliDrop [onclick]')", 10000); await p.evaluar("document.querySelector('#canjeCliDrop [onclick]').click();true"); await p.esperar("document.getElementById('canjeCatalogoCont')&&document.getElementById('canjeCatalogoCont').children.length>0&&canjeCliActivo", 10000);
    assert.match(await p.evaluar("document.getElementById('canjeCliCard').textContent"), /2\.000puntos.*Vencen el/); await p.evaluar("addCanjeCart('vino');addCanjeCart('vino');true"); assert.equal(await p.evaluar("(function(){var c=document.getElementById('canjeCliCard'),v=c.querySelector('.pts-vence').getBoundingClientRect();return v.top>=c.firstElementChild.getBoundingClientRect().bottom;})()"), true, 'el vencimiento no se solapa'); assert.equal(await desborda(p), false); await p.captura(path.join(EVID, n + '-canje.png'));
    await p.evaluar("confirmarCanje()"); assert.match(await toast(p), /Canje exitoso — 1\.000 pts/); assert.equal(t.cli().puntos_saldo, 1000); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 18); assert.equal(await p.evaluar("INVENTARIO.find(function(x){return x.id==='vino'}).stock"), 18);
    await modulo(p); await p.evaluar("document.getElementById('ptsBusca').value='Ana';buscarPtsCliente()"); await p.clic('#ptsBuscaRes .pts-canje-row .pts-btn.grn'); await p.esperar("/Canje aplicado/.test(document.getElementById('toast').textContent)", 10000); assert.equal(t.cli().puntos_saldo, 500);
    await p.evaluar("renderPtsHistorialCanjes()"); await p.evaluar("(async function(){var b=[].slice.call(document.querySelectorAll('#ptsHistCanjeCont button')).find(function(x){return /vino/i.test(x.closest('tr').textContent)&&!/CANJE ant/.test(x.closest('tr').textContent);});await revertirCanje(decodeURIComponent(b.getAttribute('onclick').match(/decodeURIComponent\\('(.*)'\\)/)[1]));})()");
    assert.match(await toast(p), /1\.000 pts devueltos/); assert.equal(t.cli().puntos_saldo, 1500); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 20); await p.esperar("/revertido/.test(document.getElementById('ptsHistCanjeCont').textContent)", 10000); assert.equal(await avisos(p), '');
  }));
}
test('POS: la respuesta de la acreditación se pierde y el reintento automático no duplica', op, () => con({}, async p => {
  let c = 0; p.perder = (m, r) => /puntos_acreditar_venta/.test(r) && c++ === 0 ? 'despues' : 'ok'; await vender(p); assert.equal(c, 2); assert.equal(t.cli().puntos_saldo, 100); assert.equal(await avisos(p), '');
}));
test('POS: sin conexión para acreditar, la venta queda pendiente con aviso visible y se acredita al volver (una vez)', op, () => con({}, async p => {
  p.perder = (m, r) => /puntos_acreditar_venta/.test(r) ? 'antes' : 'ok'; await vender(p); assert.match(await toast(p), /pendientes de acreditar/); assert.match(await p.evaluar("document.getElementById('mNum').textContent"), /pendientes/); assert.equal(t.cli().puntos_saldo, 0);
  p.perder = () => 'ok'; await p.evaluar('sincronizarPuntos()'); await p.evaluar('sincronizarPuntos()'); assert.equal(t.cli().puntos_saldo, 100); assert.equal(t.movs(WA, 'acumulacion'), 1);
}));
test('POS: exclusiones vigentes (mayorista, descuento por línea, crédito) registran la venta sin puntos', op, () => con({}, async p => {
  await vender(p, "document.getElementById('chkMayorista').checked=true;"); await vender(p, 'cart[0].descItem=1000;'); await vender(p, "document.getElementById('chkCartera').checked=true;document.getElementById('abonoInicial').value='0';");
  assert.equal(t.num(`SELECT count(*) FROM ventas WHERE created_at>='2026-12-01 00:00-05'`), 3); assert.equal(t.cli().puntos_saldo, 0); assert.ok(!p.log.some(x => /puntos_acreditar/.test(x)));
}));
test('canje por productos con respuesta perdida: queda "Reintentar", el carrito se bloquea y el reintento no descuenta dos veces', op, () => con({}, async p => {
  ACUM(); await modulo(p, 4); await p.evaluar("consultarPuntos('Ana',1).then(function(d){selCliCanje(JSON.stringify(d[0]));})"); await sleep(600); await p.evaluar("addCanjeCart('vino');true"); p.perder = (m, r) => /canjear_productos/.test(r) ? 'despues' : 'ok'; await p.evaluar('confirmarCanje()');
  assert.match(await p.evaluar("document.getElementById('btnConfirmarCanje').textContent"), /Reintentar/); await p.evaluar("addCanjeCart('vino');quitarCliCanje();true"); assert.equal(await p.evaluar("canjeCart[0].qty+'|'+!!canjeCliActivo"), '1|true'); await p.captura(path.join(EVID, 'canje-sin-confirmacion.png'));
  p.perder = () => 'ok'; await p.evaluar('confirmarCanje()'); assert.match(await toast(p), /Canje exitoso/); assert.equal(t.cli().puntos_saldo, 1500); assert.equal(t.movs(WA, 'canje'), 1); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 19);
}));
test('canje por descuento y reversión con respuesta perdida: repetir usa la misma operación', op, () => con({}, async p => {
  ACUM(); await modulo(p); p.perder = (m, r) => /rpc\/puntos_(canjear|revertir)/.test(r) ? 'despues' : 'ok'; await p.evaluar(`aplicarCanje('${WA}','Ana',2000,'${WA}')`); assert.match(await avisos(p), /No llegó la confirmación/); p.perder = () => 'ok'; await p.evaluar(`aplicarCanje('${WA}','Ana',2000,'${WA}')`); assert.equal(t.cli().puntos_saldo, 1500); assert.equal(t.movs(WA, 'canje'), 1);
  const id = t.uno(`SELECT id FROM puntos_transacciones WHERE tipo='canje' AND ciclo=1`), rev = `revertirCanje(${lit(JSON.stringify({ id, puntos: 500, wa: WA }))})`; p.perder = (m, r) => /revertir/.test(r) ? 'despues' : 'ok'; await p.evaluar(rev); p.perder = () => 'ok'; await p.evaluar(rev); assert.equal(t.cli().puntos_saldo, 2000); assert.equal(t.movs(WA, 'devolucion'), 1);
}));
test('pestaña nueva abierta con saldo en memoria que ya venció: no canjea, lo explica y actualiza', op, () => con({}, async p => {
  ACUM(); await modulo(p, 4); await p.evaluar("consultarPuntos('Ana',1).then(function(d){selCliCanje(JSON.stringify(d[0]));})"); await sleep(600); await p.evaluar("addCanjeCart('vino');true"); t.uno(`UPDATE puntos_clientes SET vence_at=now() WHERE whatsapp='${WA}'`);
  await p.evaluar('confirmarCanje()'); assert.match(await avisos(p), /no tiene puntos vigentes/); await p.evaluar(`aplicarCanje('${WA}','Ana',2000,'${WA}')`); assert.equal(t.cli().puntos_saldo, 0); assert.equal(t.movs(WA, 'canje'), 0); assert.equal(t.movs(WA, 'vencimiento'), 1); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 20);
}));
test('reversión de un canje anterior al reinicio desde la pantalla: devuelve inventario y avisa que no devuelve puntos', op, () => con({}, async p => {
  await modulo(p, 0); await p.evaluar(`revertirCanje(${lit(JSON.stringify({ id: 'd0000000-0000-4000-8000-000000000002', puntos: 800, wa: WA }))})`); assert.match(await toast(p), /sin devolver puntos/); assert.equal(t.cli().puntos_saldo, 0); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), 21);
}));
test('eliminar: un cliente con movimientos no se elimina (ni de Clientes ni del programa); uno sin movimientos sí', op, () => con({}, async p => {
  await p.evaluar("goView('clientes');true"); await sleep(800); const f = t.foto(); await p.evaluar(`eliminarCliente('${ANA}','Ana','${WA}')`); await p.evaluar(`eliminarPtsCliente('${WB}','Beto','b0000000-0000-4000-8000-000000000002')`); assert.equal((await avisos(p)).split('tiene movimientos de puntos').length, 3); assert.equal(t.foto(), f);
  t.uno(`INSERT INTO clientes_frecuentes(id,nombre,whatsapp) VALUES ('22222222-2222-4222-8222-222222222222','Sin puntos','555')`); await p.evaluar("eliminarCliente('22222222-2222-4222-8222-222222222222','Sin','555')"); assert.equal(t.num(`SELECT count(*) FROM clientes_frecuentes WHERE whatsapp='555'`), 0);
}));
for (const may of [false, true]) test('cotización desde la pantalla ' + (may ? 'marcada mayorista: no acredita' : 'elegible: acredita y muestra los puntos'), op, () => con({ movil: may }, async p => {
  await p.evaluar("goView('cotizaciones');true").catch(() => { }); await p.evaluar('cargarCotizacionesSB()'); await p.evaluar(`convertirCotVenta(COTIZACIONES.find(function(c){return c._sbId==='${COT2}';}).id)`); await p.esperar("document.getElementById('convMayorista')", 15000); if (may) await p.clic('#convMayorista');
  await p.captura(path.join(EVID, 'cotizacion-' + may + '.png')); await p.evaluar('confirmarConversionCot()'); const body = await p.evaluar("document.getElementById('convCotBody').textContent"); assert.match(body, /Venta registrada/); assert.equal(/Puntos de esta venta: 100/.test(body), !may); assert.equal(t.cli().puntos_saldo, may ? 0 : 100);
}));
test('zona del equipo distinta y saldo cumplido con la pantalla abierta: el POS muestra 0', op, () => con({ zona: 'Pacific/Auckland' }, async p => {
  ACUM(); await p.evaluar('loadClis()'); assert.equal(await p.evaluar(`saldoPtsDe({whatsapp:'${WA}'})`), 2000); assert.equal(await p.evaluar(`(PUNTOS_SALDOS['${WA}'].vence_at=new Date(Date.now()-1).toISOString(),saldoPtsDe({whatsapp:'${WA}'}))`), 0);
}));
test('sin el SQL instalado o sin conexión la pantalla lo dice: no inventa saldos', op, () => con({}, async p => {
  p.perder = (m, r) => /rpc\/puntos/.test(r) ? 'antes' : 'ok'; await p.evaluar(`loadClis().then(function(){goView('pos');selCli(JSON.stringify(clisDB.find(function(c){return c.id==='${ANA}';})));})`); await p.esperar("/No se pudo consultar/.test(document.getElementById('cliPts').textContent)", 15000); await p.evaluar("goView('puntos');true"); await p.esperar("/Error al cargar/.test(document.getElementById('ptsBuscaRes').textContent)", 15000);
}));

/* ======================= PESTANA ANTIGUA (version publicada 8515e55) ======================= */
{
  const n = 'pestaña antigua: ';
  const exito = /Canje exitoso|Canje aplicado|Canje revertido/;
  test(n + 'canje por productos, por descuento, reversión, acumulación y borrado no cambian NADA', op, () => con({ version: 'vieja' }, async p => {
    ACUM(); const c = t.productos([{ prod_id: 'vino', cantidad: 1 }], 500).json, f = t.foto(); assert.equal(await p.evaluar('PUNTOS_VENCIMIENTO'), 180);
    const limpiar = "document.getElementById('toast').textContent='';true";
    const cliente = "canjeCliActivo={id:'a0000000-0000-4000-8000-000000000001',nombre:'Ana Pérez',whatsapp:'" + WA + "',puntos_saldo:99999,puntos_canjeados_total:0};";
    await p.evaluar(limpiar); await p.evaluar(cliente + "canjeCart=[{id:'vino',nombre:'Vino',ptsReq:500,costo:5000,categoria:'Vinos',uds_empaque:1,qty:2}];confirmarCanje()"); assert.equal(t.foto(), f, 'canje por productos'); assert.match(await toast(p), exito, 'RIESGO ACEPTADO: la pestaña anterior ignora el error y anuncia éxito aunque la base no registró nada');
    await p.evaluar(limpiar); await p.evaluar(`aplicarCanje('${WA}','Ana',5000,'x')`); assert.equal(t.foto(), f, 'descuento');
    for (const x of [{ id: c.canje_id, puntos: 500, wa: WA, venta_id: c.venta_id }, { id: 'd0000000-0000-4000-8000-000000000002', puntos: 800, wa: WA, venta_id: 'cccccccc-0000-4000-8000-000000000001' }]) { await p.evaluar(limpiar); await p.evaluar(`revertirCanje(${lit(JSON.stringify(x))})`); assert.equal(t.foto(), f, 'reversión'); }
    await p.evaluar(`procesarPuntosPorVenta({id:'${c.venta_id}'},80000,100,'Ana','${WA}')`); await p.evaluar(`procesarPuntosPorVenta({id:'${c.venta_id}'},80000,100,'Otra','444')`); await p.evaluar(`verificarVencimientoPuntos('${WA}')`); assert.equal(t.foto(), f, 'acumulación/vencimiento');
    await p.evaluar(`eliminarCliente('${ANA}','Ana','${WA}')`); await p.evaluar(`eliminarPtsCliente('${WA}','Ana','x')`); assert.equal(t.foto(), f, 'borrado');
  }));
  test(n + 'puntos vencidos tampoco se consumen; ventas y fichas siguen completas y la venta queda por revisar', op, () => con({ version: 'vieja' }, async p => {
    ACUM(); t.uno(`UPDATE puntos_clientes SET vence_at=now()-interval '1 second' WHERE whatsapp='${WA}'`); const f = t.foto(); await p.evaluar(`aplicarCanje('${WA}','Ana',2000,'x')`); assert.equal(t.foto(), f);
    await vender(p); assert.equal(t.num(`SELECT count(*) FROM ventas v JOIN detalle_ventas d ON d.venta_id=v.id WHERE v.puntos_ganados=100 AND v.es_mayorista IS NULL`), 1, 'la venta antigua se registra completa'); assert.equal(t.num(`SELECT stock FROM inventario WHERE id='ron'`), 4); assert.equal(t.num(`SELECT num_pedidos FROM clientes_frecuentes WHERE id='${ANA}'`), 1); assert.equal(t.num(`SELECT puntos FROM clientes_frecuentes WHERE id='${ANA}'`), 0);
    await sleep(600); const x = t.rpc("SELECT public.puntos_por_revisar('lacava')").json; assert.equal(x.length, 1, 'la venta de la pestaña antigua queda identificada'); assert.equal(x[0].estado, 'COMPLETA'); assert.equal(x[0].whatsapp, WA, 'con el WhatsApp que la propia pestaña intentó acumular'); assert.equal(t.movs(WA, 'acumulacion'), 1, 'sin acreditarse por suposición');
  }));
  const VC = 'cccccccc-0000-4000-8000-000000000001', FILA = "VENTAS_MES=[{id:'" + VC + "',id_cliente:'lacava',estado:'canje',numero_venta:5,total:0,subtotal:0,domicilio:0,descuento:0,puntos_ganados:0}];";
  test(n + 'RIESGO ACEPTADO (pérdida de garantía frente a A): editar un canje desde una pestaña anterior SÍ altera el inventario; detalle, venta, saldo, movimientos y dinero no', op, () => con({ version: 'vieja' }, async p => {
    const resto = () => t.foto().replace(/inventario:\S+/, ''), f = resto(); await p.evaluar(FILA + "abrirEditarVenta('" + VC + "').then(function(){editVentaElimItem(0);return guardarEdicionVenta();})"); assert.equal(t.num("SELECT stock FROM inventario WHERE id='vino'"), 21, 'la pérdida de garantía es real: la cubre el corte operativo'); assert.equal(resto(), f, 'todo lo demás sigue protegido');
  }));
  test(n + 'editar una venta NORMAL sigue funcionando', op, () => con({ version: 'vieja' }, async p => {
    const v = t.venta({ total: 8000, pts: 0 }); t.uno("UPDATE detalle_ventas SET prod_id='vino' WHERE venta_id='" + v + "'"); await p.evaluar("VENTAS_MES=[{id:'" + v + "',id_cliente:'lacava',estado:'completada',numero_venta:9,total:8000,subtotal:8000,domicilio:0,descuento:0,puntos_ganados:0}];abrirEditarVenta('" + v + "').then(function(){editVentaChgQty(0,1);return guardarEdicionVenta();})");
    assert.equal(t.num("SELECT cantidad FROM detalle_ventas WHERE venta_id='" + v + "'"), 2); assert.equal(t.num("SELECT stock FROM inventario WHERE id='vino'"), 19); assert.equal(t.num("SELECT total FROM ventas WHERE id='" + v + "'"), 16000);
  }));
}
for (const movil of [false, true]) test('versión nueva (' + (movil ? 'móvil' : 'escritorio') + '): un canje no se edita y las ventas por revisar se muestran con su fecha y lo que falta', op, () => con({ movil, zona: 'Asia/Tokyo' }, async p => {
  const f = t.foto(); await p.evaluar("VENTAS_MES=[{id:'cccccccc-0000-4000-8000-000000000001',id_cliente:'lacava',estado:'canje'}];abrirEditarVenta('cccccccc-0000-4000-8000-000000000001')"); assert.match(await avisos(p), /Un canje no se edita/); assert.equal(t.foto(), f);
  pg.sql("INSERT INTO ventas(id,id_cliente,total,subtotal,puntos_ganados) VALUES ('eeeeeeee-0000-4000-8000-000000000001','lacava',75000,75000,93); INSERT INTO detalle_ventas(venta_id,prod_id,producto_nombre,cantidad,precio_unitario,precio_total) VALUES ('eeeeeeee-0000-4000-8000-000000000001','ron','Ron',1,75000,75000)", { rol: 'anon' });
  await modulo(p); await p.esperar("document.getElementById('ptsPorRevisar')&&document.getElementById('ptsPorRevisar').textContent.length>0", 10000); const x = await p.evaluar("document.getElementById('ptsPorRevisar').textContent"); assert.match(x, /1 venta por comprobar sin acreditar/); assert.match(x, /93 pts/); assert.match(x, /falta: WhatsApp, posible descuento, confirmar que no es mayorista/); assert.match(x, /hora Colombia/); assert.equal(await desborda(p), false); await p.captura(path.join(EVID, (movil ? 'móvil' : 'escritorio') + '-por-revisar.png'));
}));
test('versión nueva: venta pendiente editada desde la pantalla conserva el dato de descuento y se acredita por su estado final', op, () => con({}, async p => {
  p.perder = (m, r) => /puntos_acreditar_venta/.test(r) ? 'antes' : 'ok'; await vender(p); const v = t.uno("SELECT venta_id FROM puntos_ventas");   /* la acreditacion sigue sin llegar hasta terminar la edicion */
  await p.evaluar("fetch(SB+'/rest/v1/ventas?id=eq." + v + "&select=*',{headers:H}).then(function(r){return r.json();}).then(function(d){VENTAS_MES=d;return abrirEditarVenta('" + v + "');}).then(function(){document.getElementById('editVentaProdSel').value='vino';document.getElementById('editVentaQty').value=1;editVentaAgregarItem();return guardarEdicionVenta();})");
  assert.equal(t.uno("SELECT string_agg(prod_id||':'||desc_item, ',' ORDER BY prod_id) FROM detalle_ventas WHERE venta_id='" + v + "'"), 'ron:0,vino:0'); assert.equal(t.movs(WA, 'acumulacion'), 0); p.perder = () => 'ok'; await p.evaluar('sincronizarPuntos()'); assert.equal(t.cli().puntos_saldo, 110, '88.000 / 800'); assert.equal(t.movs(WA, 'acumulacion'), 1);
}));
