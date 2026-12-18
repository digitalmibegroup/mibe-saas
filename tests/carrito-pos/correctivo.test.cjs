'use strict';
/* Lote correctivo del carrito: espera, limpieza, mayorista, validaciones del cobro, datos del cliente y venta incompleta.
   Chrome sin cabeza, Supabase simulado, datos ficticios. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { entorno, js, pasos, sleep, EVID } = require('./comun.cjs');
let E;
before(async () => { E = await entorno(); });
after(async () => { if (E) await E.cerrar(); });
const op = { timeout: 150000 };
const con = async fn => { const p = await E.abrir('despues'); try { await fn(p); } finally { await p.fin(); } };
const ev = (p, x) => p.evaluar(x);

const ANA = [js.escribir('cliN', 'Ana'), js.clic('#cliDrop .cdi')];
const DESC = [js.clic('.desc-tog')];
const INICIAL = { cart: 0, cliente: null, nombre: '', wa: '', dir: '', det: '', mayorista: false, credito: false, abono: '', dias: '30', pago: 'efectivo', origen: null,
  efectivo: '', cambio: 'none', desc: '', tipo: 'pct', descuento: 0, cajaDesc: 'none', domicilio: 0, domCampo: '', bolsa: false, bolsaValor: 0, bolsaCampo: '', total: '$0', boton: 'Registrar venta' };
const ESTADO = `(function(){var v=function(i){return document.getElementById(i).value;};return{cart:cart.length,cliente:cliActivo&&cliActivo.nombre,nombre:v('cliN'),wa:v('cliW'),dir:v('cliDir'),det:v('cliDet'),
  mayorista:document.getElementById('chkMayorista').checked,credito:document.getElementById('chkCartera').checked,abono:v('abonoInicial'),dias:v('carteraDias'),pago:pago,origen:pagoOrigen,
  efectivo:v('efectivoRecibido'),cambio:document.getElementById('cambioResult').style.display,desc:v('descInput'),tipo:descFacturaTipo,descuento:descFactura,cajaDesc:document.getElementById('descFactura').style.display,
  domicilio:domicilio,domCampo:v('domInput'),bolsa:bolsaActiva,bolsaValor:bolsa,bolsaCampo:v('bolsaInput'),total:document.getElementById('totVal').textContent,boton:document.getElementById('btnReg').textContent};})()`;
const estado = p => ev(p, ESTADO);
const libre = p => p.esperar('__lcUpd.estado().ocupado===false', 8000, 'el aviso de actualizacion no quedo bloqueado');
/* carrito con TODO lleno: cliente, mayorista, credito por transferencia, descuento, domicilio, bolsa */
const LLENO = [...ANA, js.clic('#chkMayorista'), js.producto(0), js.producto(1), js.escribir('domInput', 3000), js.clic('#chkBolsa'), js.escribir('bolsaInput', 500), ...DESC, js.clic('#descTipoVal'), js.escribir('descInput', 4000),
  js.clic('#poCredito'), js.escribir('abonoInicial', 5000), js.escribir('carteraDias', 12), js.clic('#credMedioTr'), js.clic('#credOrigenes [data-origen="Nequi"]'), js.clic('.cred-ok')];
/* efectivo recibido y cambio (contado) */
const CON_EFECTIVO = [...ANA, js.producto(0), js.escribir('domInput', 3000), ...DESC, js.escribir('descInput', 10), js.clic('#poEfectivo'), js.escribir('efectivoRecibido', 100000)];
const guardarEspera = async p => { await ev(p, 'guardarEnEspera()'); await sleep(250); };
const vender = async p => { await ev(p, 'doVenta()'); await sleep(350); };
const recuperar = async (p, filas) => { p.datos['/rest/v1/ventas_espera'] = filas; await ev(p, 'cargarVentasEsperaSB().then(function(){renderEspera();return true;})'); await ev(p, 'recuperarEspera(0)'); await sleep(250); };
const item = { id: 'p1', nombre: 'Vino ficticio', cat: 'Vinos', qty: 1, precio: 41000, total: 41000, esUnidad: false, uds_empaque: 1, descItem: 0 };
const fila = extra => [Object.assign({ id: 'e1', numero_local: 1, label: 'Pedido', cart: [item], domicilio: 0, bolsa_activa: false, bolsa: 0 }, extra)];

test('espera: el descuento en % y en pesos se guarda como importe y vuelve igual al recuperar', op, () => con(async p => {
  for (const [tipo, valor, importe, total] of [['pct', 10, 4100, '$36.900'], ['val', 3000, 3000, '$38.000']]) {
    await pasos(p, [js.producto(0), ...DESC, ...(tipo === 'val' ? [js.clic('#descTipoVal')] : []), js.escribir('descInput', valor)]);
    p.escrituras.length = 0; await guardarEspera(p);
    const cuerpo = p.escrituras.find(e => e.ruta === 'ventas_espera').cuerpo;
    assert.equal(cuerpo.descuento, importe);
    assert.deepEqual(await estado(p), INICIAL);
    await recuperar(p, fila({ descuento: cuerpo.descuento }));
    const s = await estado(p); assert.deepEqual([s.tipo, s.desc, s.descuento, s.total, s.cajaDesc], ['val', String(importe), importe, total, 'block']);
    await pasos(p, [js.clic('.btn-clr')]);
  }
}));

test('espera: pedidos antiguos y sin descuento no heredan nada del carrito que estaba en pantalla', op, () => con(async p => {
  for (const extra of [{}, { descuento: 0 }, { descuento: null, domicilio: null, bolsa: null, bolsa_activa: null }]) {
    await pasos(p, LLENO);
    await recuperar(p, fila(extra));
    assert.deepEqual(await estado(p), Object.assign({}, INICIAL, { cart: 1, total: '$41.000' }));
    await pasos(p, [js.clic('.btn-clr')]);
  }
  /* antiguo con descuento en pesos */
  await pasos(p, [js.producto(1), ...DESC, js.escribir('descInput', 50)]);
  await recuperar(p, fila({ descuento: 1000 }));
  const s = await estado(p); assert.deepEqual([s.descuento, s.total], [1000, '$40.000']);
}));

test('espera: si el guardado falla se conserva todo y se puede reintentar', op, () => con(async p => {
  await pasos(p, LLENO); const antes = await estado(p);
  const m = p.manejador; p.manejador = (a, u, c) => (a === 'POST' && u.pathname.endsWith('/ventas_espera') ? { codigo: 500, cuerpo: {} } : m(a, u, c));
  await guardarEspera(p);
  assert.deepEqual(await estado(p), antes);
  p.manejador = m; await guardarEspera(p);
  assert.deepEqual(await estado(p), INICIAL);
}));

test('limpieza campo por campo tras Limpiar pedido, guardar en espera y registrar', op, () => con(async p => {
  for (const carrito of [LLENO, CON_EFECTIVO]) for (const accion of ['limpiar', 'espera', 'venta']) {
    await pasos(p, carrito);
    const lleno = await estado(p); assert.ok(lleno.cart && lleno.cliente);
    if (accion === 'limpiar') await pasos(p, [js.clic('.btn-clr')]);
    if (accion === 'espera') await guardarEspera(p);
    if (accion === 'venta') { await vender(p); assert.ok(await ev(p, "document.getElementById('modal').classList.contains('o')"), 'venta registrada'); await ev(p, 'newVenta();true'); }
    assert.deepEqual(await estado(p), INICIAL, accion);
    assert.deepEqual(await ev(p, "[document.querySelectorAll('.pago-g .po.on')[0].id,document.getElementById('creditoResumen').style.display,document.getElementById('cliTag').style.display]"), ['poEfectivo', 'none', 'none']);
  }
}));

test('fallo antes de registrar la venta: se conservan los datos y el boton queda disponible', op, () => con(async p => {
  for (const ruta of ['/inventario', '/ventas']) {
    await pasos(p, LLENO); const antes = await estado(p);
    const m = p.manejador; p.manejador = (a, u, c) => (a !== 'GET' && u.pathname.endsWith(ruta) ? { codigo: 500, cuerpo: {} } : m(a, u, c));
    await vender(p);
    assert.deepEqual(await estado(p), antes, ruta);
    assert.equal(await ev(p, "document.getElementById('btnReg').disabled"), false);
    p.manejador = m; await vender(p); assert.deepEqual(await estado(p), INICIAL, 'el reintento registra');
    await ev(p, 'newVenta();true');
  }
}));

test('mayorista: condicion de la venta, sin PATCH a la ficha, sin puntos y sin arrastre', op, () => con(async p => {
  await pasos(p, [...ANA, js.producto(0), js.producto(1), js.clic('#chkMayorista')]); await sleep(200);
  assert.equal(p.escrituras.length, 0, 'marcar mayorista no escribe nada');
  await vender(p);
  const venta = p.escrituras.find(e => e.ruta === 'ventas').cuerpo;
  assert.deepEqual([venta.es_mayorista, venta.puntos_ganados], [true, 0]);
  assert.ok(!p.escrituras.some(e => e.ruta.startsWith('rpc/')), 'sin acreditacion de puntos');
  assert.ok(!p.escrituras.some(e => e.cuerpo && 'es_mayorista' in e.cuerpo && e.ruta === 'clientes_frecuentes'));
  await ev(p, 'newVenta();true');
  p.escrituras.length = 0; await pasos(p, [...ANA, js.producto(0), js.producto(1)]); await vender(p);
  const otra = p.escrituras.find(e => e.ruta === 'ventas').cuerpo;
  assert.equal(otra.es_mayorista, false); assert.ok(otra.puntos_ganados > 0);
}));

const ERR = { cliente: /cliente registrado/, abono: /abono inicial no es válido/, supera: /supera el total/, plazo: /1 a 365/ };
const teclear = async (p, id, texto) => { await ev(p, `(function(){var e=document.getElementById('${id}');e.value='';e.focus();return true;})()`); await p.digitos(texto); await sleep(80); };

test('credito: rechazos al aceptar y al registrar, sin escrituras ni botones bloqueados', op, () => con(async p => {
  const casos = [['abono', 'abonoInicial', -5000, ERR.abono], ['abono', 'abonoInicial', 41001, ERR.supera], ['abono', 'abonoInicial', { teclas: '5-' }, ERR.abono], ['abono', 'abonoInicial', { teclas: '1e999' }, ERR.abono],
    ['plazo', 'carteraDias', 0, ERR.plazo], ['plazo', 'carteraDias', -5, ERR.plazo], ['plazo', 'carteraDias', 366, ERR.plazo], ['plazo', 'carteraDias', 1.5, ERR.plazo], ['plazo', 'carteraDias', 999999999, ERR.plazo], ['plazo', 'carteraDias', { teclas: '3-' }, ERR.plazo]];
  /* sin cliente registrado (nombre libre) */
  await pasos(p, [js.escribir('cliN', 'Pedro Libre'), js.producto(0), js.clic('#poCredito'), js.clic('.cred-ok')]);
  assert.match(await ev(p, "document.getElementById('credError').textContent"), ERR.cliente);
  assert.equal((await estado(p)).credito, false);
  await ev(p, "cancelarCreditoPOS();document.getElementById('chkCartera').checked=true;true");
  p.escrituras.length = 0; await vender(p);
  assert.equal(p.escrituras.length, 0); assert.match(await ev(p, "document.getElementById('toast').textContent"), ERR.cliente);
  await pasos(p, [js.clic('.btn-clr'), ...ANA, js.producto(0)]);
  for (const [, id, valor, re] of casos) {
    const poner = async () => valor.teclas ? teclear(p, id, valor.teclas) : ev(p, js.escribir(id, valor));
    await pasos(p, [js.clic('#poCredito')]); await poner();
    await pasos(p, [js.clic('.cred-ok')]);
    assert.match(await ev(p, "document.getElementById('credError').textContent"), re, 'al aceptar ' + JSON.stringify(valor));
    assert.ok(await ev(p, "document.getElementById('modalCreditoPOS').style.display==='flex'"), 'la ventana sigue abierta para corregir');
    assert.equal((await estado(p)).credito, false);
    /* mismo dato ya aplicado: se rechaza tambien al registrar */
    await poner();   /* con la ventana abierta, para que las teclas lleguen al campo */
    await ev(p, "document.getElementById('modalCreditoPOS').style.display='none';document.getElementById('chkCartera').checked=true;true");
    if (valor.teclas) assert.equal(await ev(p, "document.getElementById('"+id+"').validity.badInput"), true, 'el texto invalido sigue en el campo');
    p.escrituras.length = 0;
    await ev(p, 'abrirConfirmacionVenta();true');
    assert.notEqual(await ev(p, "document.getElementById('modalConfirmVenta').style.display"), 'flex', 'no se abre la confirmacion ' + JSON.stringify(valor));
    await vender(p);
    assert.equal(p.escrituras.length, 0, 'sin escrituras ' + JSON.stringify(valor));
    assert.deepEqual(await ev(p, "[document.getElementById('btnReg').disabled,document.getElementById('btnReg').textContent,cart.length]"), [false, 'Registrar venta', 1]);
    await libre(p);
    await ev(p, "desactivarCreditoPOS();document.getElementById('abonoInicial').value='';document.getElementById('carteraDias').value='30';updateTot();true");
  }
}));

test('credito: abono vacio, cero y parcial; plazos limite y vacio', op, () => con(async p => {
  for (const [abono, dias, esperado, plazo] of [['', '', 0, 30], [0, 1, 0, 1], [20000, 365, 20000, 365]]) {
    await pasos(p, [...ANA, js.producto(0), js.clic('#poCredito'), js.escribir('abonoInicial', abono), js.escribir('carteraDias', dias), js.clic('.cred-ok')]);
    p.escrituras.length = 0; await vender(p);
    const v = p.escrituras.find(e => e.ruta === 'ventas').cuerpo;
    assert.deepEqual([v.estado, v.abono, v.saldo_pendiente, v.puntos_ganados], ['credito', esperado, 41000 - esperado, 0]);
    assert.equal(Math.round((Date.parse(v.fecha_vencimiento_cartera) - Date.now()) / 86400000), plazo);
    assert.equal(p.escrituras.find(e => e.ruta === 'cartera').cuerpo.saldo_pendiente, 41000 - esperado);
    assert.equal(!!p.escrituras.find(e => e.ruta === 'cartera_abonos'), esperado > 0);
    await ev(p, 'newVenta();true');
  }
}));

test('credito: abono igual al total se confirma como CONTADO, con su medio y origen y las reglas normales de puntos', op, () => con(async p => {
  const comprobar = async (medio, origen) => {
    p.escrituras.length = 0; await vender(p);
    const v = p.escrituras.find(e => e.ruta === 'ventas').cuerpo;
    assert.deepEqual([v.estado, v.metodo_pago, v.notas, 'abono' in v, 'saldo_pendiente' in v], ['completada', medio, origen ? 'Origen: ' + origen : undefined, false, false]);
    assert.ok(v.puntos_ganados > 0, 'gana puntos'); assert.ok(p.escrituras.some(e => e.ruta === 'rpc/puntos_acreditar_venta'));
    assert.ok(!p.escrituras.some(e => e.ruta === 'cartera' || e.ruta === 'cartera_abonos'));
    await ev(p, 'newVenta();true');
  };
  /* al aceptar el modal: pide confirmacion */
  await pasos(p, [...ANA, js.producto(0), js.producto(1), js.escribir('domInput', 20000), js.clic('#poCredito'), js.escribir('abonoInicial', 103000), js.clic('#credMedioTr'), js.clic('#credOrigenes [data-origen="Nequi"]'), 'window.__al.length=0;true', js.clic('.cred-ok')]);
  assert.match(await ev(p, "window.__al.join('|')"), /CONTADO en transferencia · Nequi/);
  let s = await estado(p); assert.deepEqual([s.credito, s.pago, s.origen], [false, 'transferencia', 'Nequi']);
  await comprobar('transferencia', 'Nequi');
  /* cancelar la confirmacion deja la ventana abierta sin cambiar nada */
  await pasos(p, [...ANA, js.producto(0), js.producto(1), js.escribir('domInput', 20000), js.clic('#poCredito'), js.escribir('abonoInicial', 103000), 'window.confirm=function(){return false;};true', js.clic('.cred-ok')]);
  assert.ok(await ev(p, "document.getElementById('modalCreditoPOS').style.display==='flex'")); assert.equal((await estado(p)).credito, false);
  /* el total baja hasta igualar el abono despues de aplicar: se informa y se registra como contado */
  await pasos(p, [js.escribir('abonoInicial', 61000), js.clic('.cred-ok')]); assert.equal((await estado(p)).credito, true);
  await ev(p, "chgQty(cart[1].cartKey,-1);true");
  await ev(p, 'abrirConfirmacionVenta();true');
  assert.match(await ev(p, "document.getElementById('confirmVentaBody').innerText"), /se registra como venta de contado/i);
  await ev(p, 'cerrarConfirmacionVenta();true');
  await comprobar('efectivo', null);
}));

test('descuento general: limites, total mayor que cero y sin escrituras al rechazar', op, () => con(async p => {
  await pasos(p, [js.producto(0), ...DESC]);
  const poner = async (tipo, valor) => { await pasos(p, [js.clic(tipo === 'pct' ? '#descTipoPct' : '#descTipoVal')]); if (valor.teclas) await teclear(p, 'descInput', valor.teclas); else await pasos(p, [js.escribir('descInput', valor)]); };
  const rechazo = async (re, que) => {
    p.escrituras.length = 0; await vender(p); assert.equal(p.escrituras.length, 0, que);
    assert.match(await ev(p, "document.getElementById('toast').textContent"), re, que);
    assert.deepEqual(await ev(p, "[document.getElementById('btnReg').disabled,cart.length]"), [false, 1], que);
    await libre(p);
  };
  for (const [tipo, valor, re] of [['pct', 101, /0 y 100/], ['pct', -1, /0 y 100/], ['pct', { teclas: '5-' }, /no es un número/], ['val', 41001, /\$0 y \$41\.000/], ['val', -5000, /\$0 y/], ['val', { teclas: '1e999' }, /no es un número/]]) {
    await poner(tipo, valor);
    const s = await estado(p); assert.deepEqual([s.descuento, s.total], [0, '$41.000'], 'no se aplica ' + JSON.stringify(valor));
    assert.match(await ev(p, "document.getElementById('descPreview').textContent"), re);
    await rechazo(re, JSON.stringify(valor));
    await guardarEspera(p); assert.equal(p.escrituras.length, 0, 'tampoco se guarda en espera'); assert.equal((await estado(p)).cart, 1);
  }
  await poner('pct', 100); assert.equal((await estado(p)).total, '$0'); await rechazo(/mayor que cero/, '100 % sin domicilio');
  await poner('val', 41000); await rechazo(/mayor que cero/, 'todo en pesos');
  /* con domicilio el total es mayor que cero; vacio equivale a 0 */
  await pasos(p, [js.escribir('domInput', 3000), js.escribir('efectivoRecibido', 0), js.clic('#poEfectivo'), js.escribir('efectivoRecibido', 5000)]);
  await poner('pct', 100);
  assert.deepEqual(await ev(p, "[document.getElementById('totVal').textContent,document.getElementById('cambioResult').textContent]"), ['$3.000', '✓ Cambio: $2.000']);
  p.escrituras.length = 0; await vender(p);
  let v = p.escrituras.find(e => e.ruta === 'ventas').cuerpo; assert.deepEqual([v.total, v.descuento], [3000, 41000]);
  await ev(p, 'newVenta();true');
  await pasos(p, [js.producto(0), ...DESC, js.escribir('descInput', '')]); p.escrituras.length = 0; await vender(p);
  v = p.escrituras.find(e => e.ruta === 'ventas').cuerpo; assert.deepEqual([v.total, v.descuento], [41000, 0]);
}));

test('datos del cliente: vaciar campos opcionales persiste; un fallo no muestra un exito falso', op, () => con(async p => {
  /* la ficha simulada aplica de verdad los PATCH */
  const m = p.manejador; let modo = 'ok';
  p.manejador = (a, u, c) => {
    if (a === 'PATCH' && u.pathname.endsWith('/clientes_frecuentes')) {
      const b = JSON.parse(c); p.escrituras.push({ m: a, ruta: 'clientes_frecuentes', cuerpo: b });
      if (modo === 'error') return { codigo: 500, cuerpo: {} };
      if (modo === 'nada') return { codigo: 200, cuerpo: [] };
      const ficha = p.clientes.find(x => 'eq.' + x.id === u.searchParams.get('id')); Object.assign(ficha, b); return { codigo: 200, cuerpo: [ficha] };
    }
    return m(a, u, c);
  };
  await pasos(p, ANA);
  const vaciar = ['editCliWa', 'editCliDir', 'editCliDet'].map(id => js.escribir(id, ''));
  for (modo of ['error', 'nada']) {
    await pasos(p, [js.clic('.cli-tag-btn'), ...vaciar]); await ev(p, 'guardarEditarCliente()'); await sleep(200);
    assert.equal(await ev(p, "document.getElementById('editCliModal').style.display"), 'flex', 'la edicion se conserva');
    assert.equal(await ev(p, "document.getElementById('editCliWa').value"), '');
    assert.match(await ev(p, "document.getElementById('toast').textContent"), /Error al guardar/);
    assert.deepEqual(await ev(p, "[cliActivo.whatsapp,document.getElementById('cliW').value,document.getElementById('cliDir').value]"), ['3001112233', '3001112233', 'Calle Falsa 123']);
    await ev(p, 'cerrarEditarCliente();true');
  }
  modo = 'ok'; p.escrituras.length = 0;
  await pasos(p, [js.clic('.cli-tag-btn'), js.escribir('editCliNombre', ''), ...vaciar]); await ev(p, 'guardarEditarCliente()'); await sleep(200);
  assert.equal(p.escrituras.length, 0, 'el nombre es obligatorio');
  await pasos(p, [js.escribir('editCliNombre', 'Ana Ficticia')]); await ev(p, 'guardarEditarCliente()'); await sleep(200);
  assert.deepEqual(p.escrituras[0].cuerpo, { nombre: 'Ana Ficticia', whatsapp: null, direccion: null, detalle: null });
  /* volver a consultar: sigue vacio */
  await pasos(p, [js.clic('.cli-tx')]); await ev(p, 'loadClis().then(function(){return true;})');
  assert.deepEqual(await ev(p, "(function(){var c=clisDB.find(function(x){return x.id==='c-ana';});return[c.whatsapp,c.direccion,c.detalle];})()"), [null, null, null]);
  await pasos(p, ANA);
  assert.deepEqual(await ev(p, "[document.getElementById('cliW').value,document.getElementById('cliDir').value,document.getElementById('cliDet').value]"), ['', '', '']);
  /* la vista Clientes no cambia; lo que no envia tampoco se borra en el carrito */
  await pasos(p, [js.clic('.cli-tx'), js.escribir('cliN', 'Luis'), js.clic('#cliDrop .cdi')]); p.escrituras.length = 0;
  await ev(p, "abrirEditarCliente(encodeURIComponent(JSON.stringify(cliActivo)));true"); await pasos(p, [js.escribir('editCliWa', '')]); await ev(p, 'guardarEditarCliente()'); await sleep(200);
  assert.deepEqual(p.escrituras[0].cuerpo, { nombre: 'Luis Prueba' });
  assert.equal(await ev(p, "document.getElementById('cliW').value"), '3004445566');
}));

test('venta ya registrada con fallo posterior: no se puede reenviar ni guardar en espera', op, () => con(async p => {
  for (const modo of ['rechazo', 'red']) {
    await pasos(p, [...ANA, js.producto(0)]);
    const m = p.manejador;
    if (modo === 'rechazo') p.manejador = (a, u, c) => (a === 'POST' && u.pathname.endsWith('/detalle_ventas') ? { codigo: 500, cuerpo: {} } : m(a, u, c));
    else await ev(p, "window.__f=window.fetch;window.fetch=function(u,o){return String(u).indexOf('detalle_ventas')>=0&&o&&o.method==='POST'?Promise.reject(new Error('red')):window.__f.apply(this,arguments);};true");
    p.escrituras.length = 0; await vender(p);
    assert.equal(p.escrituras.filter(e => e.ruta === 'ventas').length, 1);
    let s = await estado(p); assert.deepEqual([s.cart, s.boton], [1, 'Venta #041 registrada · INCOMPLETA'], modo);
    assert.equal(await ev(p, "document.getElementById('btnReg').disabled"), true);
    if (modo === 'rechazo') await p.captura(path.join(EVID, 'venta-ya-registrada.png'));
    p.escrituras.length = 0; await ev(p, 'window.__al.length=0;true');
    await vender(p); await ev(p, 'abrirConfirmacionVenta();true'); await guardarEspera(p);
    await ev(p, 'chgQty(cart[0].cartKey,1);true'); await vender(p);
    assert.equal(p.escrituras.length, 0, 'ni reenvio, ni espera');
    assert.match(await ev(p, "window.__al.join('|')"), /YA quedó registrada/);
    await libre(p);
    p.manejador = m; if (modo === 'red') await ev(p, 'window.fetch=window.__f;true');
    await pasos(p, [js.clic('.btn-clr')]); assert.deepEqual(await estado(p), INICIAL);
  }
}));

/* Venta creada y CARTERA incompleta: ni cierre normal ni limpieza, y sin reenvio posible */
for (const [nombre, ruta, motivo] of [['falla crear la cartera', '/cartera', /la cuenta por cobrar no se creó/], ['se crea la cartera y falla el abono inicial', '/cartera_abonos', /el abono inicial de .5\.000 no se guardó/]]) {
  test('cartera incompleta: ' + nombre, op, () => con(async p => {
    await pasos(p, [...ANA, js.producto(0), js.producto(1), js.clic('#poCredito'), js.escribir('abonoInicial', 5000), js.clic('.cred-ok')]);
    const antes = await estado(p);
    const m = p.manejador; p.manejador = (a, u, c) => {
      if (a === 'POST' && u.pathname.endsWith(ruta)) { p.escrituras.push({ m: a, ruta: ruta.slice(1), cuerpo: JSON.parse(c) }); return { codigo: 500, cuerpo: {} }; }
      return m(a, u, c);
    };
    await ev(p, 'window.__al.length=0;true'); p.escrituras.length = 0; await vender(p);
    const veces = r => p.escrituras.filter(e => e.ruta === r).length;
    assert.deepEqual([veces('ventas'), veces('cartera'), veces('cartera_abonos')], [1, 1, ruta === '/cartera' ? 0 : 1]);
    assert.equal(veces('inventario'), 2, 'un solo descuento por producto, sin revertir ni repetir');
    const avisos = await ev(p, "window.__al.join('|')");
    assert.match(avisos, /#041 YA EXISTE, pero quedó INCOMPLETA/); assert.match(avisos, motivo);
    assert.equal(await ev(p, "document.getElementById('modal').classList.contains('o')"), false, 'sin cierre normal');
    assert.deepEqual(await estado(p), Object.assign({}, antes, { boton: 'Venta #041 registrada · INCOMPLETA' }), 'el pedido se conserva para revisarlo');
    assert.equal(await ev(p, "document.getElementById('btnReg').disabled"), true);
    await libre(p);
    if (ruta === '/cartera') await p.captura(path.join(EVID, 'cartera-incompleta.png'));
    /* registrar de nuevo, por cualquier camino, no escribe nada */
    p.manejador = m; p.escrituras.length = 0;
    await vender(p); await ev(p, 'abrirConfirmacionVenta();true'); await guardarEspera(p);
    await ev(p, 'chgQty(cart[0].cartKey,1);true'); await vender(p);
    assert.equal(p.escrituras.length, 0, 'sin escrituras');
    assert.notEqual(await ev(p, "document.getElementById('modalConfirmVenta').style.display"), 'flex');
    await libre(p);
    /* Limpiar pide confirmacion: si no se acepta, el pedido sigue; si se acepta, empieza uno nuevo */
    await ev(p, 'window.__al.length=0;window.__c=window.confirm;window.confirm=function(t){window.__al.push(t);return false;};true');
    await pasos(p, [js.clic('.btn-clr')]);
    assert.match(await ev(p, "window.__al.join('|')"), /quedó registrada pero INCOMPLETA/);
    assert.equal((await estado(p)).cart, 2);
    await ev(p, 'window.confirm=window.__c;true'); await pasos(p, [js.clic('.btn-clr')]);
    assert.deepEqual(await estado(p), INICIAL);
    p.escrituras.length = 0; await pasos(p, [js.producto(2)]); await vender(p);
    assert.equal(p.escrituras.filter(e => e.ruta === 'ventas').length, 1, 'el pedido nuevo se registra');
    assert.ok(await ev(p, "document.getElementById('modal').classList.contains('o')"));
  }));
}

test('credito completo: conserva el cierre normal, sin preguntas al limpiar', op, () => con(async p => {
  await pasos(p, [...ANA, js.producto(0), js.clic('#poCredito'), js.escribir('abonoInicial', 5000), js.clic('.cred-ok')]);
  await ev(p, 'window.__al.length=0;true'); p.escrituras.length = 0; await vender(p);
  assert.deepEqual(['ventas', 'cartera', 'cartera_abonos'].map(r => p.escrituras.filter(e => e.ruta === r).length), [1, 1, 1]);
  assert.ok(await ev(p, "document.getElementById('modal').classList.contains('o')"), 'modal de venta registrada');
  assert.match(await ev(p, "document.getElementById('mNum').textContent"), /#041.*CRÉDITO/);
  assert.deepEqual(await estado(p), INICIAL);
  await ev(p, 'newVenta();window.__al.length=0;true'); await pasos(p, [js.producto(0), js.clic('.btn-clr')]);
  assert.equal(await ev(p, 'window.__al.length'), 0); await libre(p);
}));
