'use strict';
/* Puntos 30 dias: compatibilidad con H1 (reproduccion local de staging) y contrato anon sin H1. PostgreSQL TEMPORAL real; instala un
   administrador SIN superusuario; las operaciones se hacen con el rol y la sesion que usaria la aplicacion. Sin conexiones remotas.
     node --test tests/puntos-30d/puntos-h1.test.cjs */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), crypto = require('node:crypto');
const K = require('./comun-puntos.cjs');
const B = require('./ensayo-seco/base-staging.cjs');
const { A, clave, WA } = K;

const ENTRADAS = ['puntos_acreditar_venta', 'puntos_canjear_descuento', 'puntos_canjear_productos', 'puntos_consultar', 'puntos_pendientes', 'puntos_por_revisar', 'puntos_registrar_vencidos', 'puntos_revertir_canje'];
const AYUDAS = ['puntos__activo', 'puntos__directo', 'puntos__rechazar', 'puntos__tiene_movimientos', 'puntos__venta_con_movimientos'];
/* Llamada de cada entrada para una licencia (argumentos validos en forma). */
const llamadas = lic => [`public.puntos_consultar('${lic}')`, `public.puntos_pendientes('${lic}')`, `public.puntos_por_revisar('${lic}')`, `public.puntos_registrar_vencidos('${lic}')`,
  `public.puntos_acreditar_venta('${lic}', gen_random_uuid())`, `public.puntos_canjear_descuento('${lic}','${WA}',500,'${clave()}')`,
  `public.puntos_canjear_productos('${lic}','${WA}','[]'::jsonb,500,'${clave()}')`, `public.puntos_revertir_canje('${lic}', gen_random_uuid(),'${clave()}')`];
/* Auxiliares que escriben o revelan: nadie de la aplicacion las ejecuta. */
const AUXILIARES = [`public.puntos__acreditar('lacava', gen_random_uuid(), 'pos')`, `public.puntos__vencer(gen_random_uuid(), now())`, `public.puntos__tomar_cliente('lacava','${WA}',1)`,
  `public.puntos__resolver_venta('lacava', gen_random_uuid(), 'descartar', NULL, NULL, NULL, 'x', 'motivo suficiente')`, `public.puntos__pendientes('lacava')`, `public.puntos__por_revisar('lacava')`,
  `public.puntos__sin_acreditar('lacava')`, `public.puntos__clave_usada('x','y')`, `public.puntos__cronologia('lacava','${WA}')`, `public.puntos__ahora()`,
  `public.puntos__tiene_movimientos('lacava','${WA}')`, `public.puntos__venta_con_movimientos(gen_random_uuid())`, `public.lacava__h1_puntos_sesion('lacava')`];
const permisos = rol => `SELECT string_agg(proname::text, ',' ORDER BY proname::text COLLATE "C") FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname LIKE 'puntos\\_%' OR proname='lacava__h1_puntos_sesion') AND has_function_privilege('${rol}', oid, 'EXECUTE')`;
const ordenadas = l => [...l].sort().join(',');

/* ================================================================ sin H1: contrato de produccion */
describe('sin H1 (producción)', { skip: !K.disponible() && 'PostgreSQL portable no disponible' }, () => {
  let pg = null; const t = K.ayudas(() => pg);
  before(() => {
    pg = K.preparar();
    t.uno('CREATE ROLE otro_escritor NOLOGIN; GRANT INSERT ON gastos TO otro_escritor');   // rol ajeno que escribe una tabla vigilada
    t.instalar(); t.semilla(); const r = t.corte(); assert.ok(r.ok, r.err);
  }, { timeout: 120000 });
  after(() => { if (pg) pg.detener(); });
  const falla = (sql, rol, codigo) => { const r = pg.sql(sql, { rol }); assert.equal(r.ok, false, rol + ' ' + sql); assert.equal(r.codigo, codigo, rol + ' ' + sql + ' ' + r.err); };

  test('permisos efectivos: PUBLIC nada; anon y authenticated solo entradas y ayudas de disparador; el rol escritor solo las ayudas', () => {
    assert.equal(t.uno(permisos('public')), '');
    for (const rol of ['anon', 'authenticated']) assert.equal(t.uno(permisos(rol)), ordenadas([...ENTRADAS, ...AYUDAS]), rol);
    assert.equal(t.uno(permisos('otro_escritor')), ordenadas(AYUDAS));
    const r = pg.sql(`INSERT INTO gastos (id_licencia,fecha,categoria,descripcion,valor) VALUES ('lacava','2026-12-02','Otros','gasto ajeno',1)`, { rol: 'otro_escritor' });
    assert.ok(r.ok || r.codigo === '42501' && !/puntos__/.test(r.err), 'el disparador no bloquea a un escritor legítimo: ' + r.err);
  });
  test('anon y authenticated no invocan auxiliares que escriben evidencia, saldos, movimientos o controles', () => {
    const f = t.foto();
    for (const rol of ['anon', 'authenticated']) for (const s of AUXILIARES) falla('SELECT ' + s, rol, '42501');
    assert.equal(t.num(`SELECT count(*) FROM pg_proc WHERE proname='puntos__reclamo'`), 0, 'la función de evidencia ya no existe');
    for (const rol of ['anon', 'authenticated']) assert.equal(pg.sql('SELECT public.puntos__g_reclamo()', { rol }).ok, false);
    assert.equal(t.foto(), f);
  });
  test('contrato anon: las ocho entradas funcionan con la llave pública, sin sesión', () => {
    for (const s of ['puntos_consultar', 'puntos_pendientes', 'puntos_por_revisar']) assert.ok(Array.isArray(t.rpc(`SELECT public.${s}('lacava')`).json), s);
    assert.ok(pg.sql(`SELECT public.puntos_registrar_vencidos('lacava')`, { rol: 'anon' }).ok);
    const v = t.venta({ total: 800000 }); assert.equal(t.acreditar(v).json.puntos, 1000);
    const d = t.descuento(500); assert.equal(d.json.ok, true, d.err); assert.equal(t.revertir(d.json.canje_id).json.puntos_devueltos, 500);
    const p = t.productos([{ prod_id: 'vino', cantidad: 1 }], 500); assert.equal(p.json.ok, true, p.err); assert.equal(t.revertir(p.json.canje_id).json.puntos_devueltos, 500);
  });
  test('reversión completa sin H1: movimiento enlazado a la venta retirada, original conservado; reintentos sin duplicar', () => {
    assert.equal(t.acreditar(t.venta({ total: 800000 })).json.puntos, 1000);
    const stock = t.num(`SELECT stock FROM inventario WHERE id='vino'`), saldo = t.cli().puntos_saldo, c = t.productos([{ prod_id: 'vino', cantidad: 2 }], 1000).json;
    const k = clave(), r1 = t.revertir(c.canje_id, k); assert.ok(r1.ok, r1.err); const r2 = t.revertir(c.canje_id, k); assert.equal(r2.json.repetida, true);
    assert.equal(t.revertir(c.canje_id).codigo, 'PU013');
    assert.equal(t.num(`SELECT stock FROM inventario WHERE id='vino'`), stock); assert.equal(t.cli().puntos_saldo, saldo);
    assert.equal(t.num(`SELECT count(*) FROM ventas WHERE id='${c.venta_id}'`), 0); assert.equal(t.num(`SELECT count(*) FROM detalle_ventas WHERE venta_id='${c.venta_id}'`), 0); assert.equal(t.num(`SELECT count(*) FROM gastos WHERE strpos(descripcion,'${c.venta_id}')>0`), 0);
    assert.equal(t.uno(`SELECT string_agg(tipo||':'||puntos||':'||(venta_id='${c.venta_id}'), ',' ORDER BY tipo) FROM puntos_transacciones WHERE id='${c.canje_id}' OR canje_id='${c.canje_id}'`), 'canje:1000:true,devolucion:1000:true');
    assert.equal(r1.json.gastos_revertidos, 1);
  });
  test('reversión de un canje cuya venta ya no existe: funciona y la devolución va sin referencia', () => {
    t.uno(`SET session_replication_role=replica; DELETE FROM detalle_ventas WHERE venta_id='cccccccc-0000-4000-8000-000000000001'; DELETE FROM ventas WHERE id='cccccccc-0000-4000-8000-000000000001'`);
    const r = t.revertir('d0000000-0000-4000-8000-000000000002'); assert.ok(r.ok, r.err);
    assert.equal(t.num(`SELECT count(*) FROM puntos_transacciones WHERE canje_id='d0000000-0000-4000-8000-000000000002' AND venta_id IS NULL`), 1);
  });
  test('si H1 se instalara después, las entradas se niegan (no quedan abiertas sin sesión)', () => {
    t.uno(`CREATE SCHEMA app; CREATE FUNCTION app.licencia_actual() RETURNS text LANGUAGE sql AS $$ SELECT 'x'::text $$`);
    try { const f = t.foto(); for (const s of llamadas('lacava')) falla('SELECT ' + s, 'anon', 'PU091'); assert.equal(t.foto(), f); }
    finally { t.uno('DROP SCHEMA app CASCADE'); }
  });
  test('verificación de solo lectura del administrador', () => { const r = pg.archivoSeguro(A('PUNTOS_30D_VERIFICAR.sql')); assert.ok(r.ok, r.err); assert.match(r.out, /ACREDITACIONES\|pendientes_version_nueva=/); });
});

/* ================================================================ con H1: reproduccion local de staging */
describe('con H1 (reproducción de staging)', { skip: B.faltan().length > 0 && 'faltan insumos locales: ' + B.faltan().join(', ') }, () => {
  let pg = null;
  const U = { operador: B.USUARIO_FICTICIO, otra: crypto.randomUUID(), sinVentas: crypto.randomUUID(), inactivo: crypto.randomUUID(), sinPerfil: crypto.randomUUID() };
  const jwt = u => `SELECT set_config('request.jwt.claims', '{"sub":"${u}","role":"authenticated"}', false);\nSET ROLE authenticated;\n`;
  /* Ejecuta como authenticated con la sesion de u; devuelve la ultima linea. */
  const como = (u, sql) => { const r = pg.sql(jwt(u) + sql); r.ultima = r.out.split('\n').pop(); return r; };
  const ok = (sql, u) => { const r = como(u || U.operador, sql); assert.ok(r.ok, r.err); return r.ultima; };
  const json = sql => JSON.parse(ok(sql));
  const adm = (sql, rol) => pg.ok(sql, rol || 'supabase_admin');
  const num = sql => Number(adm(sql));
  const estado = () => ['inventario', 'ventas', 'detalle_ventas', 'gastos', 'puntos_clientes', 'puntos_transacciones', 'puntos_ventas', 'puntos_resoluciones', 'clientes_frecuentes']
    .map(x => adm(`SELECT md5(COALESCE(string_agg(x::text,'|' ORDER BY x::text),'')) FROM public.${x} x`)).join();
  const W = '0000300009';
  const venta = (total, o) => {
    o = o || {}; const id = crypto.randomUUID();
    ok(`INSERT INTO public.ventas (id,id_cliente,cliente_nombre,cliente_whatsapp,total,subtotal,descuento,metodo_pago,estado,puntos_ganados,es_mayorista) VALUES ('${id}','lacava','ENSAYO H1','${W}',${total},${total},0,'efectivo','completada',${Math.floor(total / 800)},${o.antigua ? 'NULL' : 'false'});
      INSERT INTO public.detalle_ventas (venta_id,prod_id,producto_nombre,categoria,cantidad,precio_unitario,precio_total,es_unidad,uds_empaque,desc_item) VALUES ('${id}','h1-ron','Ron H1','x',1,${total},${total},false,1,${o.antigua ? 'NULL' : '0'}); SELECT 1;`);
    return id;
  };
  const saldo = () => num(`SELECT puntos_saldo FROM public.puntos_clientes WHERE whatsapp='${W}'`);
  const stock = () => num(`SELECT stock FROM public.inventario WHERE id='h1-vino'`);
  const productos = (n, k) => `SELECT public.puntos_canjear_productos('lacava','${W}','[{"prod_id":"h1-vino","cantidad":${n}}]'::jsonb,${500 * n},'${k || clave()}');`;
  const revertir = (id, k) => `SELECT public.puntos_revertir_canje('lacava','${id}','${k || clave()}');`;

  before(async () => {
    pg = await B.construir();
    adm(`INSERT INTO auth.users (id,email) VALUES ('${U.otra}','o@ensayo.invalid'),('${U.sinVentas}','s@ensayo.invalid'),('${U.inactivo}','i@ensayo.invalid');
      INSERT INTO app.perfiles_usuario (user_id,id_licencia,id_cliente,rol,activo) VALUES ('${U.otra}','otra','otra','operador_principal',true),('${U.sinVentas}','lacava',NULL,'operador_principal',true),('${U.inactivo}','lacava','lacava','operador_principal',false);`);
  }, { timeout: 240000 });
  after(() => { if (pg) pg.detener(); });
  const instalar = f => pg.archivo(A(f), 'postgres');

  test('si falta la verificación estricta de H1 no se instala nada', () => {
    const def = adm(`SELECT pg_get_functiondef('public.lacava__verificar_licencia(text)'::regprocedure)`);
    adm(`CREATE OR REPLACE FUNCTION public.lacava__verificar_licencia(p_id_licencia text) RETURNS void LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$ BEGIN RETURN; END $$`);
    try { const r = instalar('PUNTOS_30D_INSTALAR.sql'); assert.equal(r.ok, false); assert.match(r.err, /falta su verificacion estricta/); assert.equal(num(`SELECT count(*) FROM pg_proc WHERE proname LIKE 'puntos\\_%'`), 0); }
    finally { adm(def); }
  });
  test('instalar, revertir la estructura y volver a instalar deja H1 intacto; el corte se aplica', () => {
    const h1 = () => adm(`SELECT md5(string_agg(x, '|' ORDER BY x)) FROM (SELECT pg_get_functiondef(oid)||COALESCE(proacl::text,'') AS x FROM pg_proc WHERE pronamespace='app'::regnamespace OR proname LIKE 'lacava\\_\\_verificar%'
      UNION ALL SELECT pg_get_triggerdef(oid)||tgenabled::text FROM pg_trigger WHERE tgname LIKE 'h1\\_%' UNION ALL SELECT schemaname||tablename||policyname||COALESCE(qual,'')||COALESCE(with_check,'') FROM pg_policies WHERE policyname LIKE 'h1\\_%') y`);
    const antes = h1();
    let r = instalar('PUNTOS_30D_INSTALAR.sql'); assert.ok(r.ok, r.err);
    r = instalar('PUNTOS_30D_REVERTIR.sql'); assert.ok(r.ok, r.err); assert.equal(num(`SELECT count(*) FROM pg_proc WHERE proname LIKE 'puntos\\_%' OR proname='lacava__h1_puntos_sesion'`), 0);
    adm('ALTER TABLE public.puntos_clientes DISABLE TRIGGER USER; ALTER TABLE public.puntos_clientes ENABLE TRIGGER USER');
    r = instalar('PUNTOS_30D_INSTALAR.sql'); assert.ok(r.ok, r.err);
    r = instalar('PUNTOS_30D_REINICIO.sql'); assert.ok(r.ok, r.err);
    assert.equal(h1(), antes, 'ni funciones, ni disparadores, ni políticas de H1 cambiaron');
    ok(`INSERT INTO public.inventario (id,nombre,categoria,precio_venta,precio_costo,stock,uds_sueltas,uds_empaque,id_licencia) VALUES ('h1-ron','Ron H1','x',80000,50000,500,0,1,'lacava'),('h1-vino','Vino H1','x',8000,5000,100,0,1,'lacava');
      INSERT INTO public.canje_puntos_config (id_licencia,producto_id,valor_puntos) VALUES ('lacava','h1-vino',500); SELECT 1;`);
    assert.equal(json(`SELECT public.puntos_acreditar_venta('lacava','${venta(2400000)}');`).puntos, 3000);
  });
  test('permisos efectivos con H1: anon y PUBLIC nada; authenticated solo entradas y ayudas de disparador', () => {
    assert.equal(adm(permisos('anon')), ''); assert.equal(adm(permisos('public')), '');
    assert.equal(adm(permisos('authenticated')), ordenadas([...ENTRADAS, ...AYUDAS]));
  });
  test('anon no consulta ni opera; sin perfil, perfil inactivo, otra licencia o sin licencia de ventas tampoco', () => {
    const f = estado();
    for (const s of llamadas('lacava')) { const r = pg.sql('SET ROLE anon;\nSELECT ' + s); assert.equal(r.codigo, '42501', s + r.err); }
    for (const [quien, codigo] of [['sinPerfil', 'LH001'], ['inactivo', 'LH001'], ['otra', 'LH002'], ['sinVentas', 'LH002']])
      for (const s of llamadas('lacava')) { const r = como(U[quien], 'SELECT ' + s); assert.equal(r.codigo, codigo, quien + ' ' + s + ' ' + r.err); }
    for (const s of llamadas('otra')) assert.equal(como(U.operador, 'SELECT ' + s).codigo, 'LH002', 'operador sobre otra licencia: ' + s);
    for (const s of llamadas('lacava')) assert.equal(pg.sql('SET ROLE authenticated;\nSELECT ' + s).codigo, 'LH001', 'sin sesión: ' + s);
    assert.equal(estado(), f);
  });
  test('ni con sesión legítima se invocan las auxiliares; sin perfil tampoco se averigua nada por las sondas', () => {
    const f = estado();
    for (const u of [U.operador, U.sinPerfil]) for (const s of AUXILIARES) { const r = como(u, 'SELECT ' + s); assert.equal(r.codigo, '42501', s + ' ' + r.err); }
    for (const s of AUXILIARES) assert.equal(pg.sql('SET ROLE anon;\nSELECT ' + s).codigo, '42501', 'anon ' + s);
    assert.equal(estado(), f);
  });
  test('entradas legítimas: consultar, pendientes, por revisar, vencidos y canje por descuento con su reversión', () => {
    assert.equal(json(`SELECT public.puntos_consultar('lacava','ENSAYO H1');`)[0].puntos_saldo, 3000);
    for (const s of ['puntos_pendientes', 'puntos_por_revisar']) assert.ok(Array.isArray(json(`SELECT public.${s}('lacava');`)));
    assert.equal(ok(`SELECT public.puntos_registrar_vencidos('lacava');`), '0');
    const d = json(`SELECT public.puntos_canjear_descuento('lacava','${W}',500,'${clave()}');`); assert.equal(d.ok, true);
    assert.equal(json(revertir(d.canje_id)).puntos_devueltos, 500); assert.equal(saldo(), 3000);
  });
  test('reversión completa de canje por producto con H1 activo; reintento sin duplicar puntos, inventario ni movimientos', () => {
    assert.equal(adm(`SELECT tgenabled::text FROM pg_trigger WHERE tgname='h1_referencias' AND tgrelid='public.puntos_transacciones'::regclass`), 'O');
    const s0 = saldo(), i0 = stock(), c = json(productos(2)); assert.equal(stock(), i0 - 2);
    const k = clave(), r1 = json(revertir(c.canje_id, k)); assert.equal(r1.puntos_devueltos, 1000); assert.equal(r1.gastos_revertidos, 1);
    const f = estado(); assert.equal(json(revertir(c.canje_id, k)).repetida, true); assert.equal(como(U.operador, revertir(c.canje_id)).codigo, 'PU013'); assert.equal(estado(), f);
    assert.equal(saldo(), s0); assert.equal(stock(), i0);
    assert.equal(num(`SELECT count(*) FROM public.ventas WHERE id='${c.venta_id}'`) + num(`SELECT count(*) FROM public.detalle_ventas WHERE venta_id='${c.venta_id}'`) + num(`SELECT count(*) FROM public.gastos WHERE strpos(descripcion,'${c.venta_id}')>0`), 0);
    assert.equal(adm(`SELECT string_agg(tipo||':'||puntos||':'||(venta_id='${c.venta_id}'), ',' ORDER BY tipo) FROM public.puntos_transacciones WHERE id='${c.canje_id}' OR canje_id='${c.canje_id}'`), 'canje:1000:true,devolucion:1000:true');
  });
  test('fallo al retirar la venta (después de registrar la devolución): no queda nada', () => {
    const c = json(productos(1));
    adm(`CREATE FUNCTION public.falla_h1() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falla' USING ERRCODE='XX999'; END $$; GRANT EXECUTE ON FUNCTION public.falla_h1() TO PUBLIC;
      CREATE TRIGGER zz_falla BEFORE DELETE ON public.ventas FOR EACH ROW EXECUTE FUNCTION public.falla_h1();`);
    try { const f = estado(); assert.equal(como(U.operador, revertir(c.canje_id)).codigo, 'XX999'); assert.equal(estado(), f); }
    finally { adm('DROP TRIGGER zz_falla ON public.ventas; DROP FUNCTION public.falla_h1();'); }
    assert.equal(json(revertir(c.canje_id)).puntos_devueltos, 500);
  });
  test('canje cuya venta ya no existe: se revierte con H1 y la devolución va sin referencia', () => {
    const c = json(productos(1));
    adm(`SET session_replication_role=replica; DELETE FROM public.detalle_ventas WHERE venta_id='${c.venta_id}'; DELETE FROM public.ventas WHERE id='${c.venta_id}'`);
    assert.equal(json(revertir(c.canje_id)).puntos_devueltos, 500);
    assert.equal(num(`SELECT count(*) FROM public.puntos_transacciones WHERE canje_id='${c.canje_id}' AND venta_id IS NULL`), 1);
  });
  test('todos los canjes anteriores al corte de la copia se pueden revertir con H1 (en una transacción que se deshace)', t => {
    const ids = adm(`SELECT id FROM public.puntos_transacciones c WHERE tipo='canje' AND id_licencia='lacava' AND op_clave IS NULL AND NOT EXISTS (SELECT 1 FROM public.puntos_transacciones d WHERE d.canje_id=c.id) ORDER BY id`).split('\n').filter(Boolean);
    assert.ok(ids.length > 0); const f = estado();
    const r = como(U.operador, 'BEGIN;\n' + ids.map(i => revertir(i)).join('\n') + '\nROLLBACK;\nSELECT 1;'); assert.ok(r.ok, r.err.slice(0, 600)); assert.equal(estado(), f);
    t.diagnostic('canjes anteriores revertidos y deshechos: ' + ids.length + ', sin venta existente: ' + num(`SELECT count(*) FROM public.puntos_transacciones c WHERE tipo='canje' AND op_clave IS NULL AND venta_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.ventas v WHERE v.id=c.venta_id)`));
  });
  test('versión antigua con sesión: la acumulación directa no se escribe y queda como evidencia; sin perfil no se registra', () => {
    const v = venta(80000, { antigua: true }), movimiento = `INSERT INTO public.puntos_transacciones (id_licencia,cliente_whatsapp,tipo,puntos,saldo_anterior,saldo_nuevo,venta_id,registrado_por) VALUES ('lacava','${W}','acumulacion',100,0,100,'${v}','pos');`;
    const f = estado(); assert.equal(como(U.sinPerfil, movimiento).ok, false); assert.equal(estado(), f);
    const n = num('SELECT count(*) FROM public.puntos_transacciones'); ok(movimiento + ' SELECT 1;');
    assert.equal(num('SELECT count(*) FROM public.puntos_transacciones'), n); assert.equal(adm(`SELECT reclamo_whatsapp FROM public.puntos_ventas WHERE venta_id='${v}'`), W);
  });
  test('el administrador (sin superusuario y sin sesión de la app) conserva consultar, resolver, verificar y escribir', () => {
    assert.equal(adm(`SELECT rolsuper FROM pg_roles WHERE rolname='postgres'`), 'f');
    const pendientes = JSON.parse(adm(`SELECT public.puntos__por_revisar('lacava')`, 'postgres')); assert.ok(pendientes.length >= 1);
    const r = JSON.parse(adm(`SELECT public.puntos__resolver_venta('lacava','${pendientes[0].venta_id}','acreditar','${W}',true,true,'Michel','Factura revisada con el negocio')`, 'postgres'));
    assert.equal(r.ok, true); assert.equal(r.acreditacion.puntos, 100);
    adm(`SELECT public.puntos__pendientes('lacava'); UPDATE public.inventario SET stock=stock WHERE id='h1-vino'`, 'postgres');
    const v = pg.archivo(A('PUNTOS_30D_VERIFICAR.sql'), 'postgres'); assert.ok(v.ok, v.err);
  });
});
