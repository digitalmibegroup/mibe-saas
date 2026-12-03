'use strict';
/* Reproduccion LOCAL de staging ca10112ba2 en un PostgreSQL 17 temporal (127.0.0.1), con roles como Supabase:
   superusuario supabase_admin; "postgres" administrador SIN superusuario (CREATEROLE, CREATEDB, BYPASSRLS, miembro con ADMIN de anon/authenticated/...).
   Orden real: copia anonimizada -> paquete v5 + H1 historico -> perfil ficticio -> hotfix de staging -> oculto -> adaptacion por sesion.
   Los archivos de otras copias solo se LEEN y se exige su SHA-256. Nunca se conecta a nada remoto. */
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), net = require('node:net'), crypto = require('node:crypto');
const { spawnSync, spawn } = require('node:child_process');
const BIN = process.env.LACAVA_PG_BIN || 'C:/Users/USUARIO/LaCava-herramientas/pg17-extraido/pgsql/bin';
const exe = n => path.join(BIN, n + (process.platform === 'win32' ? '.exe' : ''));
const R = path.join(__dirname, '..', '..', '..'), HERMANAS = path.join(R, '..');
const REINT = path.join(HERMANAS, 'mibe-saas-reintegracion-v5v8', 'pruebas-locales', 'base-temporal');
const INSUMOS = {
  dump: [path.join(HERMANAS, 'lacava-staging-anonimizado-20261026-213843.dump'), '3e235de8bdf4ec06c8ad35b972377c97a94759e4399838dec6e0cf8e151b0885'],
  h1: [path.join(REINT, 'historico', 'INSTALAR_COMPRAS_H1.octubre-bb45ec8f.generado.sql'), 'bb45ec8fde9897df0fd4122cc6ca665fe412eb7b0a4ea7429a6918c4b5d95b54'],
  hotfix: [path.join(HERMANAS, 'mibe-saas-hotfix-cotizaciones', 'HOTFIX_COT_CONVERSION_ATOMICA_ENSAYO_STAGING_H1.sql'), '1371c20aacf7749e25680c5278c0afa3d493891d4c179617fd72578eb19ec850'],
  oculto: [path.join(R, 'INVENTARIO_OCULTAR_PRODUCTOS.sql'), null],
  sesion: [path.join(REINT, 'H1_HOTFIX_SESION.sql'), 'dfc1be22222759c210c8c2f6286c7df5a837bade995a8fba746a7086738d7359']
};
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k))); ENV.PGCLIENTENCODING = 'UTF8';
const USUARIO_FICTICIO = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const faltan = () => Object.entries(INSUMOS).filter(([, [f]]) => !fs.existsSync(f)).map(([k]) => k).concat(fs.existsSync(exe('psql')) ? [] : ['postgresql']);
function puertoLibre() { return new Promise((r, j) => { const s = net.createServer(); s.unref(); s.on('error', j); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); }); }

async function construir() {
  for (const [k, [f, h]] of Object.entries(INSUMOS)) if (h && sha(f) !== h) throw new Error('insumo ' + k + ' no coincide con su SHA-256: ' + f);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lacava-seco-')), datos = path.join(tmp, 'd'), puerto = String(await puertoLibre());
  let r = spawnSync(exe('initdb'), ['-D', datos, '-U', 'supabase_admin', '-A', 'trust', '-E', 'UTF8', '--no-locale'], { env: ENV, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr);
  r = spawnSync(exe('pg_ctl'), ['start', '-w', '-t', '60', '-D', datos, '-l', path.join(tmp, 'log'), '-o', '-p ' + puerto + ' -c listen_addresses=127.0.0.1 -c fsync=off -c TimeZone=UTC -c max_prepared_transactions=2'], { env: ENV, stdio: 'ignore' }); if (r.status !== 0) throw new Error('no arranco PostgreSQL');
  const args = (u, db) => ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-h', '127.0.0.1', '-p', puerto, '-U', u, '-d', db || 'lacava'];
  const resultado = (status, o, e) => { const m = /ERROR:\s+([0-9A-Z]{5}):\s*([^\n]*)/.exec(e || ''); return { ok: status === 0, salida: status, out: (o || '').split('\r').join('').trim(), err: (e || '').trim(), codigo: m ? m[1] : null, mensaje: m ? m[2] : null }; };
  const pg = {
    tmp, puerto, datos,
    sql(texto, u, db) { const x = spawnSync(exe('psql'), args(u || 'postgres', db), { input: texto, encoding: 'utf8', env: ENV, maxBuffer: 1 << 27 }); return resultado(x.status, x.stdout, x.stderr); },
    ok(texto, u, db) { const x = pg.sql(texto, u, db); if (!x.ok) throw new Error(x.err.slice(0, 3000)); return x.out; },
    archivo(f, u) { const x = spawnSync(exe('psql'), args(u || 'postgres').concat('-f', f), { encoding: 'utf8', env: ENV, maxBuffer: 1 << 27 }); return resultado(x.status, x.stdout, x.stderr); },
    /* proceso psql vivo, para simular fallos del cliente */
    lanzar(u) { return spawn(exe('psql'), args(u || 'postgres'), { env: ENV, stdio: ['pipe', 'pipe', 'pipe'] }); },
    volcado(programa, extra) { const x = spawnSync(exe(programa), ['-h', '127.0.0.1', '-p', puerto, '-U', 'supabase_admin', ...extra], { encoding: 'utf8', env: ENV, maxBuffer: 1 << 28 }); if (x.status !== 0) throw new Error(x.stderr); return x.stdout.split('\r').join('').split('\n').filter(l => l.trim() && !/^--/.test(l) && !/^\\(un)?restrict /.test(l)).join('\n'); },
    detener() { spawnSync(exe('pg_ctl'), ['stop', '-m', 'immediate', '-w', '-D', datos], { env: ENV, stdio: 'ignore' }); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 40, retryDelay: 250 }); } catch (e) { /* temporal */ } }
  };
  const S = 'supabase_admin';
  pg.ok(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE authenticator LOGIN NOINHERIT;
    CREATE ROLE postgres LOGIN NOSUPERUSER CREATEROLE CREATEDB BYPASSRLS REPLICATION INHERIT;
    GRANT anon, authenticated, service_role, authenticator TO postgres WITH ADMIN TRUE, INHERIT TRUE, SET TRUE;
    GRANT anon, authenticated, service_role TO authenticator WITH INHERIT FALSE, SET TRUE;
    CREATE DATABASE lacava OWNER postgres;`, S, 'postgres');
  pg.ok('DROP SCHEMA public CASCADE;', S);
  r = spawnSync(exe('pg_restore'), ['-h', '127.0.0.1', '-p', puerto, '-U', S, '-d', 'lacava', '--exit-on-error', INSUMOS.dump[0]], { env: ENV, encoding: 'utf8' }); if (r.status !== 0) throw new Error('pg_restore: ' + r.stderr);
  pg.ok(`GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO postgres, anon, authenticated; GRANT SELECT, REFERENCES, INSERT ON auth.users TO postgres; GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, postgres;
    CREATE SCHEMA staging_marca AUTHORIZATION postgres;`, S);
  const instalar = k => { const x = pg.archivo(INSUMOS[k][0]); if (!x.ok) throw new Error(k + ': ' + x.err.slice(0, 3000)); };
  /* En staging la caja abierta de la copia se cerro antes de instalar (H1 lo exige: LI006). */
  pg.ok("UPDATE caja_sesiones SET estado = 'cerrada', fecha_cierre = now() WHERE estado = 'abierta';", S);
  instalar('h1');
  pg.ok(`INSERT INTO auth.users (id, email) VALUES ('${USUARIO_FICTICIO}', 'operador@ensayo.invalid');
    INSERT INTO app.perfiles_usuario (user_id, id_licencia, id_cliente, rol, nombre_visible, activo) VALUES ('${USUARIO_FICTICIO}', 'lacava', 'lacava', 'operador_principal', 'Operador Ficticio', true);`);
  instalar('hotfix'); instalar('oculto'); instalar('sesion');
  /* Permisos por defecto y USAGE de public tal como los muestra la lectura real de staging (afectan a los objetos NUEVOS). */
  pg.ok(`GRANT USAGE ON SCHEMA public TO PUBLIC;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM service_role;`, S);
  return pg;
}
module.exports = { construir, faltan, INSUMOS, sha, USUARIO_FICTICIO, ENV, exe };
