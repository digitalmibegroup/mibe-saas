'use strict';
/* Interaccion del carrito reorganizado: cliente, mayorista y puntos, totales, pago (efectivo, transferencia, credito) y aviso de actualizacion. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { entorno, js, pasos, sleep } = require('./comun.cjs');
let E;
before(async () => { E = await entorno(); });
after(async () => { if (E) await E.cerrar(); });
const op = { timeout: 90000 };
const con = async fn => { const p = await E.abrir('despues'); try { await fn(p); } finally { await p.fin(); } };
const ev = (p, x) => p.evaluar(x);
const visible = (p, sel) => ev(p, `(function(){var e=document.querySelector(${JSON.stringify(sel)});return !!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';})()`);
const estadoPago = p => ev(p, "({pago:pago,origen:pagoOrigen,credito:document.getElementById('chkCartera').checked,abono:document.getElementById('abonoInicial').value,dias:document.getElementById('carteraDias').value,on:[...document.querySelectorAll('.pago-g .po.on')].map(function(b){return b.id;})})");

test('cliente: buscar y seleccionar muestra nombre, WhatsApp, Datos y Mayorista; quitar vuelve a la barra', op, () => con(async p => {
  assert.equal(await visible(p, '#mayWrap'), false, 'Mayorista solo despues de elegir cliente');
  await pasos(p, [js.escribir('cliN', 'Ana')]);
  assert.equal(await ev(p, "document.querySelectorAll('#cliDrop .cdi').length"), 1);
  await pasos(p, [js.clic('#cliDrop .cdi')]);
  assert.deepEqual(await ev(p, "[cliActivo.id,document.getElementById('cliTN').textContent,document.getElementById('cliTW').textContent,document.getElementById('cliW').value,document.getElementById('cliDir').value,document.getElementById('cliDet').value]"),
    ['c-ana', 'Ana Ficticia', '3001112233', '3001112233', 'Calle Falsa 123', 'Apto 2']);
  assert.ok(await visible(p, '#mayWrap')); assert.equal(await visible(p, '#cliN'), false);
  await pasos(p, [js.clic('.cli-tx')]);
  assert.deepEqual(await ev(p, "[cliActivo,document.getElementById('cliN').value,document.getElementById('cliW').value]"), [null, '', '']);
  assert.equal(await visible(p, '#mayWrap'), false); assert.ok(await visible(p, '#cliN'));
}));

test('alta desde el carrito: crea, selecciona, y conserva lo escrito si es duplicado o falla', op, () => con(async p => {
  await pasos(p, [js.escribir('cliN', '3004445566'), js.clic('.cli-add')]);
  assert.equal(await ev(p, "document.getElementById('newCliWa').value"), '3004445566', 'un numero escrito pasa al campo WhatsApp');
  await pasos(p, [js.escribir('newCliNombre', 'Luis Otro')]);
  await ev(p, 'guardarNuevoCliente()'); await sleep(200);
  assert.ok(await visible(p, '#newCliModal input#newCliNombre'), 'duplicado: la ventana sigue abierta');
  assert.match(await ev(p, "document.getElementById('toast').textContent"), /Ya existe un cliente/);
  assert.deepEqual(await ev(p, "[document.getElementById('newCliNombre').value,document.getElementById('newCliWa').value,cliActivo]"), ['Luis Otro', '3004445566', null]);
  p.fallarAlta = true;
  await pasos(p, [js.escribir('newCliWa', '3007770000'), js.escribir('newCliDir', 'Calle 7')]);
  await ev(p, 'guardarNuevoCliente()'); await sleep(200);
  assert.ok(await visible(p, '#newCliNombre'), 'fallo: la ventana sigue abierta');
  assert.deepEqual(await ev(p, "[document.getElementById('newCliNombre').value,document.getElementById('newCliWa').value,document.getElementById('newCliDir').value,cliActivo]"), ['Luis Otro', '3007770000', 'Calle 7', null]);
  p.fallarAlta = false;
  await ev(p, 'guardarNuevoCliente()'); await sleep(200);
  assert.equal(await visible(p, '#newCliNombre'), false, 'creado: la ventana se cierra');
  assert.deepEqual(await ev(p, "[cliActivo&&cliActivo.nombre,document.getElementById('cliTN').textContent,document.getElementById('cliW').value,document.getElementById('cliDir').value]"), ['Luis Otro', 'Luis Otro', '3007770000', 'Calle 7']);
  /* abrir el alta desde Clientes ya no selecciona nada en el carrito */
  await pasos(p, [js.clic('.cli-tx'), "abrirNuevoCliente();true", js.escribir('newCliNombre', 'Solo Clientes')]);
  await ev(p, 'guardarNuevoCliente()'); await sleep(200);
  assert.equal(await ev(p, 'cliActivo'), null);
}));

test('Datos del cliente: editar actualiza lo que usa la venta; un fallo conserva la ventana', op, () => con(async p => {
  await pasos(p, [js.escribir('cliN', 'Ana'), js.clic('#cliDrop .cdi'), js.clic('.cli-tag-btn')]);
  assert.equal(await ev(p, "document.getElementById('editCliWa').value"), '3001112233');
  await pasos(p, [js.escribir('editCliWa', '3001112299'), js.escribir('editCliDir', 'Calle Nueva 5')]);
  await ev(p, 'guardarEditarCliente()'); await sleep(200);
  assert.equal(await visible(p, '#editCliNombre'), false);
  assert.deepEqual(await ev(p, "[cliActivo.whatsapp,cliActivo.direccion,document.getElementById('cliW').value,document.getElementById('cliDir').value,document.getElementById('cliTW').textContent]"),
    ['3001112299', 'Calle Nueva 5', '3001112299', 'Calle Nueva 5', '3001112299']);
  const patch = p.escrituras.find(e => e.m === 'PATCH' && e.ruta === 'clientes_frecuentes');
  assert.deepEqual(patch.cuerpo, { nombre: 'Ana Ficticia', whatsapp: '3001112299', direccion: 'Calle Nueva 5', detalle: 'Apto 2' });
  const m = p.manejador; p.manejador = (a, u, c) => (a === 'PATCH' ? { codigo: 500, cuerpo: {} } : m(a, u, c));
  await pasos(p, [js.clic('.cli-tag-btn'), js.escribir('editCliDir', 'Otra')]);
  await ev(p, 'guardarEditarCliente()'); await sleep(200);
  assert.ok(await visible(p, '#editCliDir')); assert.equal(await ev(p, "document.getElementById('editCliDir').value"), 'Otra');
  assert.equal(await ev(p, 'cliActivo.direccion'), 'Calle Nueva 5', 'no se aplica lo que no se guardo');
}));

test('mayorista y puntos: mismas exclusiones (mayorista, credito, descuento)', op, () => con(async p => {
  await pasos(p, [js.escribir('cliN', 'Ana'), js.clic('#cliDrop .cdi'), js.producto(0), js.producto(1), js.producto(2)]);
  const pts = () => ev(p, "getComputedStyle(document.getElementById('totPts')).display!=='none'?document.getElementById('totPts').textContent:''");
  const base = await pts(); assert.match(base, /pts/);
  await pasos(p, [js.clic('#chkMayorista')]); await sleep(200);
  assert.equal(await pts(), ''); assert.ok(await visible(p, '#badgeMayorista'));
  assert.equal(p.escrituras.length, 0, 'mayorista es de la venta: no escribe en la ficha');
  await pasos(p, [js.clic('#chkMayorista')]); assert.equal(await pts(), base);
  /* el texto de confirmacion aplica las mismas reglas */
  await pasos(p, [js.clic('#poCredito'), js.clic('.cred-ok')]);
  assert.match(await ev(p, "abrirConfirmacionVenta();document.getElementById('confirmVentaBody').innerText"), /crédito no generan puntos/);
}));

test('totales: descuento %, $, domicilio y bolsa actualizan total, cambio y saldo', op, () => con(async p => {
  await pasos(p, [js.escribir('cliN', 'Ana'), js.clic('#cliDrop .cdi'), js.producto(0), js.producto(1), js.clic('#poEfectivo'), js.escribir('efectivoRecibido', 100000)]);
  const t = () => ev(p, "[document.getElementById('totVal').textContent,document.getElementById('cambioResult').textContent]");
  assert.deepEqual(await t(), ['$83.000', '✓ Cambio: $17.000']);
  await pasos(p, [js.clic('.desc-tog'), js.escribir('descInput', 10)]);
  assert.deepEqual(await t(), ['$74.700', '✓ Cambio: $25.300'], 'el cambio sigue al total');
  await pasos(p, [js.clic('#descTipoVal'), js.escribir('descInput', 3000), js.escribir('domInput', 5000), js.clic('#chkBolsa'), js.escribir('bolsaInput', 1000)]);
  assert.deepEqual(await t(), ['$86.000', '✓ Cambio: $14.000']);
  await pasos(p, [js.clic('.desc-tog')]);
  assert.deepEqual(await t(), ['$89.000', '✓ Cambio: $11.000'], 'ocultar el descuento lo quita, como antes');
  await pasos(p, [js.clic('#poCredito'), js.escribir('abonoInicial', 30000)]);
  assert.match(await ev(p, "document.getElementById('carteraSummary').textContent"), /Queda debiendo: \$59\.000/);
  assert.equal(await ev(p, "document.getElementById('credTotal').textContent"), '$89.000');
  await pasos(p, [js.clic('.cred-ok'), js.escribir('domInput', 10000)]);
  assert.match(await ev(p, "document.getElementById('creditoResumenTxt').textContent"), /Saldo pendiente \$64\.000/, 'el saldo sigue al total');
  assert.equal(await ev(p, "document.getElementById('totVal').textContent"), '$94.000');
}));

test('pago: efectivo, transferencia y credito (aceptar, cancelar, reabrir, medio del abono)', op, () => con(async p => {
  await pasos(p, [js.escribir('cliN', 'Ana'), js.clic('#cliDrop .cdi'), js.producto(0), js.clic('#poEfectivo')]);
  assert.ok(await visible(p, '#efectivoRecibido'));
  await pasos(p, [js.clic('#poTransferencia'), js.clic(`#modalOrigenTransferencia button[onclick*="'Nequi'"]`)]);
  let s = await estadoPago(p); assert.deepEqual([s.pago, s.origen, s.credito, s.on], ['transferencia', 'Nequi', false, ['poTransferencia']]);
  assert.match(await ev(p, "document.getElementById('pagoOrigenBadge').textContent"), /Nequi/);
  /* cancelar sin cambios aplicados restaura todo */
  await pasos(p, [js.clic('#poCredito'), js.escribir('abonoInicial', 5000), js.escribir('carteraDias', 10), js.clic('#credMedioEf'), js.clic('.cred-cancel')]);
  s = await estadoPago(p); assert.deepEqual([s.pago, s.origen, s.credito, s.abono, s.dias, s.on], ['transferencia', 'Nequi', false, '', '30', ['poTransferencia']]);
  /* transferencia sin origen no se aplica */
  await pasos(p, [js.clic('#poCredito'), js.clic('#credMedioEf'), js.clic('#credMedioTr')]);
  await pasos(p, [js.clic('.cred-ok')]);
  assert.ok(await visible(p, '#credError')); assert.equal((await estadoPago(p)).credito, false);
  await pasos(p, [js.clic('#credOrigenes [data-origen="Ahorros Bancolombia"]'), js.escribir('abonoInicial', 10000), js.escribir('carteraDias', 15), js.clic('.cred-ok')]);
  s = await estadoPago(p); assert.deepEqual([s.pago, s.origen, s.credito, s.abono, s.dias, s.on], ['transferencia', 'Ahorros Bancolombia', true, '10000', '15', ['poCredito']]);
  assert.equal(await visible(p, '#cambioWrap'), false, 'sin cambio de efectivo en credito');
  assert.match(await ev(p, "document.getElementById('creditoResumenTxt').textContent"), /abono \$10\.000 en transferencia · Ahorros Bancolombia/);
  /* reabrir muestra lo aplicado; Escape cancela y conserva el credito anterior */
  await pasos(p, [js.clic('.cred-res-btn')]);
  assert.deepEqual(await ev(p, "[document.getElementById('abonoInicial').value,document.querySelector('#credOrigenes .cred-op.on').textContent]"), ['10000', 'Ahorros Bancolombia']);
  await pasos(p, [js.escribir('abonoInicial', 999), js.clic('#credMedioEf'), "document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));true"]);
  s = await estadoPago(p); assert.deepEqual([s.pago, s.origen, s.credito, s.abono], ['transferencia', 'Ahorros Bancolombia', true, '10000']);
  assert.equal(await visible(p, '#modalCreditoPOS'), false);
  /* editar: abono en efectivo */
  await pasos(p, [js.clic('#poCredito'), js.clic('#credMedioEf'), js.clic('.cred-ok')]);
  s = await estadoPago(p); assert.deepEqual([s.pago, s.origen, s.credito], ['efectivo', null, true]);
  /* elegir Efectivo vuelve a contado */
  await pasos(p, [js.clic('#poEfectivo')]);
  s = await estadoPago(p); assert.deepEqual([s.pago, s.credito, s.on], ['efectivo', false, ['poEfectivo']]);
  assert.ok(await visible(p, '#efectivoRecibido')); assert.equal(await visible(p, '#creditoResumen'), false);
}));

test('espera, recuperacion, limpieza y registro: mismo comportamiento visible', op, () => con(async p => {
  await pasos(p, [js.escribir('cliN', 'Ana'), js.clic('#cliDrop .cdi'), js.producto(0), js.escribir('domInput', 2000)]);
  await ev(p, 'guardarEnEspera()'); await sleep(200);
  assert.deepEqual(await ev(p, "[cart.length,document.getElementById('cliN').value,document.getElementById('domInput').value,document.getElementById('totVal').textContent]"), [0, '', '', '$0']);
  p.datos['/rest/v1/ventas_espera'] = [{ id: 'e1', numero_local: 1, label: 'Ana', cart: [{ id: 'p2', nombre: 'Ron ficticio 8 años', cat: 'Vinos', qty: 2, precio: 42000, total: 84000, esUnidad: false, uds_empaque: 1, descItem: 0 }], domicilio: 2000, descuento: 0, bolsa_activa: false, bolsa: 0 }];
  await ev(p, 'cargarVentasEsperaSB().then(function(){renderEspera();return true;})');
  await ev(p, 'recuperarEspera(0)'); await sleep(200);
  assert.deepEqual(await ev(p, "[cart.length,document.getElementById('domInput').value,document.getElementById('totVal').textContent]"), [1, '2000', '$86.000']);
  await pasos(p, [js.clic('.btn-clr')]);
  assert.deepEqual(await ev(p, "[cart.length,document.getElementById('totVal').textContent]"), [0, '$0']);
  await pasos(p, [js.escribir('cliN', 'Ana'), js.clic('#cliDrop .cdi'), js.producto(1), js.clic('#poCredito'), js.escribir('abonoInicial', 2000), js.clic('.cred-ok')]);
  await ev(p, 'doVenta()'); await sleep(300);
  const s = await estadoPago(p);
  assert.deepEqual([s.credito, s.on, await visible(p, '#creditoResumen')], [false, ['poEfectivo'], false], 'tras registrar, el credito se desactiva como antes');
  assert.ok(await ev(p, "document.getElementById('modal').classList.contains('o')"), 'ventana de venta registrada');
}));

test('aviso de actualizacion: formularios nuevos sin guardar y operaciones en curso', op, () => con(async p => {
  const sin = () => ev(p, '__lcUpd.estado().sinGuardar');
  await pasos(p, [js.clic('.cli-add')]);
  await p.escribir('#newCliNombre', 'Cliente sin guardar'); await sleep(150);
  assert.ok((await sin()).some(x => /Nombre/.test(x)), 'alta de cliente sin guardar: ' + JSON.stringify(await sin()));
  await pasos(p, ["cerrarNuevoCliente();true"]); assert.deepEqual(await sin(), []);
  await pasos(p, [js.producto(0), js.clic('#poCredito')]);
  await p.escribir('#abonoInicial', '5000'); await sleep(150);
  assert.ok((await sin()).some(x => /Abono inicial/.test(x)), JSON.stringify(await sin()));
  await pasos(p, [js.clic('.cred-cancel')]);
  assert.deepEqual(await sin(), ['venta en curso con 1 producto'], 'el carrito sigue contando como antes');
  const env = await ev(p, '__lcUpd.envueltas()');
  for (const f of ['doVenta', 'guardarNuevoCliente', 'guardarEditarCliente', 'guardarEnEspera']) assert.ok(env.includes(f), f + ' bloquea el aviso mientras guarda');
  p.retenerTodo = true; const liberar = p.retenerEscrituras();
  await pasos(p, [js.escribir('cliN', 'Retenido'), js.clic('.cli-add')]);
  const guardando = ev(p, 'guardarNuevoCliente()'); await sleep(400);
  assert.equal(await ev(p, '__lcUpd.estado().ocupado'), true, 'alta en curso bloquea');
  liberar(); p.retenerTodo = false; await guardando;
}));
