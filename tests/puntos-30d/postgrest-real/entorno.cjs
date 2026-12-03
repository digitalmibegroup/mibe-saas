'use strict';
/* Entorno LOCAL de prueba: PostgreSQL 17 y PostgREST REALES en contenedores (imagenes fijadas por digest, sin descargar),
   publicados solo en 127.0.0.1, con la ESTRUCTURA de la copia anonimizada (sin datos), el hotfix de cotizaciones y "ocultar productos"
   (como produccion, sin H1) y datos ficticios. Contrasenas y llave anon se generan en cada ejecucion y no se guardan.
   Es una version local de prueba: NO se asume que coincida con la de Supabase. Nunca se conecta a staging ni a produccion. */
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const base = require('../../hotfix-cotizaciones/pg/pg-temporal.cjs');

const IMAGEN_PG = 'postgres@sha256:0d938e975177bef9f1f61f3f9dbcf2e0aa0a139568f66d3415ed8892eb97f6ac';
const IMAGEN_REST = 'postgrest/postgrest@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf';
const BIN = process.env.LACAVA_PG_BIN || 'C:/Users/USUARIO/LaCava-herramientas/pg17-extraido/pgsql/bin';
const exe = n => path.join(BIN, n + (process.platform === 'win32' ? '.exe' : ''));
const RAIZ = base.RAIZ;
const DUMP = path.join(RAIZ, '..', 'lacava-staging-anonimizado-20261026-213843.dump');
const DUMP_SHA = '3e235de8bdf4ec06c8ad35b972377c97a94759e4399838dec6e0cf8e151b0885';
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k))); ENV.PGCLIENTENCODING = 'UTF8';
const dormir = ms => new Promise(r => setTimeout(r, ms));

function docker(args, extraEnv) {
  const r = spawnSync('docker', args, { encoding: 'utf8', env: Object.assign({}, process.env, extraEnv || {}), maxBuffer: 1 << 26 });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
function exigir(args, extraEnv) { const r = docker(args, extraEnv); if (!r.ok) throw new Error('docker ' + args[0] + ': ' + r.err); return r.out; }
function disponible() {
  if (!fs.existsSync(exe('psql')) || !fs.existsSync(DUMP)) return false;
  return [IMAGEN_PG, IMAGEN_REST].every(i => docker(['image', 'inspect', i, '--format', '{{.Id}}']).ok);
}
const puertoDe = (nombre, interno) => {
  const m = /^127\.0\.0\.1:(\d+)$/m.exec(exigir(['port', nombre, interno + '/tcp']));
  if (!m) throw new Error('el contenedor ' + nombre + ' no quedo publicado solo en 127.0.0.1');
  return m[1];
};
const jwt = (secreto, carga) => {
  const b = o => Buffer.from(JSON.stringify(o)).toString('base64url'), t = b({ alg: 'HS256', typ: 'JWT' }) + '.' + b(carga);
  return t + '.' + crypto.createHmac('sha256', secreto).update(t).digest('base64url');
};

/* Puerta delante de PostgREST, como la de Supabase: prefijo /rest/v1 y llave obligatoria. No cambia cuerpos, codigos ni permisos.
   "perder(metodo, ruta)" permite simular redes: 'antes' (no llega), 'despues' (se aplica y la respuesta se pierde) u 'ok'. */
function puerta(destino, llave) {
  const estado = { perder: () => 'ok', registro: [] };
  const servidor = http.createServer((req, res) => {
    if (!req.url.startsWith('/rest/v1/')) { res.writeHead(404); return res.end(); }
    const ruta = req.url.slice('/rest/v1'.length), preflight = req.method === 'OPTIONS';
    if (!preflight && req.headers.apikey !== llave) { res.writeHead(401, { 'access-control-allow-origin': '*', 'content-type': 'application/json' }); return res.end('{"message":"No API key"}'); }
    const modo = preflight ? 'ok' : estado.perder(req.method, ruta);
    const apuntar = status => { if (!preflight) estado.registro.push({ metodo: req.method, ruta: ruta.split('?')[0], consulta: ruta.split('?')[1] || '', status, modo }); };
    if (modo === 'antes') { apuntar(null); return req.socket.destroy(); }
    const cabeceras = Object.assign({}, req.headers); delete cabeceras.apikey; delete cabeceras.host; delete cabeceras.connection;
    const subida = http.request({ host: '127.0.0.1', port: destino, method: req.method, path: ruta, headers: cabeceras }, r => {
      apuntar(r.statusCode);
      if (modo === 'despues') { r.resume(); r.on('end', () => req.socket.destroy()); return; }
      res.writeHead(r.statusCode, r.headers); r.pipe(res);
    });
    subida.on('error', () => { res.writeHead(502, { 'access-control-allow-origin': '*' }); res.end(); });
    req.pipe(subida);
  });
  return Object.assign(estado, {
    iniciar: () => new Promise(ok => servidor.listen(0, '127.0.0.1', () => ok('http://127.0.0.1:' + servidor.address().port))),
    cerrar: () => new Promise(ok => { servidor.closeAllConnections(); servidor.close(ok); })
  });
}

async function levantar() {
  if (crypto.createHash('sha256').update(fs.readFileSync(DUMP)).digest('hex') !== DUMP_SHA) throw new Error('la copia anonimizada no coincide con su SHA-256');
  const marca = 'lacava-pr-' + crypto.randomBytes(4).toString('hex'), red = marca + '-red', cBase = marca + '-db', cRest = marca + '-api';
  const clave = crypto.randomBytes(18).toString('hex'), secreto = crypto.randomBytes(40).toString('hex');
  let puertaApi = null;
  const detener = async () => {
    if (puertaApi) await puertaApi.cerrar();
    docker(['rm', '-f', '-v', cRest, cBase]); docker(['network', 'rm', red]);
  };
  try {
    exigir(['network', 'create', red]);
    exigir(['run', '-d', '--pull=never', '--name', cBase, '--network', red, '--network-alias', 'db', '-p', '127.0.0.1::5432',
      '-e', 'POSTGRES_USER=supabase_admin', '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=postgres', IMAGEN_PG, '-c', 'fsync=off', '-c', 'timezone=UTC'], { POSTGRES_PASSWORD: clave });
    const puertoPg = puertoDe(cBase, 5432);
    const envPg = Object.assign({}, ENV, { PGPASSWORD: clave });
    const args = (u, db) => ['-X', '-q', '-t', '-A', '-w', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-h', '127.0.0.1', '-p', puertoPg, '-U', u, '-d', db];
    const resultado = x => { const err = (x.stderr || '').trim(), m = /ERROR:\s+([0-9A-Z]{5}):\s*([^\n]*)/.exec(err); return { ok: x.status === 0, out: (x.stdout || '').split('\r').join('').trim(), err, codigo: m ? m[1] : null, mensaje: m ? m[2] : null }; };
    /* "admin" = llamadas ADMINISTRATIVAS por psql. La aplicacion solo usa la puerta HTTP con la llave anon. */
    const pg = {
      sql(texto, o) { o = o || {}; return resultado(spawnSync(exe('psql'), args(o.usuario || 'supabase_admin', o.db || 'lacava'), { input: (o.rol ? 'SET ROLE ' + o.rol + ';\n' : '') + texto, encoding: 'utf8', env: envPg, maxBuffer: 1 << 26 })); },
      ok(texto, o) { const r = pg.sql(texto, o); if (!r.ok) throw new Error(r.err.slice(0, 2000)); return r.out; },
      /* como en produccion: el rol postgres, administrador SIN superusuario */
      archivoSeguro(f) { return resultado(spawnSync(exe('psql'), args('postgres', 'lacava').concat('-f', f), { encoding: 'utf8', env: envPg, maxBuffer: 1 << 26 })); },
      archivo(f) { const r = pg.archivoSeguro(f); if (!r.ok) throw new Error(path.basename(f) + ': ' + r.err.slice(0, 2000)); return r.out; }
    };
    let listo = false;
    for (let i = 0; i < 120 && !listo; i++) { listo = pg.sql('SELECT 1', { db: 'postgres' }).ok; if (!listo) await dormir(500); }
    if (!listo) throw new Error('PostgreSQL no respondio');
    const S = { db: 'postgres' };
    pg.ok(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD '${clave}';
      CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE CREATEDB BYPASSRLS REPLICATION INHERIT PASSWORD '${clave}';
      GRANT anon, authenticated, service_role, authenticator TO postgres WITH ADMIN TRUE, INHERIT TRUE, SET TRUE;
      GRANT anon, authenticated, service_role TO authenticator WITH INHERIT FALSE, SET TRUE;
      ALTER ROLE anon SET statement_timeout = '3s'; ALTER ROLE authenticated SET statement_timeout = '8s'; ALTER ROLE authenticator SET statement_timeout = '8s';
      CREATE DATABASE lacava OWNER postgres;`, S);
    pg.ok('DROP SCHEMA public CASCADE;');
    const rest = spawnSync(exe('pg_restore'), ['-h', '127.0.0.1', '-p', puertoPg, '-U', 'supabase_admin', '-w', '-d', 'lacava', '--schema-only', '--exit-on-error', DUMP], { env: envPg, encoding: 'utf8' });
    if (rest.status !== 0) throw new Error('pg_restore: ' + rest.stderr);
    pg.ok('GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;');
    pg.archivo(path.join(RAIZ, 'HOTFIX_COT_CONVERSION_ATOMICA.sql'));
    pg.archivo(path.join(RAIZ, 'INVENTARIO_OCULTAR_PRODUCTOS.sql'));

    exigir(['run', '-d', '--pull=never', '--name', cRest, '--network', red, '-p', '127.0.0.1::3000', '-e', 'PGRST_DB_URI', '-e', 'PGRST_JWT_SECRET',
      '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', 'PGRST_DB_MAX_ROWS=1000', IMAGEN_REST], { PGRST_DB_URI: `postgres://authenticator:${clave}@db:5432/lacava`, PGRST_JWT_SECRET: secreto });
    const puertoRest = puertoDe(cRest, 3000);
    const llave = jwt(secreto, { role: 'anon' });
    puertaApi = puerta(puertoRest, llave);
    const url = await puertaApi.iniciar();

    /* llamada de la APLICACION: HTTP real, llave anon */
    const api = async (metodo, ruta, cuerpo, cabeceras) => {
      const r = await fetch(url + '/rest/v1/' + ruta, { method: metodo, headers: Object.assign({ apikey: llave, Authorization: 'Bearer ' + llave, 'Content-Type': 'application/json', Prefer: 'return=representation' }, cabeceras || {}), body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
      const texto = await r.text();
      let json = null; try { json = texto ? JSON.parse(texto) : null; } catch (e) { json = texto; }
      return { status: r.status, json, codigo: json && !Array.isArray(json) ? json.code || null : null, servidor: r.headers.get('server') };
    };
    let servidor = null;
    for (let i = 0; i < 120 && !servidor; i++) {
      try { const r = await api('GET', 'inventario?select=id&limit=1'); if (r.status === 200) servidor = r.servidor; } catch (e) { /* arrancando */ }
      if (!servidor) await dormir(500);
    }
    if (!servidor) throw new Error('PostgREST no respondio: ' + docker(['logs', '--tail', '20', cRest]).err);
    const versiones = { postgresql: pg.ok('SHOW server_version'), postgrest: servidor, imagenPostgresql: IMAGEN_PG, imagenPostgrest: IMAGEN_REST, docker: exigir(['version', '--format', '{{.Server.Version}}']), node: process.version };
    const publicado = [cBase, cRest].map(c => exigir(['port', c])).join('\n');
    return { pg, api, url, llave, puerta: puertaApi, versiones, publicado, detener, registroRest: () => { const r = docker(['logs', cRest]); return r.out + '\n' + r.err; } };
  } catch (e) { await detener(); throw e; }
}

/* Copia temporal de deploy/ donde SOLO cambian la direccion y la llave de la base. */
function pagina(url, llave) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-pr-'));
  const cambiadas = {};
  for (const f of fs.readdirSync(path.join(RAIZ, 'deploy'))) {
    const origen = path.join(RAIZ, 'deploy', f); if (!fs.statSync(origen).isFile() || f === 'catalogo.html') continue;   /* el catalogo publico tiene su propia direccion: no se copia */
    if (!/\.html$/.test(f)) { fs.copyFileSync(origen, path.join(dir, f)); continue; }
    const antes = fs.readFileSync(origen, 'utf8').split('\n');
    let n = 0;
    const despues = antes.map(l => {
      if (l.startsWith("var SB='")) { n++; return "var SB='" + url + "';" + (l.endsWith('\r') ? '\r' : ''); }
      if (l.startsWith("var SK='")) { n++; return "var SK='" + llave + "';" + (l.endsWith('\r') ? '\r' : ''); }
      return l;
    });
    if (n !== 2) throw new Error(f + ': no se encontraron SB y SK una sola vez');
    const texto = despues.join('\n');
    if (/https:\/\/[a-z0-9]+\.supabase\.co/i.test(texto)) throw new Error(f + ': queda una direccion remota de Supabase');
    cambiadas[f] = despues.filter((l, i) => l !== antes[i]).length;
    fs.writeFileSync(path.join(dir, f), texto);
  }
  return { dir, cambiadas };
}
module.exports = { levantar, pagina, disponible, IMAGEN_PG, IMAGEN_REST };
