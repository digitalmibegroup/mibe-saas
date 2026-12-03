'use strict';
/* Lanzador EJECUTAR-ENSAYO-PUNTOS-STAGING.ps1: PostgreSQL 17 temporal real y "docker" simulado (docker-simulado.cjs).
   Se ejecuta una COPIA del lanzador en la que solo cambian lineas de constantes (se comprueba). Nada remoto. */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const B = require('./base-staging.cjs'), E = require('./envoltorio.cjs');

const LANZADOR = path.join(__dirname, 'EJECUTAR-ENSAYO-PUNTOS-STAGING.ps1');
const COMUN = path.join(E.RAIZ, '..', 'mibe-saas-reintegracion-v5v8', 'pruebas-locales', 'base-temporal', 'STAGING-COMUN.ps1');
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const REF = 'aaaaaaaaaaaaaaaaaaaa', HUELLA = sha(REF).slice(0, 10), SERVIDOR = 'aws-0-ficticio.pooler.supabase.com', USUARIO = 'postgres.' + REF;
const FRASE = 'ENSAYAR PUNTOS EN STAGING ' + HUELLA, CONTENEDOR = 'lacava-ensayo-puntos-' + HUELLA;
const faltan = B.faltan();
const SKIP = process.platform !== 'win32' ? 'solo Windows' : faltan.length ? 'faltan insumos: ' + faltan.join(', ') : false;
const op = { skip: SKIP, timeout: 240000 };

let pg, tmp, n = 0;
before(async () => { if (SKIP) return; tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lacava-lanz-t-')); pg = await B.construir(); }, { timeout: 240000 });
after(() => { if (pg) pg.detener(); if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });

const ps = v => "'" + String(v).replace(/'/g, "''") + "'";
const conBOM = (f, t) => fs.writeFileSync(f, '﻿' + t.replace(/^﻿/, ''));

/* Escenario aislado: copia del lanzador, evidencia propia, docker simulado. */
function escenario(constantes) {
  const dir = path.join(tmp, 'e' + (++n)); fs.mkdirSync(path.join(dir, 'sim'), { recursive: true });
  const c = { Esperada: ps(HUELLA), DockerExe: ps(path.join(dir, 'docker.ps1')), Raiz: ps(E.RAIZ), BaseEvidencia: ps(path.join(dir, 'evidencia')), ...constantes };
  conBOM(path.join(dir, 'docker.ps1'), '& node ' + ps(path.join(__dirname, 'docker-simulado.cjs')) + ' @args\nexit $LASTEXITCODE\n');
  const original = fs.readFileSync(LANZADOR, 'utf8').split('\n'), cambiadas = new Set();
  const copia = original.map(l => { const m = /^\$([A-Za-z]+) = /.exec(l.replace(/^﻿/, '')); if (m && m[1] in c && !cambiadas.has(m[1])) { cambiadas.add(m[1]); return '$' + m[1] + ' = ' + c[m[1]] + (l.endsWith('\r') ? '\r' : ''); } return l; });
  assert.deepEqual([...cambiadas].sort(), Object.keys(c).sort(), 'cada constante sustituida existe en el lanzador');
  assert.equal(copia.length, original.length);
  assert.equal(copia.filter((l, i) => l !== original[i]).length, Object.keys(c).length, 'solo cambian lineas de constantes');
  const lanzador = path.join(dir, 'lanzador.ps1'); conBOM(lanzador, copia.join('\n'));
  const x = {
    dir, lanzador, evidencia: path.join(dir, 'evidencia'), sim: path.join(dir, 'sim'),
    env(modo, extra) { return { ...B.ENV, SIM_DIR: x.sim, SIM_PUERTO: pg.puerto, SIM_PSQL: B.exe('psql'), SIM_MODO: modo || '', ...extra }; },
    /* Read-Host se sustituye por respuestas fijas; el resto del lanzador corre igual. */
    envoltura(respuestas, objetivo, previo) {
      const f = path.join(x.dir, 'correr' + (++n) + '.ps1');
      conBOM(f, (previo || '') + '$global:Respuestas = New-Object System.Collections.Queue\n' + respuestas.map(r => '$global:Respuestas.Enqueue(' + ps(r) + ')').join('\n') +
        '\nfunction global:Read-Host { param($m) Write-Host ("[pregunta] " + $m); if ($global:Respuestas.Count) { $global:Respuestas.Dequeue() } else { "" } }\n& ' + ps(objetivo || x.lanzador) + '\nexit $LASTEXITCODE\n');
      return f;
    },
    lanzar(o) {
      o = o || {};
      const f = x.envoltura(o.respuestas || [SERVIDOR, USUARIO, FRASE], o.objetivo);
      const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f], { env: x.env(o.modo, o.env), windowsHide: true });
      let salida = ''; p.stdout.on('data', d => salida += d); p.stderr.on('data', d => salida += d);
      return { proceso: p, fin: new Promise(r => p.on('close', codigo => r({ codigo, salida }))) };
    },
    correr(o) { return x.lanzar(o).fin; },
    llamadas() { const f = path.join(x.sim, 'llamadas.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []; },
    sesiones() { return x.llamadas().filter(l => l.orden === 'run').map(l => l.sesion); },
    carpetas() { return fs.existsSync(x.evidencia) ? fs.readdirSync(x.evidencia, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(x.evidencia, d.name)).sort() : []; },
    resultado() { const c = x.carpetas(); return fs.readFileSync(path.join(c[c.length - 1], 'RESULTADO.txt'), 'utf8'); },
    leer(nombre) { const c = x.carpetas(); return fs.readFileSync(path.join(c[c.length - 1], nombre), 'utf8'); },
    bloqueo() { return path.join(x.evidencia, 'BLOQUEO-' + HUELLA + '.lock'); },
    limpio(r) {
      assert.ok(!fs.existsSync(x.bloqueo()), 'el bloqueo se libera\n' + r.salida);
      for (const l of x.llamadas().filter(y => y.orden === 'run')) assert.ok(!fs.existsSync(l.trabajo), 'la carpeta temporal se borra');
    }
  };
  return x;
}
/* Estado de la base (sin secuencias), tomado por fuera del lanzador. */
const foto = () => { const r = pg.archivo(path.join(__dirname, 'foto.sql')); assert.ok(r.ok, r.err); return r.out.split('\n').filter(l => !l.startsWith('SECUENCIA|')).join('\n'); };
const activas = () => Number(pg.ok("SELECT count(*) FROM pg_stat_activity WHERE datname = 'lacava' AND usename = 'postgres' AND pid <> pg_backend_pid() AND xact_start IS NOT NULL", 'supabase_admin', 'postgres'));
async function hasta(condicion, que, ms) { const fin = Date.now() + (ms || 90000); while (!condicion()) { if (Date.now() > fin) assert.fail('no llego: ' + que); await new Promise(r => setTimeout(r, 200)); } }
function archivosDe(d) { return fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? archivosDe(path.join(d, e.name)) : [path.join(d, e.name)]); }
function sinDatosDeConexion(x) {
  for (const f of archivosDe(x.evidencia)) {
    const t = fs.readFileSync(f, 'utf8').toLowerCase();
    for (const s of [SERVIDOR, USUARIO, REF, '203.0.113.7']) assert.ok(!t.includes(s.toLowerCase()), path.basename(f) + ' contiene ' + s);
  }
}

test('recorrido valido: 3 sesiones, EXITO, evidencia completa y sin datos de conexion; una segunda vez no pisa la primera', op, async () => {
  const x = escenario(), antes = foto();
  const r = await x.correr();
  assert.equal(r.codigo, 0, r.salida);
  assert.deepEqual(x.sesiones(), ['foto-antes', 'ensayo', 'foto-despues']);
  const corridas = x.llamadas().filter(l => l.orden === 'run');
  assert.deepEqual(corridas.map(l => l.soloLectura), [true, false, true]);
  for (const l of corridas) {
    assert.ok(l.args.includes('-W') && l.args.includes('-it') && l.args.includes(CONTENEDOR), l.args.join(' '));
    assert.equal(l.conexion, 'host=' + SERVIDOR + ' port=5432 dbname=postgres user=' + USUARIO + ' sslmode=require');
    assert.ok(!/password|PGPASSWORD/i.test(l.args.join(' ')));
  }
  const res = x.resultado();
  for (const p of [/estado: EXITO/, /codigo_salida_lanzador: 0/, /codigo_sesion_foto_antes: 0/, /codigo_sesion_ensayo: 0/, /codigo_sesion_foto_despues: 0/, /comparacion: identico/, /lanzador_sha256: [0-9a-f]{64}/, /sha256 PUNTOS_30D_INSTALAR\.sql: [0-9a-f]{64}/]) assert.match(res, p);
  assert.match(res, /SECUENCIA public\./, 'las secuencias que avanzan se informan aparte');
  assert.match(x.leer('ensayo.out.txt').trim(), /FIN\|ROLLBACK$/);
  for (const f of ['foto-antes.out.txt', 'foto-despues.out.txt']) assert.match(x.leer(f).trim(), /FIN\|FOTO$/);
  assert.match(x.leer('foto-antes.err.txt'), /<servidor>.*<usuario>.*<ip>/);
  assert.equal(JSON.parse(x.leer(path.join('generado', 'procedencia.json'))).ensayo_sha256, sha(x.leer(path.join('generado', 'ensayo-seco.sql'))));
  sinDatosDeConexion(x); x.limpio(r);
  assert.equal(foto(), antes);

  const primera = x.carpetas()[0], copia = archivosDe(primera).map(f => [f, sha(fs.readFileSync(f))]);
  const r2 = await x.correr(); assert.equal(r2.codigo, 0, r2.salida);
  assert.equal(x.carpetas().length, 2);
  assert.deepEqual(archivosDe(primera).map(f => [f, sha(fs.readFileSync(f))]), copia);
});

test('destino incorrecto, formato o frase: se rechaza sin ninguna sesion y sin crear evidencia', op, async () => {
  for (const [respuestas, codigo, patron] of [
    [[SERVIDOR, 'postgres.bbbbbbbbbbbbbbbbbbbb'], 4, /la huella de ese proyecto no es/],
    [['db.aaaaaaaaaaaaaaaaaaaa.supabase.co', USUARIO], 4, /Session pooler/],
    [[SERVIDOR, 'postgres'], 4, /postgres\.X/],
    [[SERVIDOR, USUARIO, FRASE.toLowerCase()], 7, /La frase no coincide/],
    [[SERVIDOR, USUARIO, ''], 7, /La frase no coincide/]
  ]) {
    const x = escenario(), r = await x.correr({ respuestas });
    assert.equal(r.codigo, codigo, r.salida); assert.match(r.salida, patron);
    assert.deepEqual(x.llamadas(), []); assert.ok(!fs.existsSync(x.evidencia));
  }
});

test('produccion: se rechaza aunque la huella esperada coincidiera (huella de produccion ficticia en una copia de las funciones comunes)', op, async () => {
  const ref = 'pppppppppppppppppppp', dir = fs.mkdtempSync(path.join(tmp, 'comun-'));
  const texto = fs.readFileSync(COMUN, 'utf8').replace(/cea2aa59bdf95443fef9d9a4b42bab3fd5a77bbb1131ac24b7ddc790eface400/, sha(ref));
  assert.ok(texto.includes(sha(ref)));
  const copia = path.join(dir, 'STAGING-COMUN.ps1'); fs.writeFileSync(copia, texto);
  const x = escenario({ Esperada: ps(sha(ref).slice(0, 10)), ComunRuta: ps(copia), HashComun: ps(sha(fs.readFileSync(copia))) });
  const r = await x.correr({ respuestas: [SERVIDOR, 'postgres.' + ref] });
  assert.equal(r.codigo, 4, r.salida); assert.match(r.salida, /PRODUCCI/); assert.deepEqual(x.llamadas(), []);
});

test('el lanzador SIN MODIFICAR solo admite ca10112ba2: un proyecto ficticio se rechaza antes de crear nada', op, async t => {
  if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) return t.skip('Docker Desktop apagado');
  const x = escenario(), r = await x.correr({ objetivo: LANZADOR, respuestas: [SERVIDOR, USUARIO] });
  assert.equal(r.codigo, 4, r.salida); assert.match(r.salida, /la huella de ese proyecto no es ca10112ba2/);
});

test('marca de staging ausente: la primera sesion falla y el ensayo NO se ejecuta', op, async () => {
  pg.ok('ALTER SCHEMA staging_marca RENAME TO otra_marca;', 'supabase_admin');
  try {
    const x = escenario(), r = await x.correr();
    assert.equal(r.codigo, 5, r.salida); assert.deepEqual(x.sesiones(), ['foto-antes']);
    assert.match(x.leer('foto-antes.err.txt'), /falta el esquema staging_marca/);
    assert.match(x.resultado(), /estado: FALLIDA[\s\S]*codigo_sesion_ensayo: no ejecutada[\s\S]*el ensayo NO se ejecuto/);
    x.limpio(r);
  } finally { pg.ok('ALTER SCHEMA otra_marca RENAME TO staging_marca;', 'supabase_admin'); }
});

test('hashes alterados (cada archivo fijado y las funciones comunes): se detiene sin llamar a docker', op, async () => {
  const rutas = ['tests/puntos-30d/ensayo-seco/envoltorio.cjs', 'tests/puntos-30d/ensayo-seco/ops-1-antes.sql', 'tests/puntos-30d/ensayo-seco/ops-2-inerte.sql',
    'tests/puntos-30d/ensayo-seco/ops-3-operaciones.sql', 'tests/puntos-30d/ensayo-seco/foto.sql', 'PUNTOS_30D_INSTALAR.sql', 'PUNTOS_30D_REINICIO.sql'];
  const raiz = fs.mkdtempSync(path.join(tmp, 'raiz-'));
  for (const f of rutas) { fs.mkdirSync(path.dirname(path.join(raiz, f)), { recursive: true }); fs.copyFileSync(path.join(E.RAIZ, f), path.join(raiz, f)); }
  const comun = path.join(raiz, 'STAGING-COMUN.ps1'); fs.copyFileSync(COMUN, comun);
  for (const f of [...rutas, 'STAGING-COMUN.ps1']) {
    const ruta = path.join(raiz, f), original = fs.readFileSync(ruta);
    fs.writeFileSync(ruta, Buffer.concat([original, Buffer.from(' ')]));
    const x = escenario({ Raiz: ps(raiz), ComunRuta: ps(comun) }), r = await x.correr();
    assert.equal(r.codigo, 2, f + '\n' + r.salida); assert.match(r.salida, /SHA-256/); assert.deepEqual(x.llamadas(), []); assert.ok(!fs.existsSync(x.evidencia));
    fs.writeFileSync(ruta, original);
  }
  /* El SQL generado tambien se exige: con otro SHA esperado no se conecta. */
  const x = escenario({ HashEnsayo: ps('0'.repeat(64)) }), r = await x.correr();
  assert.equal(r.codigo, 2, r.salida); assert.deepEqual(x.sesiones(), []); x.limpio(r);
});

test('fallo SQL del ensayo (venta posterior al corte): FALLIDA, con foto posterior identica y sin repetir', op, async () => {
  pg.ok("INSERT INTO ventas(id,id_cliente,total,created_at) VALUES ('99999999-0000-4000-8000-000000000001','lacava',1,now())", 'supabase_admin');
  try {
    const antes = foto(), x = escenario(), r = await x.correr();
    assert.equal(r.codigo, 5, r.salida); assert.deepEqual(x.sesiones(), ['foto-antes', 'ensayo', 'foto-despues']);
    assert.match(x.resultado(), /estado: FALLIDA[\s\S]*codigo_sesion_ensayo: 3[\s\S]*comparacion: identico[\s\S]*psql salio con codigo 3/);
    assert.match(x.leer('ensayo.err.txt'), /CORTE: hay 1 venta/);
    x.limpio(r); assert.equal(foto(), antes);
  } finally { pg.ok("DELETE FROM ventas WHERE id='99999999-0000-4000-8000-000000000001'", 'supabase_admin'); }
});

test('codigo 0 sin FIN|ROLLBACK y salida truncada: INCOMPLETA, nunca EXITO', op, async () => {
  for (const modo of ['sin-fin:ensayo', 'truncar:ensayo', 'sin-salida:ensayo']) {
    const x = escenario(), r = await x.correr({ modo });
    assert.equal(r.codigo, 6, modo + '\n' + r.salida);
    assert.match(x.resultado(), /estado: INCOMPLETA[\s\S]*codigo_sesion_ensayo: 0[\s\S]*falta FIN\|ROLLBACK/);
    assert.equal(x.sesiones().length, 3); x.limpio(r);
  }
});

test('foto previa truncada, vacia, ausente o con codigo distinto de 0: el ensayo no se ejecuta', op, async () => {
  for (const modo of ['truncar', 'vacia', 'sin-salida', 'codigo', 'rechazo']) {
    const x = escenario(), r = await x.correr({ modo: modo + ':foto-antes' });
    assert.equal(r.codigo, 5, modo + '\n' + r.salida); assert.deepEqual(x.sesiones(), ['foto-antes'], modo);
    assert.match(x.resultado(), /estado: FALLIDA[\s\S]*el ensayo NO se ejecuto/);
    sinDatosDeConexion(x); x.limpio(r);
  }
});

test('foto posterior truncada, vacia, ausente, con codigo distinto de 0 o sesion rechazada: nunca EXITO', op, async () => {
  for (const modo of ['truncar', 'vacia', 'sin-salida', 'codigo', 'rechazo']) {
    const x = escenario(), r = await x.correr({ modo: modo + ':foto-despues' });
    assert.equal(r.codigo, 5, modo + '\n' + r.salida);
    assert.match(x.resultado(), /estado: FALLIDA/);
    assert.doesNotMatch(x.resultado(), /estado: EXITO/);
    if (modo !== 'codigo') assert.match(x.resultado(), /comparacion: sin comparacion/);
    else assert.match(x.resultado(), /sin comparacion no hay exito/);
    assert.equal(x.sesiones().length, 3, modo + ': no se repite'); x.limpio(r);
  }
});

test('diferencia posterior (datos, permisos, propietario o rol): FALLIDA y no se repara', op, async () => {
  for (const [que, poner, quitar] of [
    ['datos', "INSERT INTO gastos(id_licencia,fecha,categoria,descripcion,valor) VALUES ('lacava',current_date,'Otros','[sim-diferencia]',1)", "DELETE FROM gastos WHERE descripcion='[sim-diferencia]'"],
    ['permisos', 'GRANT SELECT ON gastos TO authenticator', 'REVOKE SELECT ON gastos FROM authenticator'],
    ['propietario', 'ALTER TABLE gastos OWNER TO supabase_admin', 'ALTER TABLE gastos OWNER TO postgres'],
    ['rol', "ALTER ROLE anon SET statement_timeout = '9s'", 'ALTER ROLE anon RESET statement_timeout']
  ]) {
    const antes = foto(), x = escenario();
    try {
      const r = await x.correr({ modo: 'diferencia:ensayo', env: { SIM_SQL: poner } });
      assert.equal(r.codigo, 5, que + '\n' + r.salida);
      assert.match(x.resultado(), /comparacion: distinto[\s\S]*el estado posterior difiere/, que + '\n' + r.salida);
      assert.notEqual(foto(), antes, que + ': el lanzador no repara'); assert.equal(x.sesiones().length, 3); x.limpio(r);
    } finally { pg.ok(quitar, 'supabase_admin'); }
  }
});

test('Ctrl+C dentro del contenedor (psql cortado con todo sin confirmar): el servidor deshace y queda FALLIDA', op, async () => {
  const antes = foto(), x = escenario(), r = await x.correr({ modo: 'corta:ensayo' });
  assert.equal(r.codigo, 5, r.salida);
  assert.match(x.resultado(), /codigo_sesion_ensayo: 130[\s\S]*comparacion: identico/);
  await hasta(() => activas() === 0, 'sin transacciones abiertas', 30000);
  assert.equal(foto(), antes); x.limpio(r);
});

test('ejecucion simultanea: la segunda se bloquea sin conectar y la primera termina bien', op, async () => {
  const x = escenario(), primera = x.lanzar({ modo: 'cuelga:ensayo' });
  try {
    await hasta(() => fs.existsSync(path.join(x.sim, 'colgado')), 'primera ejecucion dentro del ensayo');
    const llamadas = x.llamadas().length;
    const r2 = await x.correr();
    assert.equal(r2.codigo, 8, r2.salida);
    assert.match(r2.salida, /BLOQUEADO/); assert.match(r2.salida, /Get-Process -Id/);
    assert.equal(x.llamadas().length, llamadas, 'la segunda no llama a docker: ni sesiones ni rm del contenedor ajeno');
    assert.match(fs.readFileSync(x.bloqueo(), 'utf8'), /pid=\d+/);
    assert.equal(x.carpetas().length, 1);
  } finally { fs.writeFileSync(path.join(x.sim, 'soltar'), ''); }
  const r = await primera.fin;
  assert.equal(r.codigo, 0, r.salida); assert.match(x.resultado(), /estado: EXITO/); x.limpio(r);
});

test('contenedor que quedo de antes: BLOQUEADO, no se borra solo y no se conecta', op, async () => {
  const x = escenario(), r = await x.correr({ env: { SIM_CONTENEDOR: CONTENEDOR } });
  assert.equal(r.codigo, 8, r.salida);
  assert.deepEqual(x.llamadas().map(l => l.orden), ['ps']);
  assert.ok(!fs.existsSync(x.bloqueo())); assert.deepEqual(x.carpetas(), []);
});

test('interrupcion con Ctrl+C REAL a PowerShell: cierra la conexion, deshace, deja INTERRUMPIDA y libera el bloqueo', op, async () => {
  const antes = foto(), x = escenario();
  const habilitar = "$k = Add-Type -Name H -Namespace W -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add);'\n[void]$k::SetConsoleCtrlHandler([IntPtr]::Zero, $false)\n";
  const f = x.envoltura([SERVIDOR, USUARIO, FRASE], null, habilitar);
  const pidFile = path.join(x.dir, 'pid.txt');
  /* Consola propia (Start-Process), para que el Ctrl+C no toque a las pruebas. */
  const arranque = spawnSync('powershell.exe', ['-NoProfile', '-Command', '(Start-Process powershell.exe -WindowStyle Hidden -PassThru -ArgumentList ' +
    ps('-NoProfile -ExecutionPolicy Bypass -File "' + f + '"') + ').Id | Set-Content -LiteralPath ' + ps(pidFile)], { env: x.env('cuelga:ensayo'), encoding: 'utf8' });
  assert.equal(arranque.status, 0, arranque.stderr);
  const pid = Number(fs.readFileSync(pidFile, 'utf8').replace(/^﻿/, '').trim());
  const vivo = () => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };
  try {
    await hasta(() => fs.existsSync(path.join(x.sim, 'colgado')), 'ensayo en curso');
    assert.equal(activas(), 1, 'hay una transaccion abierta con todo escrito');
    const enviar = path.join(x.dir, 'ctrlc.ps1');
    conBOM(enviar, "$k = Add-Type -Name K -Namespace W -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool FreeConsole(); [DllImport(\"kernel32.dll\")] public static extern bool AttachConsole(uint p); [DllImport(\"kernel32.dll\")] public static extern bool SetConsoleCtrlHandler(System.IntPtr h, bool add); [DllImport(\"kernel32.dll\")] public static extern bool GenerateConsoleCtrlEvent(uint e, uint g);'\n" +
      '[void]$k::FreeConsole()\nif (-not $k::AttachConsole(' + pid + ')) { exit 3 }\n[void]$k::SetConsoleCtrlHandler([IntPtr]::Zero, $true)\nif (-not $k::GenerateConsoleCtrlEvent(0, 0)) { exit 4 }\nStart-Sleep -Milliseconds 500\nexit 0\n');
    spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', enviar], { windowsHide: true });
    await hasta(() => !vivo(), 'el lanzador termina tras Ctrl+C', 60000);
  } finally { if (vivo()) { fs.writeFileSync(path.join(x.sim, 'soltar'), ''); spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)]); } }
  await hasta(() => activas() === 0, 'sin transacciones abiertas', 30000);
  assert.equal(foto(), antes);
  const res = x.resultado();
  assert.match(res, /estado: INTERRUMPIDA[\s\S]*codigo_sesion_ensayo: interrumpida[\s\S]*codigo_sesion_foto_despues: no ejecutada[\s\S]*NO esta verificado/);
  assert.deepEqual(x.sesiones(), ['foto-antes', 'ensayo'], 'no se repite ni sigue');
  assert.ok(x.llamadas().filter(l => l.orden === 'rm').length >= 2);
  x.limpio({ salida: res });
});

test('cierre brusco (se mata el proceso): bloqueo huerfano, la siguiente se niega y el procedimiento manual lo libera', op, async () => {
  const antes = foto(), x = escenario(), p = x.lanzar({ modo: 'cuelga:ensayo' });
  await hasta(() => fs.existsSync(path.join(x.sim, 'colgado')), 'ensayo en curso');
  spawnSync('taskkill', ['/F', '/T', '/PID', String(p.proceso.pid)]);
  await p.fin;
  await hasta(() => activas() === 0, 'sin transacciones abiertas', 30000);
  assert.equal(foto(), antes);
  assert.ok(fs.existsSync(x.bloqueo()), 'queda huerfano');
  assert.ok(!fs.existsSync(path.join(x.carpetas()[0], 'RESULTADO.txt')), 'sin resultado: no puede leerse como exito');
  const r2 = await x.correr();
  assert.equal(r2.codigo, 8, r2.salida);
  assert.match(r2.salida, /carpeta temporal/);
  /* La carpeta temporal queda: es parte de la limpieza manual. */
  for (const t of new Set(x.llamadas().filter(y => y.orden === 'run').map(y => y.trabajo))) { assert.ok(fs.existsSync(t)); fs.rmSync(t, { recursive: true, force: true }); }
  const pid =Number(/pid=(\d+)/.exec(fs.readFileSync(x.bloqueo(), 'utf8'))[1]);
  assert.notEqual(spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-Process -Id ' + pid]).status, 0, 'el proceso del bloqueo ya no existe');
  fs.rmSync(x.bloqueo()); fs.rmSync(path.join(x.sim, 'colgado'));
  const r3 = await x.correr();
  assert.equal(r3.codigo, 0, r3.salida);
});
