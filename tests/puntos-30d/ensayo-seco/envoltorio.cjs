'use strict';
/* Genera el ENSAYO EN SECO de Puntos 30 dias: INSTALAR + REINICIO (sin cambiar sus reglas) + operaciones ficticias, TODO en UNA transaccion que
   termina en ROLLBACK. No se conecta a nada: solo escribe archivos.
     node tests/puntos-30d/ensayo-seco/envoltorio.cjs --salida <carpeta fuera del repositorio>
     node tests/puntos-30d/ensayo-seco/envoltorio.cjs --veredicto --codigo <codigo de psql> --ensayo <salida> --antes <foto> --despues <foto>
   El codigo de psql NO basta: sin FIN|ROLLBACK como ultima linea la ejecucion esta INCOMPLETA (salida 4); cualquier otro incumplimiento es FALLIDA (salida 5).
   Reglas:
   - Cada entrada debe tener su SHA-256 fijado abajo.
   - De INSTALAR y REINICIO se retiran UNICAMENTE su primera sentencia (BEGIN) y la ultima (COMMIT), localizadas por posicion con un analizador que
     respeta comentarios, cadenas, identificadores y cuerpos $etiqueta$. Todo lo demas se copia byte a byte. Cualquier otro formato se rechaza.
   - Defensa en el SERVIDOR ademas del analizador: un disparador diferido temporal hace fallar cualquier COMMIT de esa transaccion. */
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const RAIZ = path.join(__dirname, '..', '..', '..');
const ENTRADAS = {
  instalar: { ruta: path.join(RAIZ, 'PUNTOS_30D_INSTALAR.sql'), sha256: '86cb368452fd918c73e8d6aedda24c14b14dd98a3437e63732b84c271b3388e7', envuelto: true },
  reinicio: { ruta: path.join(RAIZ, 'PUNTOS_30D_REINICIO.sql'), sha256: '73668f602c77754d1d0fc537f7d9a1afe9f007c23adc9f3352c4cdd7f492910b', envuelto: true },
  antes: { ruta: path.join(__dirname, 'ops-1-antes.sql'), sha256: '81b26234fea3c313fca79a1a1dd8c87138ef5e00945c33e547c1d246959ac333' },
  inerte: { ruta: path.join(__dirname, 'ops-2-inerte.sql'), sha256: '655f5d69f9196120aeacdfd05b3ccea52e16bfb20b1d215ec768ec63a265390f' },
  operaciones: { ruta: path.join(__dirname, 'ops-3-operaciones.sql'), sha256: '942d073f5ab22f392204d90f4342085b7ff4d5b473ac9efba35ed48e80698344' },
  foto: { ruta: path.join(__dirname, 'foto.sql'), sha256: 'd531b73c4d2806c3e9e86e71177bb5ec41faf3dc3882802bf98d6de147a2b2e5' }
};
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const rechazo = m => { const e = new Error('RECHAZADO: ' + m); e.rechazo = true; return e; };

/* Sentencias de nivel superior: {inicio, fin (incluye ';'), texto normalizado sin comentarios}. Falla ante cualquier construccion sin cerrar
   o cualquier '\' fuera de cadenas, comentarios y cuerpos (meta-comandos de psql: \c, \i, \gexec...). */
function sentencias(sql, nombre) {
  const out = []; let i = 0, ini = -1, limpio = '';
  const n = sql.length, marca = () => { if (ini < 0) ini = i; };
  const hasta = (cierre, desde, que) => { const j = sql.indexOf(cierre, desde); if (j < 0) throw rechazo(nombre + ': ' + que + ' sin cerrar'); return j + cierre.length; };
  while (i < n) {
    const c = sql[i], d = sql[i + 1];
    if (c === '-' && d === '-') { const j = sql.indexOf('\n', i); i = j < 0 ? n : j; limpio += ' '; continue; }
    if (c === '/' && d === '*') { let k = 1; i += 2; while (i < n && k) { if (sql[i] === '/' && sql[i + 1] === '*') { k++; i += 2; } else if (sql[i] === '*' && sql[i + 1] === '/') { k--; i += 2; } else i++; } if (k) throw rechazo(nombre + ': comentario sin cerrar'); limpio += ' '; continue; }
    if (/\s/.test(c)) { limpio += ' '; i++; continue; }
    if (c === '\\') throw rechazo(nombre + ': contiene un meta-comando de psql o una barra invertida suelta (posicion ' + i + ')');
    marca();
    if (c === "'") {
      const escapes = /(^|[^A-Za-z0-9_$])[eE]$/.test(sql.slice(Math.max(0, i - 2), i));
      let j = i + 1; for (;;) { if (j >= n) throw rechazo(nombre + ': cadena sin cerrar'); if (escapes && sql[j] === '\\') { j += 2; continue; } if (sql[j] === "'") { if (sql[j + 1] === "'") { j += 2; continue; } break; } j++; }
      limpio += "'…'"; i = j + 1; continue;
    }
    if (c === '"') { i = hasta('"', i + 1, 'identificador'); limpio += '"…"'; continue; }
    if (c === '$' && !/[A-Za-z0-9_$]/.test(sql[i - 1] || '')) { const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i)); if (m) { i = hasta(m[0], i + m[0].length, 'cuerpo ' + m[0]); limpio += '$…$'; continue; } }
    if (c === ';') { out.push({ inicio: ini, fin: i + 1, texto: limpio.replace(/\s+/g, ' ').trim().toUpperCase() }); i++; ini = -1; limpio = ''; continue; }
    limpio += c; i++;
  }
  if (ini >= 0) throw rechazo(nombre + ': hay texto despues de la ultima sentencia terminada en ;');
  return out;
}
/* Ninguna sentencia de control de transaccion o no transaccional puede quedar dentro. */
const PROHIBIDO = /^(BEGIN|COMMIT|END|ROLLBACK|ABORT|START|SAVEPOINT|RELEASE|PREPARE|DISCARD|VACUUM|CLUSTER|REINDEX|COPY|CALL|SET TRANSACTION|SET SESSION|SET CONSTRAINTS|ALTER SYSTEM|CREATE DATABASE|DROP DATABASE|CREATE TABLESPACE|CREATE SUBSCRIPTION|LISTEN|UNLISTEN)\b/;
function validarDentro(lista, nombre) {
  for (const s of lista) if (PROHIBIDO.test(s.texto) || /\bBEGIN ATOMIC\b|\bCONCURRENTLY\b/.test(s.texto)) throw rechazo(nombre + ': sentencia no permitida dentro de la transaccion: ' + s.texto.slice(0, 40));
}
function desenvolver(sql, nombre) {
  const l = sentencias(sql, nombre);
  if (l.length < 3) throw rechazo(nombre + ': no tiene el formato esperado');
  const a = l[0], z = l[l.length - 1];
  if (a.texto !== 'BEGIN' || sql.slice(a.inicio, a.fin) !== 'BEGIN;') throw rechazo(nombre + ': la primera sentencia no es exactamente "BEGIN;"');
  if (z.texto !== 'COMMIT' || sql.slice(z.inicio, z.fin) !== 'COMMIT;') throw rechazo(nombre + ': la ultima sentencia no es exactamente "COMMIT;"');
  validarDentro(l.slice(1, -1), nombre);
  return { cuerpo: sql.slice(0, a.inicio) + sql.slice(a.fin, z.inicio) + sql.slice(z.fin), retirado: [[a.inicio, a.fin], [z.inicio, z.fin]] };
}

const CABECERA = `\\set ON_ERROR_STOP on
\\set ON_ERROR_ROLLBACK off
\\set VERBOSITY verbose
BEGIN;
SET LOCAL idle_in_transaction_session_timeout = '60s';
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '5s';
DO $guardia$ BEGIN
  IF to_regnamespace('staging_marca') IS NULL THEN RAISE EXCEPTION 'ENSAYO: falta staging_marca; no es el staging. No se hizo nada.'; END IF;
END $guardia$;
-- Cualquier COMMIT de esta transaccion falla en el servidor (el ROLLBACK no dispara este disparador).
CREATE TEMP TABLE ensayo_no_confirmar (x int);
CREATE FUNCTION pg_temp.ensayo_impedir_commit() RETURNS trigger LANGUAGE plpgsql AS $g$ BEGIN RAISE EXCEPTION 'ENSAYO: esta transaccion no se puede confirmar' USING ERRCODE = 'XX001'; END $g$;
CREATE CONSTRAINT TRIGGER ensayo_guardia AFTER INSERT ON ensayo_no_confirmar DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pg_temp.ensayo_impedir_commit();
INSERT INTO ensayo_no_confirmar VALUES (1);
`;
const PIE = `
SELECT paso || '|' || detalle FROM ensayo_resultado ORDER BY n;
ROLLBACK;
SELECT 'FIN|ROLLBACK';
`;
const paso = (n, t) => '\n-- ===================== ' + n + ' =====================\n' + t + '\n';

function generar(opciones) {
  opciones = opciones || {};
  const entradas = opciones.entradas || ENTRADAS, textos = {}, procedencia = { generado: new Date().toISOString(), entradas: {} };
  for (const [k, e] of Object.entries(entradas)) {
    const bytes = fs.readFileSync(e.ruta), h = sha(bytes);
    if (h !== e.sha256) throw rechazo(k + ' (' + path.basename(e.ruta) + ') no coincide con su SHA-256 fijado');
    textos[k] = bytes.toString('utf8');
    procedencia.entradas[k] = { archivo: path.basename(e.ruta), sha256: h };
    if (e.envuelto) { const d = desenvolver(textos[k], k); textos[k] = d.cuerpo; procedencia.entradas[k].retirado_bytes = d.retirado; procedencia.entradas[k].cuerpo_sha256 = sha(d.cuerpo); }
    else if (k !== 'foto') validarDentro(sentencias(textos[k], k), k);
  }
  const sql = CABECERA + paso('ESTADO PREVIO', textos.antes) + paso('PUNTOS_30D_INSTALAR.sql sin su BEGIN/COMMIT', textos.instalar) + paso('ESTRUCTURA INERTE', textos.inerte)
    + paso('PUNTOS_30D_REINICIO.sql sin su BEGIN/COMMIT', textos.reinicio) + paso('OPERACIONES FICTICIAS', textos.operaciones) + PIE;
  /* Comprobacion del resultado: un solo BEGIN y un solo ROLLBACK de nivel superior, ningun COMMIT, y ninguna otra sentencia de transaccion. */
  const l = sentencias(sql.split('\n').filter(x => !x.startsWith('\\')).join('\n'), 'resultado');
  const b = l.findIndex(s => s.texto === 'BEGIN'), r = l.findIndex(s => s.texto === 'ROLLBACK');
  if (b !== 0 || r !== l.length - 2 || l.filter(s => PROHIBIDO.test(s.texto)).length !== 2) throw rechazo('el resultado no queda como una unica transaccion terminada en ROLLBACK');
  procedencia.ensayo_sha256 = sha(sql);
  return { sql, procedencia, foto: textos.foto };
}
/* Secuencias cuyo avance esta documentado: ROLLBACK no las deshace. */
const SECUENCIAS_DOCUMENTADAS = ['public.lacava_version_cambios', 'public.ventas_numero_venta_seq'];
const PASOS = ['PARTIDA', 'INERTE', 'PERMISOS', 'CORTE', 'COMPRA', 'COTIZACION', 'CANJE', 'REVERSION', 'DESCUENTO', 'PROTECCION', 'SESION_H1', 'FINAL'];
const lineasDe = t => String(t == null ? '' : t).replace(/^\uFEFF/, '').split('\n').map(l => l.replace(/\r$/, '')).filter(l => l !== '');
/* Contenido minimo para que la comparacion signifique algo: datos, esquema, propietarios, permisos y roles. */
const OBLIGATORIAS = [...['ventas', 'detalle_ventas', 'inventario', 'gastos', 'clientes_frecuentes', 'cartera', 'puntos_clientes', 'puntos_transacciones'].map(t => 'DATOS|public.' + t + '|'),
  'DATOS|app.perfiles_usuario|', 'ESQUEMA|public|', 'ESQUEMA|app|', 'ESQUEMA|staging_marca|', 'RELACION|public.ventas|', 'COLUMNA|public.ventas.', 'RESTRICCION|', 'INDICE|', 'POLITICA|', 'DISPARADOR|',
  'FUNCION|', 'ROL|anon|', 'ROL|authenticated|', 'ROL|postgres|', 'MEMBRESIA|', 'ACL_DEFECTO|', 'COMENTARIOS|', 'SECUENCIA|public.'];
/* Devuelve {estado, seq} o null y deja en motivos por que la foto no sirve. */
function revisarFoto(texto, cual, motivos) {
  const f = lineasDe(texto);
  if (f.pop() !== 'FIN|FOTO') { motivos.push('la foto ' + cual + ' esta incompleta'); return null; }
  const faltan = OBLIGATORIAS.filter(p => !f.some(x => x.startsWith(p)));
  if (faltan.length) { motivos.push('la foto ' + cual + ' esta vacia o parcial; falta: ' + faltan.slice(0, 5).join(' ')); return null; }
  if (f.some(x => x.startsWith('DATOS|') && !/^DATOS\|[^|]+\|\d+:[0-9a-f]{32}$/.test(x))) { motivos.push('la foto ' + cual + ' tiene resumenes de datos vacios o cortados'); return null; }
  return { estado: f.filter(x => !x.startsWith('SECUENCIA|')), seq: new Map(f.filter(x => x.startsWith('SECUENCIA|')).map(x => { const p = x.split('|'); return [p[1], p[2]]; })) };
}
function veredicto({ codigo, ensayo, antes, despues }) {
  const motivos = [], secuencias = [];
  let comparacion = 'sin comparacion', sinMarca = false;
  const l = lineasDe(ensayo);
  if (codigo !== 0) motivos.push('psql salio con codigo ' + codigo);
  else if (l[l.length - 1] !== 'FIN|ROLLBACK') { sinMarca = true; motivos.push('falta FIN|ROLLBACK como ultima linea'); }
  else {
    const pasos = l.map(x => x.split('|')[0]).filter(x => PASOS.includes(x) || x === 'INCOMPATIBILIDAD');
    if (pasos.join() !== PASOS.join()) motivos.push('los pasos del ensayo no son los esperados: ' + pasos.join());
  }
  const a = revisarFoto(antes, 'previa', motivos), d = revisarFoto(despues, 'posterior', motivos);
  if (a && d) {
    comparacion = 'identico';
    if (a.estado.join('\n') !== d.estado.join('\n')) {
      comparacion = 'distinto';
      const A = new Set(a.estado), D = new Set(d.estado);
      motivos.push('el estado posterior difiere: ' + [...a.estado.filter(x => !D.has(x)).map(x => '- ' + x), ...d.estado.filter(x => !A.has(x)).map(x => '+ ' + x)].slice(0, 6).map(x => x.split('|').slice(0, 2).join('|')).join(' ; '));
    }
    for (const s of new Set([...a.seq.keys(), ...d.seq.keys()])) if (a.seq.get(s) !== d.seq.get(s)) {
      secuencias.push(s + ': ' + a.seq.get(s) + ' -> ' + d.seq.get(s));
      if (!SECUENCIAS_DOCUMENTADAS.includes(s)) motivos.push('avanzo una secuencia no documentada: ' + s);
    }
  }
  /* INCOMPLETA solo cuando lo unico que falla es la falta del marcador. */
  const estado = !motivos.length ? 'EXITO' : sinMarca && motivos.length === 1 ? 'INCOMPLETA' : 'FALLIDA';
  return { estado, motivos, secuencias, comparacion };
}
const leerTexto = f => { if (!fs.existsSync(f)) return ''; const b = fs.readFileSync(f); return b[0] === 0xff && b[1] === 0xfe ? b.toString('utf16le') : b.toString('utf8'); };
function mainVeredicto() {
  const arg = n => { const i = process.argv.indexOf('--' + n); if (i < 0 || process.argv[i + 1] === undefined) { console.error('falta --' + n); process.exit(2); } return process.argv[i + 1]; };
  const leer = n => leerTexto(arg(n));
  const c = arg('codigo'), v = veredicto({ codigo: /^\d+$/.test(c) ? Number(c) : c, ensayo: leer('ensayo'), antes: leer('antes'), despues: leer('despues') });
  console.log([v.estado, 'comparacion: ' + v.comparacion, ...v.motivos, ...v.secuencias.map(s => 'SECUENCIA ' + s)].join('\n'));
  process.exit(v.estado === 'EXITO' ? 0 : v.estado === 'INCOMPLETA' ? 4 : 5);
}
function main() {
  if (process.argv.includes('--veredicto')) return mainVeredicto();
  /* --foto <archivo>: la foto previa debe servir ANTES de ejecutar el ensayo. */
  if (process.argv.includes('--foto')) { const m = []; const ok = revisarFoto(leerTexto(process.argv[process.argv.indexOf('--foto') + 1] || ''), 'previa', m); if (!ok) console.log(m.join('\n')); process.exit(ok ? 0 : 5); }
  const i = process.argv.indexOf('--salida'); if (i < 0) { console.error('uso: node envoltorio.cjs --salida <carpeta>'); process.exit(2); }
  const dir = path.resolve(process.argv[i + 1]);
  if (!path.relative(RAIZ, dir).startsWith('..')) { console.error('la carpeta de salida debe estar fuera del repositorio'); process.exit(2); }
  try {
    const g = generar(); fs.mkdirSync(dir, { recursive: true });
    for (const [f, t] of [['ensayo-seco.sql', g.sql], ['foto.sql', g.foto], ['procedencia.json', JSON.stringify(g.procedencia, null, 2)]]) fs.writeFileSync(path.join(dir, f), t, { flag: 'wx' });
    console.log('generado en ' + dir + '\nensayo_sha256 ' + g.procedencia.ensayo_sha256);
  } catch (e) { console.error(e.message); process.exit(e.rechazo ? 3 : 1); }
}
if (require.main === module) main();
module.exports = { generar, desenvolver, sentencias, veredicto, PASOS, SECUENCIAS_DOCUMENTADAS, ENTRADAS, sha, RAIZ };
