'use strict';
/* Ensayo en seco de Puntos 30 dias sobre una reproduccion LOCAL de staging. Demuestra el recorrido, que ninguna ruta confirma la transaccion
   y que el estado queda como antes (salvo secuencias). Sin conexiones remotas.   node --test tests/puntos-30d/ensayo-seco/ensayo-seco.test.cjs */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { spawnSync } = require('node:child_process');
const B = require('./base-staging.cjs');
const E = require('./envoltorio.cjs');
const SKIP = B.faltan().length ? 'faltan insumos locales: ' + B.faltan().join(', ') : false;
const op = { skip: SKIP, timeout: 240000 };
let pg = null, tmp = null, G = null, ENSAYO = null, FOTO = null;
const pausa = ms => new Promise(r => setTimeout(r, ms));
const escribir = (n, t) => { const f = path.join(tmp, n); fs.writeFileSync(f, t); return f; };

function foto() {
  const x = pg.archivo(FOTO); assert.ok(x.ok, x.err); const l = x.out.split('\n'); assert.equal(l.pop(), 'FIN|FOTO');
  return { estado: l.filter(s => !s.startsWith('SECUENCIA|')).join('\n'), secuencias: Object.fromEntries(l.filter(s => s.startsWith('SECUENCIA|')).map(s => { const p = s.split('|'); return [p[1], p[2]]; })), lineas: l.length };
}
const igual = (antes, que) => { const d = foto(); if (d.estado !== antes.estado) { const a = new Set(antes.estado.split('\n')), b = new Set(d.estado.split('\n')); assert.fail(que + ': cambio el estado:\n- ' + [...a].filter(x => !b.has(x)).slice(0, 8).join('\n- ') + '\n+ ' + [...b].filter(x => !a.has(x)).slice(0, 8).join('\n+ ')); } return d; };
const correr = (sql, nombre) => pg.archivo(escribir(nombre || 'x.sql', sql));
const sinFin = r => assert.ok(!/FIN\|ROLLBACK/.test(r.out), 'no debe anunciar el final');

before(async () => {
  if (SKIP) return;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lacava-seco-t-'));
  pg = await B.construir(); G = E.generar(); ENSAYO = escribir('ensayo-seco.sql', G.sql); FOTO = escribir('foto.sql', G.foto);
}, { timeout: 240000 });
after(() => { if (pg) pg.detener(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); });

test('la reproducción local coincide con la lectura real de staging salvo hora, datos de ensayos posteriores y piezas de la plataforma', op, t => {
  const consulta = 'C:/Users/USUARIO/LaCava-herramientas/puntos30d-lectura-staging/consulta-staging-puntos.sql';
  const dir = path.join(E.RAIZ, '..', 'evidencia-staging', 'puntos30d-ca10112ba2');
  const ev = fs.existsSync(dir) ? fs.readdirSync(dir).sort().reverse().map(f => fs.readFileSync(path.join(dir, f), 'utf8')).find(x => /codigo_salida_psql: 0/.test(x)) : null;
  if (!ev || !fs.existsSync(consulta)) return t.skip('sin la consulta o la evidencia local de la lectura de staging');
  const norm = l => l.trim().replace(/\{([^{}]*)\}/g, (m, a) => '{' + a.split(',').sort().join(',') + '}');
  const real = ev.split(/\r?\n/).map(norm).filter(l => l.includes('|')), x = pg.archivo(consulta); assert.ok(x.ok, x.err);
  const loc = x.out.split('\n').map(norm).filter(l => l.includes('|')), a = new Set(real), b = new Set(loc);
  const distintas = [...real.filter(l => !b.has(l)), ...loc.filter(l => !a.has(l))];
  for (const l of distintas) assert.match(l, /^(MEDICION|DIAG\|hotfix\.registro|VENTAS_CORTE|SALDO_FICHAS|DISPARADOR_EVENTO|MEMBRESIA\|\w+>supabase_realtime_admin)/, 'diferencia no esperada: ' + l);
  t.diagnostic('iguales ' + loc.filter(l => a.has(l)).length + ' de ' + real.length);
});

test('recorrido completo: instala, reinicia, opera y revierte con H1 activo; termina en ROLLBACK, veredicto EXITO y el estado queda como antes (solo avanzan secuencias)', op, t => {
  const e0 = pg.volcado('pg_dump', ['-s', 'lacava']), r0 = pg.volcado('pg_dumpall', ['--roles-only']), fa = pg.archivo(FOTO).out, a = foto(); assert.equal(foto().estado, a.estado, 'la foto es determinista');
  const r = pg.archivo(ENSAYO); assert.ok(r.ok, r.err); assert.equal(r.salida, 0);
  const lineas = r.out.split('\n'); assert.equal(lineas[lineas.length - 1], 'FIN|ROLLBACK');
  const pasos = lineas.filter(l => /^[A-Z0-9_]+\|/.test(l) && !l.startsWith('FIN|')); for (const p of pasos) t.diagnostic(p);
  assert.deepEqual(pasos.map(p => p.split('|')[0]), E.PASOS);
  assert.match(pasos[0], /clientes=106,saldo=41860,fichas=48,fichas_total=82919/); assert.match(pasos[3], /clientes_en_cero=106,puntos=41860,fichas_en_cero=48,puntos_fichas=82919/);
  assert.match(pasos[7], /devueltos=500,saldo=1100.*reintento=sin_duplicar/); assert.match(pasos[10], /sin_perfil=LH001/); assert.ok(!/INCOMPATIBILIDAD/.test(r.out));
  const v = E.veredicto({ codigo: r.salida, ensayo: r.out, antes: fa, despues: pg.archivo(FOTO).out }); assert.equal(v.estado, 'EXITO', v.motivos.join(' ; ')); assert.equal(v.secuencias.length, 2);
  const d = igual(a, 'recorrido completo');
  assert.equal(pg.volcado('pg_dump', ['-s', 'lacava']), e0, 'esquema (pg_dump) idéntico'); assert.equal(pg.volcado('pg_dumpall', ['--roles-only']), r0, 'roles y membresías idénticos');
  assert.equal(pg.ok("SELECT count(*) FROM pg_roles WHERE rolname = 'puntos_ejecutor'"), '0'); assert.equal(pg.ok("SELECT to_regclass('public.puntos_programa') IS NULL"), 't');
  for (const [s, v] of Object.entries(d.secuencias)) if (a.secuencias[s] !== v) t.diagnostic('SECUENCIA ' + s + ': ' + a.secuencias[s] + ' -> ' + v);
  assert.deepEqual(Object.keys(d.secuencias).filter(s => a.secuencias[s] !== d.secuencias[s]).sort(), ['public.lacava_version_cambios', 'public.ventas_numero_venta_seq']);
});

test('repetir el ensayo vuelve a funcionar y a dejar el estado igual', op, () => { const a = foto(), r = pg.archivo(ENSAYO); assert.ok(r.ok, r.err); assert.match(r.out, /FIN\|ROLLBACK$/); igual(a, 'segunda ejecución'); });

test('el disparador de referencias de H1 sigue activo y validando durante el ensayo (no se desactiva ni se omite)', op, () => {
  assert.equal(pg.ok("SELECT string_agg(tgenabled::text, '') FROM pg_trigger WHERE tgname = 'h1_referencias' AND tgrelid = 'public.puntos_transacciones'::regclass"), 'O');
  assert.ok(!/DISABLE TRIGGER|session_replication_role/i.test(G.sql));
});
test('si la reversión volviera a ser incompatible con H1, el ensayo FALLA (no se aprueba)', op, () => {
  const [p, q] = trig('puntos_transacciones', 'INSERT', "NEW.tipo = 'devolucion'"); conFalla(p, q, /XX999/);
});

/* ---------- errores en la base ---------- */
function conFalla(preparar, retirar, patron) {
  pg.ok(preparar, 'supabase_admin'); try {
    const a = foto(), r = pg.archivo(ENSAYO); assert.equal(r.ok, false); assert.equal(r.salida, 3, 'psql debe parar con código 3'); assert.match(r.err, patron); sinFin(r); igual(a, patron.source);
  } finally { pg.ok(retirar, 'supabase_admin'); }
}
const trig = (tabla, ev, cond) => [`CREATE FUNCTION public.falla_ensayo() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${cond ? 'IF ' + cond + ' THEN' : ''} RAISE EXCEPTION 'falla inyectada' USING ERRCODE = 'XX999'; ${cond ? 'END IF; RETURN COALESCE(NEW, OLD);' : ''} END $$; GRANT EXECUTE ON FUNCTION public.falla_ensayo() TO PUBLIC;
  CREATE TRIGGER zz_falla BEFORE ${ev} ON public.${tabla} FOR EACH ROW EXECUTE FUNCTION public.falla_ensayo();`, `DROP TRIGGER zz_falla ON public.${tabla}; DROP FUNCTION public.falla_ensayo();`];
test('error a mitad de la INSTALACIÓN (al crear un disparador, ya avanzada): nada queda', op, () => {
  conFalla(`CREATE FUNCTION public.falla_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'puntos_g_gastos') THEN RAISE EXCEPTION 'falla inyectada en la instalacion' USING ERRCODE = 'XX999'; END IF; END $$;
    CREATE EVENT TRIGGER falla_ddl ON ddl_command_end WHEN TAG IN ('CREATE TRIGGER') EXECUTE FUNCTION public.falla_ddl();`, 'DROP EVENT TRIGGER falla_ddl; DROP FUNCTION public.falla_ddl();', /falla inyectada en la instalacion/);
});
test('precondición de instalación incumplida (rol ya existente): se detiene antes de cambiar nada', op, () => { conFalla('CREATE ROLE puntos_ejecutor;', 'DROP ROLE puntos_ejecutor;', /rol puntos_ejecutor ya existe/); });
test('error durante el REINICIO: nada queda', op, () => { const [p, q] = trig('clientes_frecuentes', 'UPDATE'); conFalla(p, q, /XX999/); });
test('error durante una OPERACIÓN (el gasto del canje): nada queda, tampoco la instalación ni el reinicio previos', op, () => { const [p, q] = trig('gastos', 'INSERT'); conFalla(p, q, /XX999/); });
test('actividad desde el corte: el reinicio la rechaza y no queda nada', op, () => {
  pg.ok("INSERT INTO ventas(id,id_cliente,total,created_at) VALUES ('99999999-0000-4000-8000-000000000001','lacava',1,now())", 'supabase_admin');
  try { const a = foto(), r = pg.archivo(ENSAYO); assert.equal(r.salida, 3); assert.match(r.err, /CORTE: hay 1 venta/); sinFin(r); igual(a, 'corte con actividad'); }
  finally { pg.ok("DELETE FROM ventas WHERE id='99999999-0000-4000-8000-000000000001'", 'supabase_admin'); }
});
test('sin la marca de staging no se hace nada', op, () => { conFalla('ALTER SCHEMA staging_marca RENAME TO otra_marca;', 'ALTER SCHEMA otra_marca RENAME TO staging_marca;', /falta staging_marca/); });
test('opciones de psql que ocultan errores no cambian el resultado: el archivo fija la parada al primer error', op, () => {
  const [p, q] = trig('gastos', 'INSERT'); pg.ok(p, 'supabase_admin'); try {
    const a = foto(); const x = spawnSync(B.exe('psql'), ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=0', '-v', 'ON_ERROR_ROLLBACK=on', '-h', '127.0.0.1', '-p', pg.puerto, '-U', 'postgres', '-d', 'lacava', '-f', ENSAYO], { encoding: 'utf8', env: B.ENV });
    assert.equal(x.status, 3); assert.ok(!/FIN\|ROLLBACK/.test(x.stdout)); igual(a, 'opciones de psql');
  } finally { pg.ok(q, 'supabase_admin'); }
});

/* ---------- fallos o interrupción del cliente ---------- */
const sinFinal = () => G.sql.slice(0, G.sql.lastIndexOf("\nSELECT paso || '|' || detalle"));
const activas = () => Number(pg.ok("SELECT count(*) FROM pg_stat_activity WHERE datname = 'lacava' AND usename = 'postgres' AND pid <> pg_backend_pid() AND xact_start IS NOT NULL", 'supabase_admin', 'postgres'));
async function abierta(sql) {
  const p = pg.lanzar('postgres'); let err = '', cerrado = null; p.stderr.on('data', d => err += d); p.stdout.on('data', () => { }); p.on('close', c => { cerrado = c; }); p.stdin.on('error', () => { });
  p.stdin.write(sql + "\nSELECT 'LISTO';\n");
  for (let i = 0; i < 600; i++) { await pausa(100); if (cerrado !== null) throw new Error('psql terminó: ' + err.slice(0, 800)); if (pg.ok("SELECT count(*) FROM pg_stat_activity WHERE datname = 'lacava' AND state = 'idle in transaction' AND query LIKE 'SELECT ''LISTO''%'", 'supabase_admin', 'postgres') === '1') return { p, esperar: async () => { for (let k = 0; k < 600 && cerrado === null; k++) await pausa(100); return { codigo: cerrado, err }; } }; }
  throw new Error('no llegó a quedar la transacción abierta: ' + err.slice(0, 800));
}
async function libre() { for (let i = 0; i < 100; i++) { if (!activas()) return; await pausa(100); } assert.fail('la transacción sigue abierta'); }
test('el proceso del cliente muere con TODO ya escrito y sin confirmar: el servidor deshace', op, async () => {
  const a = foto(), s = await abierta(sinFinal()); assert.equal(activas(), 1); s.p.kill('SIGKILL'); await libre(); igual(a, 'cliente muerto');
});
test('la conexión se corta desde el servidor: se deshace y el cliente termina con error', op, async () => {
  const a = foto(), s = await abierta(sinFinal()); pg.ok("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'lacava' AND state = 'idle in transaction'", 'supabase_admin', 'postgres');
  s.p.stdin.end("SELECT 'sigue';\n"); const r = await s.esperar(); assert.notEqual(r.codigo, 0); await libre(); igual(a, 'conexión cortada');
});
test('cliente colgado: el límite de inactividad cierra la sesión y deshace (aquí con 3 s; el archivo usa 60 s)', op, async () => {
  assert.match(G.sql, /idle_in_transaction_session_timeout = '60s'/);
  const a = foto(), s = await abierta(sinFinal().replace("idle_in_transaction_session_timeout = '60s'", "idle_in_transaction_session_timeout = '3s'")); await pausa(4500); assert.equal(activas(), 0); s.p.stdin.end(); await s.esperar(); igual(a, 'cliente colgado');
});
test('archivo truncado en cualquier punto: nunca confirma (aunque psql salga con 0, falta FIN|ROLLBACK)', op, t => {
  const a = foto(), marcas = ['-- ===================== PUNTOS_30D_INSTALAR', '-- ===================== ESTRUCTURA INERTE', '-- ===================== PUNTOS_30D_REINICIO', '-- ===================== OPERACIONES', "\nSELECT paso || '|' || detalle", '\nROLLBACK;\nSELECT'];
  for (const m of marcas) { const i = G.sql.indexOf(m); assert.ok(i > 0, m); const r = correr(G.sql.slice(0, i), 'trunc.sql'); sinFin(r); igual(a, 'truncado en ' + m.slice(0, 40)); }
  const r = correr(G.sql.slice(0, Math.floor(G.sql.length * 0.37)), 'trunc.sql'); sinFin(r); igual(a, 'truncado a media sentencia'); t.diagnostic('código con corte a media sentencia: ' + r.salida);
});

test('veredicto: código 0 sin FIN|ROLLBACK es INCOMPLETA; cambios, pasos faltantes o secuencias ajenas son FALLIDA', op, () => {
  const fa = pg.archivo(FOTO).out, r = pg.archivo(ENSAYO), fd = pg.archivo(FOTO).out, base = { codigo: 0, ensayo: r.out, antes: fa, despues: fd };
  const ver = o => E.veredicto(Object.assign({}, base, o)).estado;
  assert.equal(ver({}), 'EXITO');
  const NL = String.fromCharCode(10), sinMarca = r.out.slice(0, r.out.lastIndexOf('FIN|ROLLBACK'));
  const t = correr(G.sql.slice(0, G.sql.indexOf('ROLLBACK;' + NL + "SELECT 'FIN")), 'trunc.sql'); assert.equal(t.salida, 0, 'psql sale con 0'); assert.equal(ver({ codigo: t.salida, ensayo: t.out }), 'INCOMPLETA');
  assert.equal(ver({ ensayo: '' }), 'INCOMPLETA'); assert.equal(ver({ ensayo: sinMarca }), 'INCOMPLETA'); assert.equal(ver({ ensayo: r.out + NL + 'algo' }), 'INCOMPLETA');
  assert.equal(ver({ codigo: 3 }), 'FALLIDA');
  /* Cambia una linea concreta de una salida; falla si no habia ninguna que cambiar. */
  const cambiar = (texto, prefijo, f) => { const l = texto.split(NL), i = l.findIndex(x => x.startsWith(prefijo)); assert.ok(i >= 0, prefijo); const n = f(l[i]); if (n === null) l.splice(i, 1); else l[i] = n; return l.join(NL); };
  assert.equal(ver({ ensayo: cambiar(r.out, 'REVERSION|', () => null) }), 'FALLIDA'); assert.equal(ver({ ensayo: cambiar(r.out, 'REVERSION|', () => 'INCOMPATIBILIDAD|x') }), 'FALLIDA');
  assert.equal(ver({ despues: cambiar(fd, 'DATOS|public.ventas|', x => x + '9') }), 'FALLIDA'); assert.equal(ver({ despues: cambiar(fd, 'FIN|FOTO', () => null) }), 'FALLIDA'); assert.equal(ver({ antes: '' }), 'FALLIDA');
  const ajena = fd.split(NL).find(x => x.startsWith('SECUENCIA|') && !E.SECUENCIAS_DOCUMENTADAS.includes(x.split('|')[1])); assert.ok(ajena, 'hay otra secuencia');
  assert.equal(ver({ despues: cambiar(fd, ajena, x => x + '999') }), 'FALLIDA');
  assert.equal(ver({ ensayo: String.fromCharCode(0xFEFF) + r.out.split(NL).join(String.fromCharCode(13) + NL) + String.fromCharCode(13) + NL }), 'EXITO', 'saltos de línea de Windows');
});
test('veredicto por línea de comandos: salida 0, 4 y 5', op, () => {
  const fa = pg.archivo(FOTO).out, r = pg.archivo(ENSAYO), fd = pg.archivo(FOTO).out, a = escribir('a.txt', fa), d = escribir('d.txt', fd), ok = escribir('e.txt', r.out), corto = escribir('c.txt', r.out.slice(0, r.out.lastIndexOf('FIN|ROLLBACK')));
  const run = (c, e) => spawnSync('node', [path.join(__dirname, 'envoltorio.cjs'), '--veredicto', '--codigo', c, '--ensayo', e, '--antes', a, '--despues', d], { encoding: 'utf8' });
  assert.equal(run('0', ok).status, 0); assert.match(run('0', ok).stdout, /^EXITO/); assert.equal(run('0', corto).status, 4); assert.match(run('0', corto).stdout, /^INCOMPLETA/); assert.equal(run('3', ok).status, 5);
});

/* ---------- ninguna ruta confirma ---------- */
test('defensa del servidor: un COMMIT colado en cualquier punto falla y no confirma nada', op, () => {
  const a = foto();
  for (const m of ['-- ===================== PUNTOS_30D_INSTALAR', '-- ===================== ESTRUCTURA INERTE', '-- ===================== OPERACIONES', '\nROLLBACK;\nSELECT']) {
    for (const orden of ['COMMIT;', 'END;']) { const i = G.sql.indexOf(m), r = correr(G.sql.slice(0, i) + '\n' + orden + '\n' + G.sql.slice(i), 'commit.sql'); assert.equal(r.salida, 3, m + orden); assert.equal(r.codigo, 'XX001', r.err); sinFin(r); igual(a, orden + ' antes de ' + m.slice(0, 40)); }
  }
  const i = G.sql.indexOf('\nROLLBACK;\nSELECT');
  let r = correr(G.sql.slice(0, i) + "\nPREPARE TRANSACTION 'ensayo';\n" + G.sql.slice(i), 'prep.sql'); assert.equal(r.salida, 3); sinFin(r); igual(a, 'prepare'); assert.equal(pg.ok('SELECT count(*) FROM pg_prepared_xacts', 'supabase_admin'), '0');
  r = correr(G.sql.slice(0, i) + '\nDO $$ BEGIN COMMIT; END $$;\n' + G.sql.slice(i), 'do.sql'); assert.equal(r.salida, 3); assert.equal(r.codigo, '2D000', r.err); igual(a, 'commit en DO');
});

/* ---------- el envoltorio rechaza entradas inesperadas ---------- */
const original = k => fs.readFileSync(E.ENTRADAS[k].ruta, 'utf8');
function generarCon(k, texto, conHuellaCorrecta) {
  const f = escribir('entrada-' + k + '.sql', texto), entradas = Object.assign({}, E.ENTRADAS);
  entradas[k] = Object.assign({}, E.ENTRADAS[k], { ruta: f, sha256: conHuellaCorrecta === false ? E.ENTRADAS[k].sha256 : E.sha(fs.readFileSync(f)) });
  return () => E.generar({ entradas });
}
test('huella distinta: se rechaza (también un solo espacio de más)', op, () => { for (const k of Object.keys(E.ENTRADAS)) assert.throws(generarCon(k, original(k) + ' ', false), /no coincide con su SHA-256/, k); });
test('formato o delimitadores inesperados: se rechaza', op, () => {
  const base = original('reinicio'), antesFin = t => base.replace(/COMMIT;\s*$/, t + '\nCOMMIT;\n');
  const casos = {
    'COMMIT adicional': antesFin('COMMIT;'), 'commit en minúsculas': antesFin('commit ;'), 'COMMIT con comentario': antesFin('COMMIT/* x */;'), 'END': antesFin('END;'), 'ROLLBACK': antesFin('ROLLBACK;'), 'BEGIN adicional': antesFin('BEGIN;'),
    'SAVEPOINT': antesFin('SAVEPOINT a;'), 'PREPARE TRANSACTION': antesFin("PREPARE TRANSACTION 'x';"), 'START TRANSACTION': antesFin('START TRANSACTION;'), 'meta-comando \\i': antesFin('\\i otro.sql'), 'meta-comando \\gexec': antesFin("SELECT 'COMMIT' \\gexec"), 'meta-comando \\c': antesFin('\\c postgres'),
    'sin BEGIN': base.replace(/^BEGIN;/m, ''), 'sin COMMIT': base.replace(/COMMIT;\s*$/, ''), 'algo después del COMMIT': base + '\nSELECT 1;\n', 'algo antes del BEGIN': 'SELECT 1;\n' + base, 'COMMIT WORK al final': base.replace(/COMMIT;\s*$/, 'COMMIT WORK;\n'), 'BEGIN TRANSACTION al inicio': base.replace(/^BEGIN;/m, 'BEGIN TRANSACTION;'),
    'cuerpo $ sin cerrar': base.replace('END $corte$;', 'END;'), 'cadena sin cerrar': antesFin("SELECT 'abc;"), 'comentario sin cerrar': antesFin('/* abc'), 'COPY desde stdin': antesFin('COPY x FROM stdin;')
  };
  for (const [n, t] of Object.entries(casos)) { assert.notEqual(t, base, n + ': el caso no cambió nada'); assert.throws(generarCon('reinicio', t), e => e.rechazo === true, n); }
});
test('las palabras COMMIT/BEGIN dentro de comentarios, cadenas, identificadores y cuerpos no se tocan', op, () => {
  const extra = "\n-- COMMIT;\n/* BEGIN; /* anidado COMMIT; */ ROLLBACK; */\nSELECT 'COMMIT;', E'a\\';COMMIT;', \"COMMIT;\", $t$ COMMIT; BEGIN; $t$;\n";
  const t = original('reinicio').replace(/COMMIT;\s*$/, extra + 'COMMIT;\n'), d = E.desenvolver(t, 'x'); assert.ok(d.cuerpo.includes(extra));
});
test('solo se retiran las dos sentencias externas: el resto es idéntico byte a byte', op, () => {
  for (const k of ['instalar', 'reinicio']) { const t = original(k), d = E.desenvolver(t, k), [[a1, a2], [z1, z2]] = d.retirado; assert.equal(t.slice(a1, a2), 'BEGIN;'); assert.equal(t.slice(z1, z2), 'COMMIT;');
    assert.equal(d.cuerpo.slice(0, a1) + 'BEGIN;' + d.cuerpo.slice(a1, z1 - 6) + 'COMMIT;' + d.cuerpo.slice(z1 - 6), t, k); assert.ok(G.sql.includes(d.cuerpo), 'el cuerpo está íntegro en el ensayo'); }
  assert.equal(G.sql.split('\n').filter(l => /^\s*(COMMIT|END)\s*;/i.test(l)).length, G.sql.split('\n').filter(l => /^\s*END\s*;/.test(l)).length, 'no queda ningún COMMIT suelto');
  assert.equal(G.procedencia.ensayo_sha256, E.sha(G.sql)); assert.deepEqual(Object.keys(G.procedencia.entradas), ['instalar', 'reinicio', 'antes', 'inerte', 'operaciones', 'foto']);
});
test('línea de comandos: genera fuera del repositorio, no sobrescribe y rechaza escribir dentro', op, () => {
  const run = d => spawnSync('node', [path.join(__dirname, 'envoltorio.cjs'), '--salida', d], { encoding: 'utf8' }), d = path.join(tmp, 'salida');
  assert.equal(run(d).status, 0); assert.deepEqual(fs.readdirSync(d).sort(), ['ensayo-seco.sql', 'foto.sql', 'procedencia.json']); assert.equal(run(d).status, 1); assert.equal(run(path.join(E.RAIZ, 'x-salida')).status, 2); assert.ok(!fs.existsSync(path.join(E.RAIZ, 'x-salida')));
});
