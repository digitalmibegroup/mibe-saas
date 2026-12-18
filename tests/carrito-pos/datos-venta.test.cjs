'use strict';
/* Para entradas equivalentes, la version reorganizada envia EXACTAMENTE los mismos datos que la version base
   (venta, detalle, cartera, abono, gastos, puntos, cliente, espera) y muestra la misma confirmacion. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { entorno, js, pasos, normalizar, sleep, EVID } = require('./comun.cjs');
let E;
before(async () => { E = await entorno(); fs.mkdirSync(EVID, { recursive: true }); });
after(async () => { if (E) await E.cerrar(); });

const cliente = nombre => [js.escribir('cliN', nombre), js.clic('#cliDrop .cdi')];
const productos = idx => idx.map(js.producto);
/* Credito: en la base se marca la casilla y se elige el medio con los botones de pago; ahora se usa la ventana de credito. */
function credito(version, abono, dias, origen) {
  if (version === 'antes') return (origen ? [js.clic('#poTransferencia'), js.clic(`#modalOrigenTransferencia button[onclick*="'${origen}'"]`)] : [js.clic('.po')])
    .concat([js.clic('#chkCartera'), js.escribir('abonoInicial', abono), js.escribir('carteraDias', dias)]);
  return [js.clic('#poCredito'), js.escribir('abonoInicial', abono), js.escribir('carteraDias', dias)]
    .concat(origen ? [js.clic('#credMedioTr'), js.clic(`#credOrigenes [data-origen="${origen}"]`)] : [js.clic('#credMedioEf')], [js.clic('.cred-ok')]);
}
const ESC = {
  'contado efectivo, cliente, domicilio, bolsa y descuento %': v => [...cliente('Ana'), ...productos([0, 1, 1]), js.escribir('domInput', 5000),
    js.clic('#chkBolsa'), js.escribir('bolsaInput', 1000), js.clic('[onclick="toggleDescFactura()"]'), js.escribir('descInput', 10), js.clic('#poEfectivo, .po'), js.escribir('efectivoRecibido', 200000)],
  'contado transferencia Nequi, nombre libre, descuento en $': v => [js.escribir('cliN', 'Pedro Libre'), ...productos([2]), js.clic('#poTransferencia'),
    js.clic(`#modalOrigenTransferencia button[onclick*="'Nequi'"]`), js.clic('[onclick="toggleDescFactura()"]'), js.clic('#descTipoVal'), js.escribir('descInput', 3000)],
  'contado sin cliente ni extras': v => [...productos([3])],
  'credito con abono por transferencia, mayorista': v => [...cliente('Ana'), js.clic('#chkMayorista'), ...productos([0, 3]), js.escribir('domInput', 4000), ...credito(v, 20000, 45, 'Llave Bancolombia')],
  'credito con abono 0 en efectivo y descuento': v => [...cliente('3004445566'), ...productos([1]), js.clic('[onclick="toggleDescFactura()"]'), js.escribir('descInput', 5), ...credito(v, '', 30)]
};

async function correr(version, nombre, fin) {
  const p = await E.abrir(version);
  try {
    await pasos(p, ESC[nombre](version)); await sleep(400);
    const confirma = await p.evaluar("abrirConfirmacionVenta();var t=document.getElementById('confirmVentaBody').innerText;cerrarConfirmacionVenta();t");
    const total = await p.evaluar("document.getElementById('totVal').textContent");
    p.escrituras.length = 0;
    await p.evaluar(fin || 'doVenta()'); await sleep(300);
    return { confirma, total, escr: normalizar(p.escrituras), avisos: await p.evaluar('window.__al') };
  } finally { await p.fin(); }
}

const informe = [];
for (const nombre of Object.keys(ESC)) {
  test('venta — ' + nombre, { timeout: 90000 }, async () => {
    const [a, d] = [await correr('antes', nombre), await correr('despues', nombre)];
    informe.push({ caso: 'venta — ' + nombre, total: d.total, escrituras: d.escr.map(e => e.m + ' ' + e.ruta) });
    assert.ok(a.escr.some(e => e.ruta === 'ventas'), 'la base registro la venta');
    assert.equal(d.total, a.total, 'total a cobrar');
    assert.equal(d.confirma, a.confirma, 'confirmacion previa');
    /* Cambio aprobado: ya no se intenta guardar es_mayorista en la ficha del cliente */
    const marca = e => e.ruta === 'clientes_frecuentes' && e.cuerpo && 'es_mayorista' in e.cuerpo;
    assert.ok(!d.escr.some(marca), 'sin PATCH de mayorista');
    a.escr = a.escr.filter(e => !marca(e));
    assert.deepEqual(d.escr, a.escr, 'datos enviados');
    assert.deepEqual(d.avisos, a.avisos);
  });
}

test('guardar en espera: mismos datos', { timeout: 90000 }, async () => {
  const s = v => [...cliente('Ana'), ...productos([0, 2]), js.escribir('domInput', 3000), js.clic('#chkBolsa'), js.escribir('bolsaInput', 500), js.clic('[onclick="toggleDescFactura()"]'), js.escribir('descInput', 8)];
  ESC.__espera = s;
  const [a, d] = [await correr('antes', '__espera', 'guardarEnEspera()'), await correr('despues', '__espera', 'guardarEnEspera()')];
  informe.push({ caso: 'guardar en espera', total: d.total, escrituras: d.escr.map(e => e.m + ' ' + e.ruta) });
  assert.ok(a.escr.some(e => e.ruta === 'ventas_espera'));
  assert.deepEqual(d.escr, a.escr);
});

test('alta de cliente: mismo registro desde Clientes (base) y desde el carrito (ahora)', { timeout: 90000 }, async () => {
  const datos = [js.escribir('newCliWa', '3009990000'), js.escribir('newCliDir', 'Carrera 9 # 9-99'), js.escribir('newCliDet', 'Casa 3')];
  ESC.__altaA = () => [js.clic('button[onclick="abrirNuevoCliente()"]'), js.escribir('newCliNombre', 'Nuevo Ficticio'), ...datos];
  ESC.__altaD = () => [js.escribir('cliN', 'Nuevo Ficticio'), js.clic('.cli-add'), ...datos];
  const a = await correr('antes', '__altaA', 'guardarNuevoCliente()'), d = await correr('despues', '__altaD', 'guardarNuevoCliente()');
  informe.push({ caso: 'alta de cliente', escrituras: d.escr.map(e => e.m + ' ' + e.ruta) });
  assert.equal(a.escr.length, 1); assert.deepEqual(d.escr, a.escr);
});

after(() => fs.writeFileSync(path.join(EVID, 'datos-venta.json'), JSON.stringify(informe, null, 1)));
