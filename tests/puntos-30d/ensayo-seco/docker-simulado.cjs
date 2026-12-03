'use strict';
/* SOLO PRUEBAS. Transporte simulado de "docker": ejecuta el psql LOCAL contra el PostgreSQL temporal en vez de abrir un contenedor.
   No se conecta a nada que no sea 127.0.0.1. Variables: SIM_DIR (registro y banderas), SIM_PUERTO, SIM_PSQL, SIM_MODO ("modo:sesion[,...]"). */
const fs = require('node:fs'), path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const DIR = process.env.SIM_DIR, a = process.argv.slice(2);
const en = n => path.join(DIR, n);
const registrar = o => fs.appendFileSync(en('llamadas.jsonl'), JSON.stringify(o) + '\n');
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k))); ENV.PGCLIENTENCODING = 'UTF8';
const entorno = soloLectura => soloLectura ? { ...ENV, PGOPTIONS: '-c default_transaction_read_only=on' } : ENV;
const PSQL = ['-X', '-q', '-A', '-t', '-P', 'pager=off', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', process.env.SIM_PUERTO, '-U', 'postgres', '-d', 'lacava'];
const dormir = ms => new Promise(r => setTimeout(r, ms));

async function sesion() {
  const monte = a[a.indexOf('-v') + 1].replace(/:\/trabajo$/, '');
  const local = r => path.join(monte, r.replace('/trabajo/', ''));
  const guion = a.indexOf('/trabajo/psql.sh'), conexion = a[guion + 2];
  const err = local(a[guion + 1]), salida = local(a[a.indexOf('-o') + 1]), sql = local(a[a.indexOf('-f') + 1]);
  const nombre = path.basename(sql, '.sql'), soloLectura = a.includes('PGOPTIONS=-c default_transaction_read_only=on');
  const modo = (process.env.SIM_MODO || '').split(',').map(x => x.split(':')).filter(x => x[1] === nombre).map(x => x[0])[0] || '';
  registrar({ orden: 'run', sesion: nombre, soloLectura, args: a, conexion, modo, trabajo: monte });
  if (modo === 'rechazo') { fs.writeFileSync(err, 'psql: error: FATAL: password authentication failed for user "' + /user=(\S+)/.exec(conexion)[1] + '" en ' + /host=(\S+)/.exec(conexion)[1] + ' (203.0.113.7)\n'); return 2; }

  if (modo === 'cuelga' || modo === 'corta') {
    /* Todo escrito y SIN confirmar: se envia el ensayo sin su final y la conexion queda abierta. */
    const texto = fs.readFileSync(sql, 'utf8'), corte = texto.lastIndexOf("\nSELECT paso || '|' || detalle");
    const p = spawn(process.env.SIM_PSQL, [...PSQL, '-o', salida], { env: entorno(soloLectura), stdio: ['pipe', 'ignore', fs.openSync(err, 'w')] });
    p.stdin.write(texto.slice(0, corte) + "\n\\! echo listo > \"" + en('escrito').replace(/\\/g, '/') + "\"\n");
    fs.writeFileSync(en('psql.pid'), String(p.pid));
    const fin = new Promise(r => p.on('close', r));
    for (let i = 0; i < 600 && !fs.existsSync(en('escrito')); i++) await dormir(100);
    fs.writeFileSync(en('colgado'), nombre);
    if (modo === 'corta') { p.kill(); await fin; return 130; }
    for (let i = 0; i < 1200; i++) {
      if (fs.existsSync(en('soltar'))) { p.stdin.end(texto.slice(corte)); return await fin; }
      await dormir(100);
    }
    p.kill(); return 124;
  }

  const r = spawnSync(process.env.SIM_PSQL, [...PSQL, '-o', salida, '-f', sql], { env: entorno(soloLectura), encoding: 'utf8', maxBuffer: 1 << 27 });
  fs.writeFileSync(err, r.stderr || '');
  const leer = () => fs.existsSync(salida) ? fs.readFileSync(salida, 'utf8') : '';
  const lineas = () => leer().split(/\r?\n/).filter(Boolean);
  if (modo === 'sin-fin') fs.writeFileSync(salida, lineas().slice(0, -1).join('\n') + '\n');
  if (modo === 'truncar') fs.writeFileSync(salida, leer().slice(0, Math.floor(leer().length / 2)));
  if (modo === 'vacia') fs.writeFileSync(salida, 'FIN|FOTO\n');
  if (modo === 'sin-salida') fs.rmSync(salida, { force: true });
  if (modo === 'diferencia') {
    const c = spawnSync(process.env.SIM_PSQL, ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', process.env.SIM_PUERTO, '-U', 'supabase_admin', '-d', 'lacava', '-c', process.env.SIM_SQL], { env: ENV, encoding: 'utf8' });
    if (c.status !== 0) throw new Error(c.stderr);
  }
  /* El error de conexion real nombra servidor y usuario: sirve para comprobar que la evidencia los oculta. */
  fs.appendFileSync(err, 'nota: ' + conexion + ' direccion 203.0.113.7\n');
  return modo === 'codigo' ? 2 : r.status;
}

async function main() {
  if (a[0] === 'info') { console.log('29.0.0-simulado'); return 0; }
  if (a[0] === 'ps') { registrar({ orden: 'ps', args: a }); if (process.env.SIM_CONTENEDOR) console.log(process.env.SIM_CONTENEDOR); return 0; }
  if (a[0] === 'rm') {
    registrar({ orden: 'rm', args: a });
    /* Quitar el contenedor cierra su conexion. */
    if (fs.existsSync(en('psql.pid'))) { try { process.kill(Number(fs.readFileSync(en('psql.pid'), 'utf8'))); } catch (e) { /* ya no existe */ } fs.rmSync(en('psql.pid'), { force: true }); }
    return 0;
  }
  if (a[0] === 'run') return await sesion();
  console.error('orden no simulada: ' + a[0]); return 125;
}
main().then(c => process.exit(c), e => { console.error(e.stack); process.exit(125); });
