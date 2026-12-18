'use strict';
/* Ayudas de las pruebas del carrito POS reorganizado. Chrome/Edge sin cabeza, sin DNS externo; Supabase simulado con datos ficticios.
   Versiones: "antes" = deploy/ del commit base (LACAVA_REV_BASE, por defecto 0f6d701); "despues" = deploy/ de esta copia. */
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const { lanzar, sleep } = require('../aviso-actualizacion/cdp.cjs');
const { crear } = require('../aviso-actualizacion/servidor-versiones.cjs');
const RAIZ = path.join(__dirname, '..', '..');
const BASE = process.env.LACAVA_REV_BASE || '0f6d701';
const EVID = process.env.LACAVA_EVIDENCIA || path.join(os.homedir(), 'LaCava-evidencia-local', 'carrito-pos');

const prod = (i, n, p) => ({ id: 'p' + i, nombre: n, categoria: 'Vinos', precio_venta: p, precio_costo: Math.round(p / 2), stock: 40, uds_sueltas: 0, uds_empaque: 1, id_licencia: 'lacava' });
const PRODUCTOS = [prod(1, 'Vino tinto ficticio reserva 750 ml', 41000), prod(2, 'Ron ficticio 8 años', 42000), prod(3, 'Cerveza ficticia six pack', 43000), prod(4, 'Whisky ficticio 12 años 700 ml', 44000)];
const ANA = { id: 'c-ana', id_licencia: 'lacava', nombre: 'Ana Ficticia', whatsapp: '3001112233', direccion: 'Calle Falsa 123', detalle: 'Apto 2', puntos: 0, total_compras: 120000, num_pedidos: 2 };
const LUIS = { id: 'c-luis', id_licencia: 'lacava', nombre: 'Luis Prueba', whatsapp: '3004445566', direccion: '', detalle: '', puntos: 0, total_compras: 50000, num_pedidos: 1 };

function versionBase() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-carrito-antes-'));
  for (const f of ['dashboard_lacava.html', 'index.html', 'sw.js', 'manifest.json', 'catalogo.html'])
    fs.writeFileSync(path.join(dir, f), execFileSync('git', ['show', BASE + ':deploy/' + f], { cwd: RAIZ, maxBuffer: 1 << 27 }));
  return dir;
}

/* Supabase simulado con estado minimo; registra cada escritura (metodo, tabla, filtros, cuerpo). */
function simular(p) {
  p.escrituras = []; p.clientes = [ANA, LUIS].map(c => Object.assign({}, c)); p.fallarAlta = false; p.retenerTodo = false; let n = 0;
  p.manejador = (m, u, cuerpo) => {
    const ruta = u.pathname.replace('/rest/v1/', '');
    if (m === 'GET') {
      if (ruta === 'inventario') return { codigo: 200, cuerpo: PRODUCTOS };
      if (ruta === 'clientes_frecuentes') {
        const w = u.searchParams.get('whatsapp');
        return { codigo: 200, cuerpo: w ? p.clientes.filter(c => 'eq.' + c.whatsapp === w) : p.clientes };
      }
      return null;
    }
    if (p.retenerTodo) return null;                      /* deja que cdp retenga la escritura (operacion en curso) */
    let b = null; try { b = JSON.parse(cuerpo || 'null'); } catch { b = cuerpo; }
    p.escrituras.push({ m, ruta, filtro: u.search, cuerpo: b });
    if (ruta.startsWith('rpc/')) return { codigo: 200, cuerpo: { ok: true } };
    if (ruta === 'clientes_frecuentes' && m === 'POST' && p.fallarAlta) return { codigo: 400, cuerpo: { message: 'error simulado' } };
    if (m === 'POST') {
      const filas = (Array.isArray(b) ? b : [b]).map(x => Object.assign({ id: 'sim-' + ruta + '-' + (++n) }, x, ruta === 'ventas' ? { numero_venta: 41 } : {}));
      if (ruta === 'clientes_frecuentes') p.clientes.push(...filas);
      return { codigo: 201, cuerpo: filas };
    }
    if (m === 'PATCH') return { codigo: 200, cuerpo: [Object.assign({ id: 'sim' }, b)] };
    return { codigo: 200, cuerpo: [] };
  };
}

async function entorno() {
  const antes = versionBase();
  const srv = crear({ antes, despues: path.join(RAIZ, 'deploy') }, 'despues');
  const base = await srv.iniciar(), nav = await lanzar();
  return {
    srv, nav, base,
    /* abre el POS de una version; tam = [ancho, alto, tactil] */
    async abrir(version, tam) {
      srv.cambiar(version);
      const ctx = await nav.contexto(), p = await nav.pagina(ctx, { movil: false });
      simular(p);
      await p.cmd('Page.addScriptToEvaluateOnNewDocument', { source: "window.__al=[];window.confirm=function(m){window.__al.push('C:'+m);return true;};window.alert=function(m){window.__al.push(m);};" });
      if (tam) {
        await p.cmd('Emulation.setDeviceMetricsOverride', { width: tam[0], height: tam[1], deviceScaleFactor: 1, mobile: !!tam[2] });
        await p.cmd('Emulation.setTouchEmulationEnabled', { enabled: !!tam[2] });
      }
      await p.ir(base + '/');
      await p.esperar("getComputedStyle(document.getElementById('app')).display==='flex'&&typeof INVENTARIO!=='undefined'&&INVENTARIO.length>=4", 30000, 'aplicacion con inventario');
      await p.evaluar("goView('pos',document.getElementById('niPOS'));true");
      await p.esperar("document.querySelectorAll('#pgrid .pc').length>=4&&clisDB.length>=2", 10000, 'catalogo y clientes del POS');
      p.version = version;
      p.fin = async () => { await p.cerrar(); await nav.cerrarContexto(ctx); };
      return p;
    },
    async cerrar() { await nav.cerrar(); await srv.cerrar(); fs.rmSync(antes, { recursive: true, force: true }); }
  };
}

const J = JSON.stringify;
const js = {
  escribir: (id, v) => `(function(){var e=document.getElementById(${J(id)});e.value=${J(String(v))};e.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`,
  clic: sel => `(function(){var e=document.querySelector(${J(sel)});if(!e)throw new Error('no existe '+${J(sel)});e.click();return true;})()`,
  producto: i => `(function(){document.querySelectorAll('#pgrid .pc')[${i}].click();return true;})()`
};
async function pasos(p, lista) { for (const s of lista) { await p.evaluar(s); await sleep(120); } }

/* Escrituras comparables: sin marcas de tiempo, ni identificadores que dependen del reloj */
function normalizar(escr) {
  const limpiar = v => {
    if (Array.isArray(v)) return v.map(limpiar);
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v).sort()) {
        if (/^(fecha_vencimiento_cartera|fecha_vence|fecha_vencimiento)$/.test(k) && v[k]) o[k] = String(v[k]).slice(0, 10);
        else if (/^(created_at|ultima_compra|numero_local|fecha|fecha_creacion|fecha_abono|ts)$/.test(k)) o[k] = '<tiempo>';
        else o[k] = limpiar(v[k]);
      }
      return o;
    }
    return v;
  };
  return escr.map(e => ({ m: e.m, ruta: e.ruta, filtro: e.filtro.replace(/numero_local=eq\.\d+/, 'numero_local=eq.<n>'), cuerpo: limpiar(e.cuerpo) }));
}

module.exports = { entorno, js, pasos, normalizar, sleep, EVID, ANA, LUIS, PRODUCTOS, BASE };
