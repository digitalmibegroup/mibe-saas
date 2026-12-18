'use strict';
/* Carrito en tablet (vertical y horizontal) y PC, contraido y expandido: UNA sola columna en el orden pedido y UNA sola zona de
   desplazamiento; sin recortes, superposiciones ni desplazamiento horizontal; nombres y precios del catalogo completos; acciones finales
   alcanzables con la rueda del raton (PC) o con gesto tactil (tablet); ventana de credito dentro de la pantalla, tambien con un teclado
   SIMULADO (espacio visible al 55 %). Emulacion de Chrome: no sustituye una prueba en la tablet real. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { entorno, js, pasos, sleep, EVID } = require('./comun.cjs');
let E;
before(async () => { E = await entorno(); fs.mkdirSync(EVID, { recursive: true }); });
after(async () => { if (E) await E.cerrar(); });

const TAMANOS = [['tablet-vertical', 768, 1024, true, true], ['tablet-vertical', 800, 1280, true, false], ['tablet-horizontal', 1024, 768, true, true],
  ['tablet-horizontal', 1280, 800, true, false], ['pc', 1366, 768, false, true], ['pc', 1920, 1080, false, false]];

const MEDIR = `(function(){
  var vis=function(s){return s.split('|').map(function(x){return document.querySelector(x);}).find(function(e){return e&&e.getClientRects().length;})||null;};
  var car=document.querySelector('.pos-r'),cuerpo=document.querySelector('.pos-cuerpo'),rc=car.getBoundingClientRect(),fallos=[];
  if(document.documentElement.scrollWidth>window.innerWidth+1)fallos.push('pagina con desplazamiento horizontal');
  [car,cuerpo,document.querySelector('.pos-foot'),document.querySelector('.pos-s'),document.getElementById('posItems')].forEach(function(e){if(e.scrollWidth>e.clientWidth+1)fallos.push('desborde horizontal en '+(e.id||e.className));});
  /* orden de una sola columna: cada bloque empieza donde termina el anterior o mas abajo */
  var ORDEN=['.pos-s','#posItems','#domInput','#chkBolsa','.tot-row','.desc-tog','#descFactura','.pago-g','#creditoResumen|#cambioWrap|#pagoOrigenBadge','#btnReg','.btn-esp','.btn-clr','.btn-hist'];
  var previo=null;
  ORDEN.forEach(function(s){var e=vis(s);if(!e){if(['#descFactura','#creditoResumen|#cambioWrap|#pagoOrigenBadge'].indexOf(s)<0)fallos.push('no visible '+s);return;}
    var b=e.getBoundingClientRect();if(b.left<rc.left-1||b.right>rc.right+1)fallos.push(s+' sale del carrito');
    if(previo&&b.top<previo.b-1)fallos.push(s+' no queda debajo de '+previo.s);previo={s:s,b:b.bottom};});
  ['#cliN|.cli-tag-btn','.cli-add|.cli-tx','#domInput','.desc-tog','#poEfectivo','#poTransferencia','#poCredito','#btnReg','.btn-esp','.btn-clr','.btn-hist'].forEach(function(s){
    var e=vis(s);if(e&&e.getBoundingClientRect().height<43.5)fallos.push(s+' mide '+Math.round(e.getBoundingClientRect().height)+' px');});
  car.querySelectorAll('button,.po-lbl,.tot-val,.cobro-lbl').forEach(function(e){if(e.getClientRects().length&&e.scrollWidth>e.clientWidth+1)fallos.push('texto cortado: '+e.textContent.trim().slice(0,30));});
  var cn=document.getElementById('cliN');if(cn.getClientRects().length){var cs=getComputedStyle(cn),ps=getComputedStyle(cn,'::placeholder'),cv=document.createElement('canvas').getContext('2d');cv.font=ps.fontWeight+' '+ps.fontSize+' '+cs.fontFamily;
    var texto=cv.measureText(cn.placeholder).width,util=cn.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight);if(texto>util)fallos.push('texto de la barra de cliente cortado');}
  document.querySelectorAll('#pgrid .pc-name,#pgrid .pc-price,#pgrid .pc').forEach(function(e){if(e.scrollWidth>e.clientWidth+1||(e.classList.contains('pc-name')&&e.scrollHeight>e.clientHeight+1))fallos.push('catalogo cortado: '+e.textContent.trim().slice(0,30));});
  var zonas=[car].concat([...car.querySelectorAll('*')]).filter(function(e){var o=getComputedStyle(e).overflowY;return (o==='auto'||o==='scroll')&&e.getClientRects().length;}).map(function(e){return e.id||e.className;});
  return{fallos:fallos,carrito:Math.round(rc.width),catalogo:Math.round(document.querySelector('.pos-l').getBoundingClientRect().width),
    columnasCatalogo:getComputedStyle(document.getElementById('pgrid')).gridTemplateColumns.split(' ').length,
    menuOculto:document.body.classList.contains('pos-sb-off'),zonasScroll:zonas,barra:cuerpo.offsetWidth-cuerpo.clientWidth,
    recorrido:cuerpo.scrollHeight-cuerpo.clientHeight};
})()`;

/* Acciones finales realmente a la vista y sin nada encima (se ignora el aviso temporal) */
const ALCANCE = `(function(){var t=document.getElementById('toast');if(t)t.style.visibility='hidden';
  return['#btnReg','.btn-esp','.btn-clr','.btn-hist'].filter(function(s){var e=document.querySelector(s),b=e.getBoundingClientRect(),x=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);return !(x===e||e.contains(x))||b.bottom>innerHeight+1;});})()`;

const POS = "document.querySelector('.pos-cuerpo').scrollTop";
/* gesto real: rueda del raton o deslizamiento con el dedo; dy>0 baja */
async function deslizar(p, tactil, dy) {
  const c = await p.evaluar("(function(){var b=document.querySelector('.pos-cuerpo').getBoundingClientRect();return{x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2),h:b.height};})()");
  for (let i = 0; i < 12; i++) {
    if (tactil) {
      const alto = Math.round(Math.min(c.h * 0.7, 500)), signo = dy > 0 ? 1 : -1;
      await p.cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y + signo * alto / 2 }] });
      for (let k = 1; k <= 8; k++) await p.cmd('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: c.x, y: c.y + signo * (alto / 2 - alto * k / 8) }] });
      await p.cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else await p.cmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x: c.x, y: c.y, deltaX: 0, deltaY: dy });
    await sleep(220);
  }
  await sleep(300);
  return p.evaluar(POS);
}

const MODAL = `(function(){var c=document.querySelector('#modalCreditoPOS .cred-caja').getBoundingClientRect(),ok=document.querySelector('.cred-ok').getBoundingClientRect(),
  alto=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--vvh'))||innerHeight,top=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--vvt'))||0;
  return{dentro:c.top>=top-1&&c.bottom<=top+alto+1&&c.left>=0&&c.right<=innerWidth+1,accion:ok.top>=top-1&&ok.bottom<=top+alto+1&&ok.height>=47};})()`;

const informe = [];
function comprobar(m, que) {
  assert.deepEqual(m.fallos, [], que);
  assert.deepEqual(m.zonasScroll, ['pos-cuerpo'], que + ': una sola zona de desplazamiento');
}
for (const [tipo, w, h, tactil, capturas] of TAMANOS) {
  test(`${tipo} ${w}x${h}`, { timeout: 120000 }, async () => {
    const p = await E.abrir('despues', [w, h, tactil]);
    const foto = async n => { if (capturas) await p.captura(path.join(EVID, `${tipo}-${w}x${h}-${n}.png`)); };
    try {
      await sleep(400); comprobar(await p.evaluar(MEDIR), 'vacio');
      await pasos(p, [js.escribir('cliN', 'Ana'), js.clic('#cliDrop .cdi'), js.producto(0), js.producto(1), js.producto(2), js.producto(3), js.clic('#poEfectivo'), js.escribir('efectivoRecibido', 200000)]);
      await sleep(2600); await p.evaluar(POS + '=0;true');   /* sin el aviso temporal; arriba */
      const lleno = await p.evaluar(MEDIR); comprobar(lleno, 'con productos'); await foto('1-arriba');
      await pasos(p, [js.clic('.desc-tog')]); comprobar(await p.evaluar(MEDIR), 'con descuento'); await p.evaluar(POS + '=0;true');
      const abajo = await deslizar(p, tactil, 600);
      const fin = await p.evaluar("(function(){var c=document.querySelector('.pos-cuerpo');return c.scrollHeight-c.clientHeight;})()");
      assert.ok(abajo >= fin - 2, `el ${tactil ? 'gesto tactil' : 'raton'} llega al final (${abajo} de ${fin})`);
      assert.deepEqual(await p.evaluar(ALCANCE), [], 'acciones finales alcanzables'); await foto('2-abajo');
      assert.equal(await deslizar(p, tactil, -600), 0, 'tambien sube');

      /* expandir: solo cambia la anchura */
      await pasos(p, ['toggleExpandCart();true']); await sleep(500);
      const amplio = await p.evaluar(MEDIR); comprobar(amplio, 'expandido');
      await pasos(p, ['toggleExpandCart();true']); await sleep(500);

      await pasos(p, [js.clic('#poCredito'), js.clic('#credMedioTr')]); await sleep(400);
      const modal = await p.evaluar(MODAL); await foto('3-credito');
      await p.evaluar(`document.documentElement.style.setProperty('--vvh','${Math.round(h * 0.55)}px');document.documentElement.style.setProperty('--vvt','0px');document.getElementById('abonoInicial').focus();true`);
      await sleep(500); const teclado = await p.evaluar(MODAL);
      const fila = { tamano: `${w}x${h}`, tipo, carrito: lleno.carrito, carritoExpandido: amplio.carrito, catalogo: lleno.catalogo, columnasCatalogo: lleno.columnasCatalogo,
        menuOculto: lleno.menuOculto, barraDesplazamientoPx: lleno.barra, recorridoPx: fin, modal, teclado };
      informe.push(fila); console.log(JSON.stringify(fila));
      assert.equal(lleno.carrito, 400); assert.equal(amplio.carrito, w <= 900 ? 400 : 480);
      assert.ok(tactil || lleno.barra >= 8, 'barra de desplazamiento visible para el raton');
      assert.ok(modal.dentro && modal.accion, 'ventana de credito: ' + JSON.stringify(modal));
      assert.ok(teclado.dentro && teclado.accion, 'ventana de credito con teclado simulado: ' + JSON.stringify(teclado));
      assert.equal(lleno.menuOculto, w > 768 && w < 1280, 'menu lateral contraido solo en tablet');
    } finally { await p.fin(); }
  });
}

test('PC: la barra de desplazamiento se arrastra con el raton', { timeout: 90000 }, async () => {
  const p = await E.abrir('despues', [1366, 768, false]);
  try {
    await pasos(p, [js.producto(0), js.producto(1), js.producto(2), js.producto(3)]); await sleep(300);
    const c = await p.evaluar("(function(){var e=document.querySelector('.pos-cuerpo');e.scrollTop=0;var b=e.getBoundingClientRect();return{x:Math.round(b.right-6),y:Math.round(b.top+30)};})()");
    await p.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: c.x, y: c.y, button: 'left', buttons: 1, clickCount: 1 });
    for (let k = 1; k <= 10; k++) await p.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: c.x, y: c.y + k * 50, button: 'left', buttons: 1 });
    await p.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c.x, y: c.y + 500, button: 'left', clickCount: 1 });
    await sleep(300);
    assert.ok(await p.evaluar(POS + '>100'), 'arrastrar la barra baja el carrito');
  } finally { await p.fin(); }
});

test('expandir/contraer: contraido por defecto, solo cambia la anchura y conserva la preferencia', { timeout: 90000 }, async () => {
  const p = await E.abrir('despues', [1366, 768, false]);
  try {
    assert.equal(await p.evaluar("document.querySelector('.pos-r').classList.contains('cart-exp')"), false);
    await pasos(p, ['toggleExpandCart();true']); await sleep(400);
    assert.equal(await p.evaluar("localStorage.getItem('lc_pos_expandido')"), 'true');
    await p.recargar(); await p.esperar("typeof INVENTARIO!=='undefined'&&INVENTARIO.length>=4", 20000); await p.evaluar("goView('pos');true"); await sleep(500);
    const m = await p.evaluar(MEDIR); assert.equal(m.carrito, 480); comprobar(m, 'expandido tras recargar');
  } finally { await p.fin(); }
});

after(() => fs.writeFileSync(path.join(EVID, 'pantallas.json'), JSON.stringify(informe, null, 1)));
