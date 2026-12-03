-- ============================================================================
-- PROGRAMA DE PUNTOS, VIGENCIA DE 30 DIAS (720 horas) — 1 de 2: ESTRUCTURA
-- ============================================================================
-- ESTADO: probado SOLO en PostgreSQL temporal local con datos ficticios.
-- NO aplicar en staging ni en produccion sin autorizacion expresa de Michel.
--
-- Este archivo instala columnas, funciones y protecciones, pero NO cambia ningun saldo y deja todo INERTE:
-- mientras no se ejecute PUNTOS_30D_REINICIO.sql, la aplicacion y las cotizaciones se comportan como hoy.
-- El corte (reinicio de saldos + activacion de protecciones) es PUNTOS_30D_REINICIO.sql.
-- Requiere HOTFIX_COT_CONVERSION_ATOMICA.sql instalado. Reversion: PUNTOS_30D_REVERTIR.sql.
--
-- Orden unico de bloqueos: cotizacion -> inventario (por id) -> venta -> puntos_clientes -> inserciones.
-- SESION: sin H1 las entradas de negocio las usa anon (contrato de produccion). Si H1 YA esta instalado, exigen sesion con perfil activo y licencia
-- propia (reutiliza lacava__verificar_licencia y app.cliente_ventas_actual) y anon no ejecuta nada. H1 no se modifica. El modo se decide AL INSTALAR:
-- si H1 se instalara despues, las entradas se niegan hasta reinstalar Puntos.
-- LIMITES (acceso anon actual, no se redisena H1): la base no puede saber si un descuento por linea o la marca de
-- mayorista que declara el navegador son ciertos, ni impedir que quien tenga la llave publica cree ventas falsas.
-- ============================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------- PRECHEQUEO
DO $pre$
DECLARE v text;
BEGIN
  SELECT string_agg(x.t, ', ') INTO v FROM (VALUES ('ventas'),('detalle_ventas'),('inventario'),('gastos'),('clientes_frecuentes'),('cotizaciones'),
    ('puntos_clientes'),('puntos_transacciones'),('canje_puntos_config')) AS x(t) WHERE to_regclass('public.'||x.t) IS NULL;
  IF v IS NOT NULL THEN RAISE EXCEPTION 'PRECHEQUEO: faltan tablas: %', v; END IF;
  IF to_regprocedure('public.convertir_cotizacion_atomica(text,uuid,text,timestamptz,jsonb,uuid,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'PRECHEQUEO: falta convertir_cotizacion_atomica'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'puntos_ejecutor') THEN RAISE EXCEPTION 'PRECHEQUEO: el rol puntos_ejecutor ya existe'; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'puntos\_%') THEN
    RAISE EXCEPTION 'PRECHEQUEO: ya existen funciones puntos_*'; END IF;
  IF EXISTS (SELECT 1 FROM public.puntos_transacciones WHERE tipo = 'acumulacion' AND venta_id IS NOT NULL GROUP BY venta_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'PRECHEQUEO: hay acumulaciones duplicadas por venta; revisar antes de instalar'; END IF;
  IF to_regprocedure('public.lacava__h1_puntos_sesion(text)') IS NOT NULL THEN RAISE EXCEPTION 'PRECHEQUEO: ya existe lacava__h1_puntos_sesion'; END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = 'licencia_actual')
     AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'lacava__verificar_licencia' AND strpos(prosrc, 'app.licencia_actual()') > 0) THEN
    RAISE EXCEPTION 'PRECHEQUEO: H1 esta instalado pero falta su verificacion estricta de licencia. No se instala.'; END IF;
END $pre$;

-- ---------------------------------------------------------------- COLUMNAS Y TABLAS (aditivas; no tocan datos)
ALTER TABLE public.puntos_clientes
  ADD COLUMN IF NOT EXISTS ultima_compra_elegible timestamptz,
  ADD COLUMN IF NOT EXISTS vence_at timestamptz,
  ADD COLUMN IF NOT EXISTS ciclo integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ciclo_inicio timestamptz;
ALTER TABLE public.puntos_transacciones
  ADD COLUMN IF NOT EXISTS op_clave text,
  ADD COLUMN IF NOT EXISTS huella text,
  ADD COLUMN IF NOT EXISTS ciclo integer,
  ADD COLUMN IF NOT EXISTS canje_id uuid,
  ADD COLUMN IF NOT EXISTS momento timestamptz,   -- fecha de la compra (acumulacion) o de la operacion (canje): la cronologia se calcula con esto
  ADD COLUMN IF NOT EXISTS vence_at timestamptz,
  ADD COLUMN IF NOT EXISTS resultado jsonb;
-- Soporte minimo para validar elegibilidad: hoy produccion no guarda ni lo uno ni lo otro. NULL = no declarado (version antigua).
ALTER TABLE public.ventas ADD COLUMN IF NOT EXISTS es_mayorista boolean;
ALTER TABLE public.detalle_ventas ADD COLUMN IF NOT EXISTS desc_item numeric;

CREATE UNIQUE INDEX IF NOT EXISTS puntos_tx_acumulacion_unica ON public.puntos_transacciones (venta_id) WHERE tipo = 'acumulacion' AND venta_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS puntos_tx_op_clave_unica ON public.puntos_transacciones (op_clave) WHERE op_clave IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS puntos_tx_devolucion_unica ON public.puntos_transacciones (canje_id, tipo) WHERE canje_id IS NOT NULL;   -- una devolucion y, como mucho, una compensacion por canje

CREATE TABLE IF NOT EXISTS public.puntos_programa (
  id_licencia text PRIMARY KEY, corte timestamptz NOT NULL, clave text NOT NULL, activado_en timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE IF NOT EXISTS public.puntos_reinicios (
  clave text PRIMARY KEY, id_licencia text NOT NULL, corte timestamptz NOT NULL, ejecutado_en timestamptz NOT NULL DEFAULT clock_timestamp(),
  ejecutado_por text NOT NULL DEFAULT session_user, clientes int NOT NULL, saldo_total bigint NOT NULL, fichas int NOT NULL, fichas_total bigint NOT NULL,
  tx_previas bigint NOT NULL, tx_md5 text NOT NULL);
CREATE TABLE IF NOT EXISTS public.puntos_reinicio_saldos (
  clave text NOT NULL REFERENCES public.puntos_reinicios(clave), origen text NOT NULL CHECK (origen IN ('programa','ficha')),
  fila_id uuid NOT NULL, saldo_anterior int, PRIMARY KEY (clave, origen, fila_id));
-- Registro de cada venta EN EL MOMENTO en que se creo, con la hora del servidor. La elegibilidad y la fecha de la compra salen de aqui: ni una edicion
-- posterior ni cambiar ventas.created_at las alteran.
CREATE TABLE IF NOT EXISTS public.puntos_ventas (
  venta_id uuid PRIMARY KEY, id_licencia text NOT NULL, registrada_en timestamptz NOT NULL, numero_venta int, nombre text, whatsapp text, estado text, total numeric, subtotal numeric,
  descuento numeric, domicilio numeric, puntos_ganados int, es_mayorista boolean, cotizacion_id uuid, lineas jsonb,   -- lineas: las de la venta original
  lineas_ultimas jsonb,   -- ultimo detalle escrito, con el precio de lista de ese momento
  reclamo_whatsapp text, reclamo_en timestamptz);   -- lo que la version antigua intento acumular: evidencia, no acreditacion
CREATE INDEX IF NOT EXISTS puntos_ventas_lic ON public.puntos_ventas (id_licencia, registrada_en);
-- Decision del administrador sobre una venta de una version antigua. Una por venta.
CREATE TABLE IF NOT EXISTS public.puntos_resoluciones (
  venta_id uuid PRIMARY KEY, id_licencia text NOT NULL, decision text NOT NULL CHECK (decision IN ('acreditar','descartar')), whatsapp text, no_mayorista boolean, sin_descuento boolean,
  responsable text NOT NULL, motivo text NOT NULL, evidencia jsonb NOT NULL, usuario_base text NOT NULL DEFAULT session_user, creado timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE IF NOT EXISTS public.puntos_instalacion (
  clave text PRIMARY KEY, valor text NOT NULL, creado timestamptz NOT NULL DEFAULT now());
DO $seg$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['puntos_programa','puntos_reinicios','puntos_reinicio_saldos','puntos_instalacion','puntos_ventas','puntos_resoluciones'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', t);
  END LOOP; END $seg$;

-- ---------------------------------------------------------------- ROL EJECUTOR
CREATE ROLE puntos_ejecutor NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO puntos_ejecutor;
GRANT SELECT ON public.ventas, public.detalle_ventas, public.inventario, public.gastos, public.canje_puntos_config, public.puntos_clientes,
                public.puntos_transacciones, public.puntos_programa, public.puntos_ventas, public.puntos_resoluciones TO puntos_ejecutor;
GRANT INSERT ON public.puntos_ventas, public.puntos_resoluciones,  public.ventas, public.detalle_ventas, public.gastos, public.puntos_clientes, public.puntos_transacciones TO puntos_ejecutor;
GRANT UPDATE (lineas, lineas_ultimas, reclamo_whatsapp, reclamo_en) ON public.puntos_ventas TO puntos_ejecutor;
GRANT UPDATE (stock) ON public.inventario TO puntos_ejecutor;
GRANT UPDATE (puntos_ganados) ON public.ventas TO puntos_ejecutor;   -- solo para poder bloquear la fila (FOR NO KEY UPDATE)
GRANT UPDATE (puntos_saldo, puntos_ganados_total, puntos_canjeados_total, total_compras, num_pedidos, ultima_compra, ultima_actividad,
              ultima_compra_elegible, vence_at, ciclo, ciclo_inicio) ON public.puntos_clientes TO puntos_ejecutor;
GRANT DELETE ON public.ventas, public.detalle_ventas, public.gastos TO puntos_ejecutor;   -- reversion de canje por productos
GRANT USAGE ON SEQUENCE public.ventas_numero_venta_seq TO puntos_ejecutor;
DO $pol$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ventas','detalle_ventas','inventario','gastos','canje_puntos_config','puntos_clientes','puntos_transacciones','puntos_programa','puntos_ventas','puntos_resoluciones'] LOOP
    EXECUTE format('CREATE POLICY puntos_ejecutor_%1$s ON public.%1$I FOR ALL TO puntos_ejecutor USING (true) WITH CHECK (true)', t);
  END LOOP; END $pol$;

DO $own$ BEGIN
  IF current_setting('server_version_num')::int >= 160000 THEN
    EXECUTE format('GRANT puntos_ejecutor TO %I WITH SET TRUE, INHERIT TRUE', current_user);
    EXECUTE format('GRANT cotconv_ejecutor TO %I WITH SET TRUE, INHERIT TRUE', current_user);
  ELSE
    EXECUTE format('GRANT puntos_ejecutor, cotconv_ejecutor TO %I', current_user);
  END IF;
END $own$;
GRANT CREATE ON SCHEMA public TO puntos_ejecutor, cotconv_ejecutor;

-- ---------------------------------------------------------------- SESION (convivencia con H1)
-- Sin H1 no exige nada. Con H1 reutiliza su verificacion (sesion, perfil activo, licencia propia) con los privilegios de quien instala (dueño de app.*),
-- igual que la ayuda del hotfix de cotizaciones; solo la puede llamar el programa de puntos. No se llama puntos_* para que no cambie de dueño.
DO $h1$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = 'licencia_actual') THEN
    EXECUTE $s$
CREATE FUNCTION public.lacava__h1_puntos_sesion(p_id_licencia text) RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  PERFORM public.lacava__verificar_licencia(p_id_licencia);
  IF p_id_licencia IS DISTINCT FROM app.cliente_ventas_actual() THEN
    RAISE EXCEPTION 'Esta operación no corresponde a la licencia de tu usuario. No se hizo nada.' USING ERRCODE = 'LH002'; END IF;
END $f$
$s$;
  ELSE
    EXECUTE $s$
CREATE FUNCTION public.lacava__h1_puntos_sesion(p_id_licencia text) RETURNS void LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $f$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = 'licencia_actual') THEN
    RAISE EXCEPTION 'H1 se instaló después del programa de puntos: hay que reinstalarlo. No se hizo nada.' USING ERRCODE = 'PU091'; END IF;
END $f$
$s$;
  END IF;
  EXECUTE 'REVOKE ALL ON FUNCTION public.lacava__h1_puntos_sesion(text) FROM PUBLIC, anon, authenticated, service_role';
END $h1$;

-- ---------------------------------------------------------------- BASE
-- Unica fuente de la hora: reloj del servidor, leido DESPUES de esperar los bloqueos.
CREATE FUNCTION public.puntos__ahora() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path = public, pg_temp AS $f$ SELECT clock_timestamp() $f$;
-- 30 dias exactos = 720 horas. Colombia no tiene horario de verano; al llegar a vence_at ya NO hay saldo.
CREATE FUNCTION public.puntos__vigencia() RETURNS interval LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $f$ SELECT make_interval(hours => 720) $f$;
CREATE FUNCTION public.puntos__activo(p_lic text) RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
  SELECT EXISTS (SELECT 1 FROM public.puntos_programa WHERE p_lic IS NULL OR id_licencia = p_lic) $f$;
-- Las dos siguientes solo responden DENTRO de un disparador: llamadas directamente permitirian averiguar que clientes tienen movimientos.
CREATE FUNCTION public.puntos__tiene_movimientos(p_lic text, p_wa text) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  IF pg_trigger_depth() = 0 THEN RAISE EXCEPTION 'Función interna.' USING ERRCODE = '42501'; END IF;
  RETURN EXISTS (SELECT 1 FROM public.puntos_transacciones WHERE id_licencia = p_lic AND cliente_whatsapp = p_wa);
END $f$;
CREATE FUNCTION public.puntos__venta_con_movimientos(p_venta uuid) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  IF pg_trigger_depth() = 0 THEN RAISE EXCEPTION 'Función interna.' USING ERRCODE = '42501'; END IF;
  RETURN EXISTS (SELECT 1 FROM public.puntos_transacciones WHERE venta_id = p_venta AND tipo = 'acumulacion');
END $f$;

CREATE FUNCTION public.puntos__json_cliente(p_c public.puntos_clientes, p_ahora timestamptz) RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $f$
  SELECT jsonb_build_object('id', p_c.id, 'nombre', p_c.nombre, 'whatsapp', p_c.whatsapp,
    'puntos_saldo', CASE WHEN p_c.vence_at > p_ahora THEN COALESCE(p_c.puntos_saldo, 0) ELSE 0 END,
    'vence_at', CASE WHEN p_c.vence_at > p_ahora THEN p_c.vence_at END,
    'vence_bogota', CASE WHEN p_c.vence_at > p_ahora THEN to_char(p_c.vence_at AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI:SS') END,
    'puntos_ganados_total', COALESCE(p_c.puntos_ganados_total, 0), 'puntos_canjeados_total', COALESCE(p_c.puntos_canjeados_total, 0),
    'total_compras', COALESCE(p_c.total_compras, 0), 'num_pedidos', COALESCE(p_c.num_pedidos, 0), 'ultima_compra', p_c.ultima_compra) $f$;

CREATE FUNCTION public.puntos__exigir_activo(p_lic text) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  IF p_lic IS NULL OR NOT public.puntos__activo(p_lic) THEN
    RAISE EXCEPTION 'El programa de puntos todavía no está activado. No se registró nada.' USING ERRCODE = 'PU001'; END IF;
END $f$;

-- Vence el saldo de un cliente YA BLOQUEADO. Registra el vencimiento una sola vez (clave por cliente, ciclo y limite).
CREATE FUNCTION public.puntos__vencer(p_id uuid, p_ahora timestamptz) RETURNS integer LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
DECLARE c public.puntos_clientes; n int;
BEGIN
  SELECT * INTO c FROM public.puntos_clientes WHERE id = p_id;
  IF c.vence_at > p_ahora OR (c.vence_at IS NULL AND COALESCE(c.puntos_saldo, 0) = 0) THEN RETURN 0; END IF;
  n := COALESCE(c.puntos_saldo, 0);
  IF n <> 0 THEN
    INSERT INTO public.puntos_transacciones (created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, descripcion, registrado_por, op_clave, ciclo, vence_at)
    VALUES (clock_timestamp(), c.id_licencia, c.whatsapp, 'vencimiento', abs(n), n, 0,
            'Puntos vencidos' || COALESCE(' el ' || to_char(c.vence_at AT TIME ZONE 'America/Bogota', 'DD/MM/YYYY HH24:MI'), ''), 'sistema',
            'vence-' || c.id || '-' || c.ciclo || '-' || COALESCE(extract(epoch FROM c.vence_at)::text, 'sin-fecha'), c.ciclo, c.vence_at);
  END IF;
  UPDATE public.puntos_clientes SET puntos_saldo = 0, vence_at = NULL, ciclo_inicio = NULL WHERE id = p_id;
  RETURN n;
END $f$;

-- ---------------------------------------------------------------- CRONOLOGIA
-- Los periodos se calculan SOLO con las fechas de las compras elegibles, sin importar en que orden llegaron las acreditaciones: una compra pertenece al
-- periodo anterior si ocurrio ANTES de su limite (compra + 720 h); si no, empieza otro. El saldo que corresponde es el del ultimo periodo:
-- lo acumulado - lo canjeado + lo devuelto en el. Una compra tardia puede alargar o unir periodos, nunca acortarlos.
CREATE FUNCTION public.puntos__periodos(p_lic text, p_wa text) RETURNS TABLE (k int, inicio timestamptz, limite timestamptz, acumulado int) LANGUAGE sql STABLE SET search_path = public, pg_temp AS $f$
  WITH a AS (SELECT momento, id, puntos, CASE WHEN momento < lag(momento) OVER (ORDER BY momento, id) + public.puntos__vigencia() THEN 0 ELSE 1 END AS nuevo
               FROM public.puntos_transacciones WHERE id_licencia = p_lic AND cliente_whatsapp = p_wa AND tipo = 'acumulacion' AND momento IS NOT NULL),
       b AS (SELECT momento, puntos, (sum(nuevo) OVER (ORDER BY momento, id ROWS UNBOUNDED PRECEDING))::int AS k FROM a)
  SELECT b.k, min(momento), max(momento) + public.puntos__vigencia(), sum(puntos)::int FROM b GROUP BY b.k $f$;
CREATE FUNCTION public.puntos__cronologia(p_lic text, p_wa text, OUT inicio timestamptz, OUT limite timestamptz, OUT saldo int, OUT periodos int) LANGUAGE sql STABLE SET search_path = public, pg_temp AS $f$
  SELECT u.inicio, u.limite, u.acumulado - COALESCE((
           SELECT sum(t.puntos - COALESCE((SELECT sum(d.puntos) FROM public.puntos_transacciones d WHERE d.canje_id = t.id AND d.tipo IN ('devolucion', 'compensacion_reversion')), 0))::int
             FROM public.puntos_transacciones t WHERE t.id_licencia = p_lic AND t.cliente_whatsapp = p_wa AND t.tipo = 'canje' AND t.momento >= u.inicio), 0), u.k
    FROM public.puntos__periodos(p_lic, p_wa) u ORDER BY u.k DESC LIMIT 1 $f$;
-- Reversiones que no devolvieron puntos porque el periodo PARECIA vencido, y que la cronologia actual demuestra vigente: el canje es de ese periodo y la
-- reversion ocurrio ANTES de su limite. Una reversion hecha en el limite o despues no se compensa: aquel vencimiento fue real.
CREATE FUNCTION public.puntos__por_compensar(p_lic text, p_wa text) RETURNS TABLE (canje_id uuid, puntos int, descripcion text, k int, limite timestamptz) LANGUAGE sql STABLE SET search_path = public, pg_temp AS $f$
  SELECT c.id, c.puntos - d.puntos, c.descripcion, p.k, p.limite
    FROM public.puntos_transacciones c JOIN public.puntos_transacciones d ON d.canje_id = c.id AND d.tipo = 'devolucion'
    JOIN public.puntos__periodos(p_lic, p_wa) p ON c.momento >= p.inicio AND c.momento < p.limite AND d.momento < p.limite
   WHERE c.id_licencia = p_lic AND c.cliente_whatsapp = p_wa AND c.tipo = 'canje' AND c.momento IS NOT NULL AND d.puntos < c.puntos
     AND NOT EXISTS (SELECT 1 FROM public.puntos_transacciones x WHERE x.canje_id = c.id AND x.tipo = 'compensacion_reversion') $f$;

-- ---------------------------------------------------------------- ELEGIBILIDAD: la venta ORIGINAL (sellada) y su estado FINAL deben cumplir
-- Devuelve codigo OK | NO_ELEGIBLE | REVISION, el total y los puntos del estado final y lo que falta comprobar. Una venta que no era elegible al registrarse
-- no lo sera por editarla; una que lo era deja de serlo si su estado final incumple. Lo que no se puede comprobar no se supone: REVISION.
CREATE FUNCTION public.puntos__evaluar(v public.puntos_ventas, p_origen text) RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
DECLARE
  c_min constant numeric := 50000; c_ratio constant numeric := 800;
  f public.ventas; v_lin jsonb; v_ev jsonb; v_motivo text; v_editada boolean; v_falta text[] := '{}'; v_wa text; so numeric; no int; sf numeric; nf int;
BEGIN
  SELECT * INTO f FROM public.ventas WHERE id = v.venta_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('codigo', 'NO_ELEGIBLE', 'motivo', 'la venta se eliminó'); END IF;
  SELECT COALESCE(sum((l->>'total')::numeric), 0), count(*) INTO so, no FROM jsonb_array_elements(COALESCE(v.lineas, '[]')) l;
  SELECT COALESCE(sum(d.precio_total), 0), count(*), COALESCE(jsonb_agg(jsonb_build_object('id', d.id, 'prod_id', d.prod_id, 'cantidad', d.cantidad, 'precio', d.precio_unitario, 'total', d.precio_total, 'desc_item', d.desc_item,
           'und', COALESCE(d.es_unidad, false), 'lista', (SELECT l->'lista' FROM jsonb_array_elements(COALESCE(v.lineas_ultimas, '[]')) l WHERE l->>'id' = d.id::text AND (l->>'precio')::numeric = d.precio_unitario LIMIT 1))), '[]')
    INTO sf, nf, v_lin FROM public.detalle_ventas d WHERE d.venta_id = v.venta_id;
  v_editada := (f.total, f.subtotal, COALESCE(f.descuento, 0), f.estado) IS DISTINCT FROM (v.total, v.subtotal, COALESCE(v.descuento, 0), v.estado)
    OR (SELECT jsonb_agg(x ORDER BY x) FROM (SELECT jsonb_build_array(l->'prod_id', l->'cantidad', l->'precio', l->'total', l->'und') AS x FROM jsonb_array_elements(v_lin) l) a)
       IS DISTINCT FROM (SELECT jsonb_agg(x ORDER BY x) FROM (SELECT jsonb_build_array(l->'prod_id', l->'cantidad', l->'precio', l->'total', l->'und') AS x FROM jsonb_array_elements(COALESCE(v.lineas, '[]')) l) a);
  v_motivo := CASE
    WHEN v.estado IS DISTINCT FROM 'completada' THEN 'la venta no es de contado'
    WHEN COALESCE(v.descuento, 0) <> 0 THEN 'la venta tiene descuento'
    WHEN v.total < c_min THEN 'la compra no llega al mínimo'
    WHEN COALESCE(v.puntos_ganados, 0) <> floor(v.total / c_ratio) THEN 'la venta no generó puntos al registrarse'
    WHEN v.total < v.subtotal + COALESCE(v.domicilio, 0) - 1 THEN 'el total tiene una rebaja'
    WHEN no > 0 AND abs(so - v.subtotal) > 1 THEN 'el detalle no coincide con la venta'
    WHEN p_origen = 'cotizacion' THEN CASE WHEN v.cotizacion_id IS NULL THEN 'la venta no es de una cotización' WHEN no = 0 THEN 'la venta no tiene detalle' END   -- misma transaccion: no hay edicion posible
    WHEN v.cotizacion_id IS NOT NULL THEN 'las cotizaciones se acreditan al convertirlas'
    WHEN v.es_mayorista OR f.es_mayorista THEN 'cliente mayorista'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v.lineas, '[]')) l WHERE (l->>'desc_item')::numeric > 0) THEN 'algún producto tiene descuento'
    WHEN f.estado IS DISTINCT FROM 'completada' THEN 'la venta editada ya no es de contado'
    WHEN COALESCE(f.descuento, 0) <> 0 THEN 'la venta editada tiene descuento'
    WHEN f.total < c_min THEN 'la venta editada no llega al mínimo'
    WHEN f.total < f.subtotal + COALESCE(f.domicilio, 0) - 1 THEN 'la venta editada tiene una rebaja'
    WHEN v_editada AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_lin) l WHERE (l->>'desc_item')::numeric > 0) THEN 'la venta editada tiene descuento en un producto' END;
  IF v_motivo IS NOT NULL THEN RETURN jsonb_build_object('codigo', 'NO_ELEGIBLE', 'motivo', v_motivo); END IF;
  IF p_origen = 'cotizacion' THEN RETURN jsonb_build_object('codigo', 'OK', 'whatsapp', v.whatsapp, 'total', v.total, 'puntos', floor(v.total / c_ratio)::int); END IF;

  v_wa := NULLIF(btrim(COALESCE(v.whatsapp, v.reclamo_whatsapp, '')), '');
  IF v_wa IS NULL THEN v_falta := v_falta || 'whatsapp'::text;
  ELSIF NULLIF(btrim(f.cliente_whatsapp), '') IS DISTINCT FROM NULLIF(btrim(v.whatsapp), '') THEN v_falta := v_falta || 'whatsapp_cambiado'::text; END IF;
  IF no = 0 OR nf = 0 OR abs(sf - f.subtotal) > 1 THEN v_falta := v_falta || 'detalle'::text; END IF;
  v_ev := CASE WHEN v_editada THEN v_lin ELSE COALESCE(v.lineas, '[]') END;
  -- Sin dato de descuento, o editada: se contrasta con el precio de lista del momento y con el precio original del mismo producto.
  IF v.es_mayorista IS NULL OR v_editada OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_ev) l WHERE l->>'desc_item' IS NULL) THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_ev || COALESCE(v.lineas, '[]')) l WHERE (l->>'lista')::numeric - (l->>'precio')::numeric > 0.5 AND (v_editada AND l->>'id' IS NOT NULL AND NOT v.lineas @> jsonb_build_array(l) OR v.es_mayorista IS NULL OR l->>'desc_item' IS NULL))
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_ev) l JOIN jsonb_array_elements(COALESCE(v.lineas, '[]')) o ON o->'prod_id' = l->'prod_id' AND o->'und' = l->'und' WHERE (o->>'precio')::numeric - (l->>'precio')::numeric > 0.5) THEN v_falta := v_falta || 'posible_descuento'::text; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_ev) l WHERE l->>'lista' IS NULL
         AND (v.es_mayorista IS NULL OR l->>'desc_item' IS NULL OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v.lineas, '[]')) o WHERE o->'prod_id' = l->'prod_id' AND o->'und' = l->'und' AND (o->>'precio')::numeric <= (l->>'precio')::numeric))) THEN v_falta := v_falta || 'precio_no_comprobable'::text; END IF;
    IF v.es_mayorista IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_ev) l WHERE l->>'desc_item' IS NULL) THEN v_falta := v_falta || 'sin_dato_descuento'::text; END IF;
  END IF;
  RETURN jsonb_build_object('codigo', CASE WHEN v.es_mayorista IS NOT NULL AND v_falta = '{}' THEN 'OK' WHEN v.es_mayorista IS NOT NULL AND v_falta = '{whatsapp}' AND NOT v_editada THEN 'NO_ELEGIBLE' ELSE 'REVISION' END,
    'motivo', CASE WHEN v.es_mayorista IS NOT NULL AND v_falta = '{whatsapp}' THEN 'la venta no tiene WhatsApp' WHEN v.es_mayorista IS NULL THEN 'se registró con una versión anterior que no informa descuentos por producto ni mayorista: queda pendiente de revisión'
              ELSE 'la venta se editó o falta un dato que demuestre que cumple: queda pendiente de revisión' END,
    'whatsapp', v_wa, 'total', f.total, 'total_original', v.total, 'puntos', floor(f.total / c_ratio)::int, 'editada', v_editada, 'faltan', to_jsonb(v_falta), 'lineas', v_ev);
END $f$;

-- ---------------------------------------------------------------- ACREDITACION (POS, cotizacion o resolucion). Idempotente por venta.
-- Devuelve ok=false sin efectos si no corresponde: NO_ELEGIBLE (regla incumplida) o REVISION (version antigua: falta evidencia, la decide el administrador).
CREATE FUNCTION public.puntos__acreditar(p_lic text, p_venta uuid, p_origen text, p_wa text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE
  v public.puntos_ventas; c public.puntos_clientes; m public.puntos_transacciones; k record; e jsonb; x record; v_run int; v_act int; v_wa text; v_pts int; v_ahora timestamptz; v_venc int := 0; v_total numeric; v_comp int := 0; v_ant int; v_debe int; v_dif int;
BEGIN
  IF NOT public.puntos__activo(p_lic) THEN RETURN jsonb_build_object('ok', false, 'codigo', 'INACTIVO', 'motivo', 'El programa de puntos todavía no está activado'); END IF;
  -- FOR UPDATE: mientras se acredita, nadie cambia la venta ni le inserta detalle; una edicion espera o ya termino.
  PERFORM 1 FROM public.ventas WHERE id = p_venta AND id_cliente = p_lic FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'La venta no existe.' USING ERRCODE = 'PU010'; END IF;
  SELECT * INTO m FROM public.puntos_transacciones WHERE venta_id = p_venta AND tipo = 'acumulacion';
  IF FOUND THEN
    SELECT * INTO c FROM public.puntos_clientes WHERE id_licencia = m.id_licencia AND whatsapp = m.cliente_whatsapp;
    RETURN jsonb_build_object('ok', true, 'repetida', true, 'puntos', m.puntos, 'cliente', public.puntos__json_cliente(c, public.puntos__ahora()));
  END IF;
  SELECT * INTO v FROM public.puntos_ventas WHERE venta_id = p_venta AND id_licencia = p_lic;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'codigo', 'NO_ELEGIBLE', 'motivo', 'la venta es anterior al reinicio'); END IF;

  IF p_origen = 'pos' AND EXISTS (SELECT 1 FROM public.puntos_resoluciones WHERE venta_id = p_venta AND decision = 'descartar') THEN RETURN jsonb_build_object('ok', false, 'codigo', 'NO_ELEGIBLE', 'motivo', 'el administrador descartó esta venta'); END IF;
  e := public.puntos__evaluar(v, p_origen);
  IF e->>'codigo' = 'NO_ELEGIBLE' OR (e->>'codigo' = 'REVISION' AND p_origen <> 'resolucion') THEN RETURN jsonb_build_object('ok', false, 'codigo', e->'codigo', 'motivo', e->'motivo'); END IF;
  IF p_origen = 'resolucion' AND (e->'faltan') ? 'detalle' THEN RETURN jsonb_build_object('ok', false, 'codigo', 'NO_ELEGIBLE', 'motivo', 'el detalle no demuestra la compra'); END IF;
  v_wa := NULLIF(btrim(COALESCE(CASE WHEN p_origen = 'resolucion' THEN p_wa ELSE v.whatsapp END, '')), '');
  IF v_wa IS NULL THEN RETURN jsonb_build_object('ok', false, 'codigo', 'NO_ELEGIBLE', 'motivo', 'la venta no tiene WhatsApp'); END IF;
  v_pts := (e->>'puntos')::int; v_total := (e->>'total')::numeric;

  INSERT INTO public.puntos_clientes (id_licencia, nombre, whatsapp, puntos_saldo, ultima_actividad)
  VALUES (p_lic, COALESCE(NULLIF(btrim(v.nombre), ''), 'Cliente'), v_wa, 0, public.puntos__ahora()) ON CONFLICT (id_licencia, whatsapp) DO NOTHING;
  SELECT * INTO c FROM public.puntos_clientes WHERE id_licencia = p_lic AND whatsapp = v_wa FOR UPDATE;
  v_ahora := public.puntos__ahora();
  -- La compra ocurrio despues (o en el instante) del limite: lo anterior vencio de verdad y se registra ANTES de acreditar.
  IF c.vence_at <= v.registrada_en THEN v_venc := public.puntos__vencer(c.id, v_ahora); SELECT * INTO c FROM public.puntos_clientes WHERE id = c.id; END IF;
  v_ant := COALESCE(c.puntos_saldo, 0);
  INSERT INTO public.puntos_transacciones (created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, venta_id, valor_venta, descripcion, registrado_por, op_clave, momento)
  VALUES (clock_timestamp(), p_lic, v_wa, 'acumulacion', v_pts, v_ant, v_ant + v_pts, p_venta, v_total,
          COALESCE(v.nombre, 'Cliente') || ' - ' || CASE p_origen WHEN 'cotizacion' THEN 'cotización' ELSE 'compra' END || ' $' || to_char(v_total, 'FM999,999,999,990'),
          CASE p_origen WHEN 'pos' THEN 'pos' ELSE p_origen END, 'acum-' || p_venta, v.registrada_en);
  v_run := v_ant + v_pts;
  -- Reversiones que esta compra demuestra vigentes: se compensan una sola vez, sin tocar la devolucion original. Si su periodo ya vencio, la compensacion
  -- queda en el historial y vence en el acto: no crea saldo utilizable.
  SELECT CASE WHEN p.limite > v_ahora THEN p.k END INTO v_act FROM public.puntos__periodos(p_lic, v_wa) p ORDER BY p.k DESC LIMIT 1;
  FOR x IN SELECT * FROM public.puntos__por_compensar(p_lic, v_wa) ORDER BY canje_id LOOP
    INSERT INTO public.puntos_transacciones (created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, venta_id, canje_id, descripcion, registrado_por, op_clave, vence_at, momento)
    VALUES (clock_timestamp(), p_lic, v_wa, 'compensacion_reversion', x.puntos, v_run, v_run + x.puntos, p_venta, x.canje_id, 'Compensación: la reversa ocurrió dentro de un periodo vigente. ' || COALESCE(x.descripcion, ''), 'sistema', 'comp-rev-' || x.canje_id, x.limite, v_ahora);
    IF x.k IS DISTINCT FROM v_act THEN
      INSERT INTO public.puntos_transacciones (created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, venta_id, descripcion, registrado_por, op_clave, vence_at)
      VALUES (clock_timestamp(), p_lic, v_wa, 'vencimiento', x.puntos, v_run + x.puntos, v_run, p_venta, 'La compensación corresponde a un periodo que ya venció', 'sistema', 'vence-comp-' || x.canje_id, x.limite);
    ELSE v_run := v_run + x.puntos; END IF;
    v_comp := v_comp + x.puntos;
  END LOOP;
  SELECT * INTO k FROM public.puntos__cronologia(p_lic, v_wa);
  v_debe := CASE WHEN k.limite > v_ahora THEN k.saldo ELSE 0 END;
  v_dif := v_debe - v_run;
  IF v_dif > 0 THEN   -- la cronologia demuestra que un vencimiento registrado no ocurrio: hubo una compra elegible antes del limite
    INSERT INTO public.puntos_transacciones (created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, venta_id, descripcion, registrado_por, op_clave, vence_at)
    VALUES (clock_timestamp(), p_lic, v_wa, 'correccion_vencimiento', v_dif, v_run, v_debe, p_venta, 'Corrección: una compra anterior al vencimiento se acreditó después', 'sistema', 'corr-venta-' || p_venta, k.limite);
  ELSIF v_dif < 0 THEN
    INSERT INTO public.puntos_transacciones (created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, venta_id, descripcion, registrado_por, op_clave, vence_at)
    VALUES (clock_timestamp(), p_lic, v_wa, 'vencimiento', -v_dif, v_run, v_debe, p_venta, 'Puntos vencidos según la fecha de las compras', 'sistema', 'vence-venta-' || p_venta, k.limite);
  END IF;
  UPDATE public.puntos_clientes SET puntos_saldo = v_debe,
         puntos_ganados_total = COALESCE(puntos_ganados_total, 0) + v_pts, puntos_canjeados_total = GREATEST(0, COALESCE(puntos_canjeados_total, 0) - v_comp), total_compras = COALESCE(total_compras, 0) + v_total, num_pedidos = COALESCE(num_pedidos, 0) + 1,
         ultima_compra = GREATEST(ultima_compra, v.registrada_en), ultima_actividad = v_ahora, ultima_compra_elegible = k.limite - public.puntos__vigencia(),
         ciclo = k.periodos, ciclo_inicio = CASE WHEN k.limite > v_ahora THEN k.inicio END, vence_at = CASE WHEN k.limite > v_ahora THEN k.limite END
   WHERE id = c.id RETURNING * INTO c;
  RETURN jsonb_build_object('ok', true, 'repetida', false, 'puntos', v_pts, 'vencidos', v_venc, 'compensados', v_comp, 'cliente', public.puntos__json_cliente(c, v_ahora));
END $f$;

CREATE FUNCTION public.puntos_acreditar_venta(p_id_licencia text, p_venta_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  PERFORM public.lacava__h1_puntos_sesion(p_id_licencia);
  SET LOCAL lock_timeout = '3s';
  RETURN public.puntos__acreditar(p_id_licencia, p_venta_id, 'pos');
EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
  RAISE EXCEPTION 'Otra operación está usando los puntos de este cliente. No se registró nada; inténtalo de nuevo.' USING ERRCODE = 'PU050';
END $f$;

-- ---------------------------------------------------------------- CONSULTAS
CREATE FUNCTION public.puntos_consultar(p_id_licencia text, p_busqueda text DEFAULT NULL, p_limite integer DEFAULT 1000) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  PERFORM public.lacava__h1_puntos_sesion(p_id_licencia);
  RETURN (SELECT COALESCE(jsonb_agg(j ORDER BY (j->>'puntos_saldo')::int DESC, j->>'nombre'), '[]'::jsonb) FROM (
    SELECT public.puntos__json_cliente(c, h.t) AS j FROM public.puntos_clientes c, (SELECT public.puntos__ahora() AS t OFFSET 0) h
     WHERE c.id_licencia = p_id_licencia
       AND (NULLIF(btrim(p_busqueda), '') IS NULL OR strpos(lower(c.nombre), lower(btrim(p_busqueda))) > 0 OR strpos(c.whatsapp, btrim(p_busqueda)) > 0)
     ORDER BY CASE WHEN c.vence_at > h.t THEN c.puntos_saldo ELSE 0 END DESC NULLS LAST LIMIT LEAST(GREATEST(p_limite, 1), 5000)) x);
END $f$;
-- Ventas de POS aun no acreditadas cuyo estado final cumple (respuesta perdida, equipo cerrado...): se reintentan sin riesgo de duplicar.
CREATE FUNCTION public.puntos__sin_acreditar(p_lic text) RETURNS SETOF public.puntos_ventas LANGUAGE sql STABLE SET search_path = public, pg_temp AS $f$
  SELECT v.* FROM public.puntos_ventas v WHERE v.id_licencia = p_lic AND v.cotizacion_id IS NULL AND v.estado = 'completada' AND v.puntos_ganados > 0 AND v.es_mayorista IS NOT TRUE
     AND NOT EXISTS (SELECT 1 FROM public.puntos_resoluciones r WHERE r.venta_id = v.venta_id)
     AND EXISTS (SELECT 1 FROM public.ventas x WHERE x.id = v.venta_id) AND NOT EXISTS (SELECT 1 FROM public.puntos_transacciones t WHERE t.venta_id = v.venta_id AND t.tipo = 'acumulacion') $f$;
-- puntos__pendientes y puntos__por_revisar: las mismas consultas para el ADMINISTRADOR de la base (sin sesion de la app).
CREATE FUNCTION public.puntos__pendientes(p_id_licencia text) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('venta_id', v.venta_id, 'numero_venta', v.numero_venta) ORDER BY v.registrada_en), '[]'::jsonb)
    FROM public.puntos__sin_acreditar(p_id_licencia) v WHERE public.puntos__evaluar(v, 'pos')->>'codigo' = 'OK' $f$;
CREATE FUNCTION public.puntos_pendientes(p_id_licencia text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  PERFORM public.lacava__h1_puntos_sesion(p_id_licencia);
  RETURN public.puntos__pendientes(p_id_licencia);
END $f$;

-- Ventas cuya elegibilidad no se puede demostrar (version antigua o editadas sin evidencia). Nunca se acreditan automaticamente.
-- COMPLETA = todo lo comprobable cumple y solo falta confirmar que no era mayorista (dato que la version antigua no guardo). INSUFICIENTE = falta algo mas.
CREATE FUNCTION public.puntos__evidencia(v public.puntos_ventas, e jsonb) RETURNS jsonb LANGUAGE sql STABLE SET search_path = public, pg_temp AS $f$
  SELECT jsonb_build_object('venta_id', v.venta_id, 'numero_venta', v.numero_venta, 'fecha', v.registrada_en, 'cliente', v.nombre, 'estado', CASE WHEN e->'faltan' = '[]' THEN 'COMPLETA' ELSE 'INSUFICIENTE' END)
      || (e - 'codigo' - 'motivo' - 'faltan') || jsonb_build_object('faltan', (e->'faltan') || CASE WHEN v.es_mayorista IS NULL THEN '["confirmar_no_mayorista"]'::jsonb ELSE '[]' END, 'lineas_originales', v.lineas, 'whatsapp_actual', (SELECT cliente_whatsapp FROM public.ventas WHERE id = v.venta_id)) $f$;
CREATE FUNCTION public.puntos__por_revisar(p_id_licencia text) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
  SELECT COALESCE(jsonb_agg(public.puntos__evidencia(s.v, s.e) ORDER BY (s.v).registrada_en), '[]'::jsonb) FROM (SELECT v, public.puntos__evaluar(v, 'pos') AS e FROM public.puntos__sin_acreditar(p_id_licencia) v) s
   WHERE s.e->>'codigo' = 'REVISION' $f$;
CREATE FUNCTION public.puntos_por_revisar(p_id_licencia text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  PERFORM public.lacava__h1_puntos_sesion(p_id_licencia);
  RETURN public.puntos__por_revisar(p_id_licencia);
END $f$;

-- Resolucion VERIFICABLE y SOLO del administrador de la base (anon/authenticated no la ejecutan): deja quien, por que y con que evidencia. No puede saltarse
-- credito, descuento de factura, minimo, detalle ni fecha, ni en la venta original ni en su estado final. Usa la fecha original y el estado final de la venta.
CREATE FUNCTION public.puntos__resolver_venta(p_lic text, p_venta uuid, p_decision text, p_whatsapp text, p_no_mayorista boolean, p_sin_descuento boolean, p_responsable text, p_motivo text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE v public.puntos_ventas; e jsonb; r jsonb; v_wa text; p public.puntos_resoluciones;
BEGIN
  PERFORM public.puntos__exigir_activo(p_lic);
  IF p_decision IS NULL OR p_decision NOT IN ('acreditar', 'descartar') OR NULLIF(btrim(COALESCE(p_responsable, '')), '') IS NULL OR length(btrim(COALESCE(p_motivo, ''))) < 10 THEN
    RAISE EXCEPTION 'Indica decisión, responsable y un motivo de al menos 10 caracteres.' USING ERRCODE = 'PU060'; END IF;
  PERFORM 1 FROM public.ventas WHERE id = p_venta AND id_cliente = p_lic FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'La venta no existe.' USING ERRCODE = 'PU010'; END IF;
  SELECT * INTO p FROM public.puntos_resoluciones WHERE venta_id = p_venta;
  IF FOUND THEN
    IF (p.decision, p.whatsapp, p.no_mayorista, p.sin_descuento) IS DISTINCT FROM (p_decision, NULLIF(btrim(COALESCE(p_whatsapp, '')), ''), p_no_mayorista, p_sin_descuento) THEN
      RAISE EXCEPTION 'La venta ya se resolvió (%).', p.decision USING ERRCODE = 'PU061'; END IF;
    RETURN jsonb_build_object('ok', true, 'repetida', true, 'decision', p.decision);
  END IF;
  SELECT * INTO v FROM public.puntos_ventas WHERE venta_id = p_venta AND id_licencia = p_lic;
  IF NOT FOUND OR NOT public.puntos__por_revisar(p_lic) @> jsonb_build_array(jsonb_build_object('venta_id', p_venta)) THEN
    RAISE EXCEPTION 'La venta no está pendiente de revisión.' USING ERRCODE = 'PU062'; END IF;
  e := public.puntos__evidencia(v, public.puntos__evaluar(v, 'pos'));
  v_wa := NULLIF(btrim(COALESCE(p_whatsapp, '')), '');
  IF p_decision = 'acreditar' THEN
    IF v_wa IS NULL THEN RAISE EXCEPTION 'Indica el WhatsApp del cliente.' USING ERRCODE = 'PU063'; END IF;
    IF NULLIF(btrim(e->>'whatsapp'), '') IS NOT NULL AND btrim(e->>'whatsapp') <> v_wa THEN   -- el sellado al vender; si despues lo cambiaron, no se acredita a otro numero
      RAISE EXCEPTION 'El WhatsApp no coincide con el registrado en la venta.' USING ERRCODE = 'PU063'; END IF;
    IF p_no_mayorista IS NOT TRUE THEN RAISE EXCEPTION 'Falta confirmar que el cliente no era mayorista.' USING ERRCODE = 'PU064'; END IF;
    IF (e->'faltan') ?| ARRAY['posible_descuento', 'precio_no_comprobable', 'sin_dato_descuento'] AND p_sin_descuento IS NOT TRUE THEN RAISE EXCEPTION 'Falta confirmar que ningún producto tuvo descuento.' USING ERRCODE = 'PU065'; END IF;
    r := public.puntos__acreditar(p_lic, p_venta, 'resolucion', v_wa);
    IF (r->>'ok')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'No se puede acreditar: %.', r->>'motivo' USING ERRCODE = 'PU066'; END IF;
  END IF;
  INSERT INTO public.puntos_resoluciones (venta_id, id_licencia, decision, whatsapp, no_mayorista, sin_descuento, responsable, motivo, evidencia) VALUES (p_venta, p_lic, p_decision, v_wa, p_no_mayorista, p_sin_descuento, btrim(p_responsable), btrim(p_motivo), e);
  RETURN jsonb_build_object('ok', true, 'repetida', false, 'decision', p_decision, 'acreditacion', r);
END $f$;
-- Registra los vencimientos cumplidos (la vigencia NO depende de esto: todas las operaciones comparan la fecha).
CREATE FUNCTION public.puntos_registrar_vencidos(p_id_licencia text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE r record; n int := 0;
BEGIN
  PERFORM public.lacava__h1_puntos_sesion(p_id_licencia);
  IF NOT public.puntos__activo(p_id_licencia) THEN RETURN 0; END IF;
  FOR r IN SELECT id FROM public.puntos_clientes WHERE id_licencia = p_id_licencia AND vence_at <= public.puntos__ahora() ORDER BY id FOR UPDATE SKIP LOCKED LOOP
    PERFORM public.puntos__vencer(r.id, public.puntos__ahora()); n := n + 1;
  END LOOP;
  RETURN n;
END $f$;

-- ---------------------------------------------------------------- CANJES
CREATE FUNCTION public.puntos__clave_usada(p_clave text, p_huella text) RETURNS jsonb LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
DECLARE m public.puntos_transacciones;
BEGIN
  SELECT * INTO m FROM public.puntos_transacciones WHERE op_clave = p_clave;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF m.huella IS DISTINCT FROM p_huella THEN RAISE EXCEPTION 'La clave de operación ya se usó con otros datos. No se registró nada.' USING ERRCODE = 'PU020'; END IF;
  RETURN m.resultado || jsonb_build_object('repetida', true, 'revertido', EXISTS (SELECT 1 FROM public.puntos_transacciones WHERE canje_id = m.id));
END $f$;

CREATE FUNCTION public.puntos__validar_clave(p_clave text) RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $f$
BEGIN
  IF p_clave IS NULL OR p_clave !~ '^pts-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Clave de operación no válida.' USING ERRCODE = 'PU002'; END IF;
END $f$;

-- Descuenta puntos de un cliente: bloquea, vence si corresponde y valida. Devuelve ok=false (y deja registrado el vencimiento) si no hay saldo vigente.
CREATE FUNCTION public.puntos__tomar_cliente(p_lic text, p_wa text, p_puntos int, OUT c public.puntos_clientes, OUT ahora timestamptz, OUT rechazo jsonb)
LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
DECLARE v_venc int;
BEGIN
  SELECT * INTO c FROM public.puntos_clientes WHERE id_licencia = p_lic AND whatsapp = p_wa FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'El cliente no está en el programa de puntos.' USING ERRCODE = 'PU011'; END IF;
  ahora := public.puntos__ahora();
  v_venc := public.puntos__vencer(c.id, ahora);
  SELECT * INTO c FROM public.puntos_clientes WHERE id = c.id;
  IF v_venc <> 0 OR c.vence_at IS NULL THEN
    rechazo := jsonb_build_object('ok', false, 'codigo', 'VENCIDO', 'motivo', 'Este cliente no tiene puntos vigentes: vencieron o el programa se reinició.', 'cliente', public.puntos__json_cliente(c, ahora));
  ELSIF COALESCE(c.puntos_saldo, 0) < p_puntos THEN
    rechazo := jsonb_build_object('ok', false, 'codigo', 'INSUFICIENTE', 'motivo', 'El cliente no tiene suficientes puntos vigentes.', 'cliente', public.puntos__json_cliente(c, ahora));
  END IF;
END $f$;

CREATE FUNCTION public.puntos_canjear_descuento(p_id_licencia text, p_whatsapp text, p_puntos integer, p_op_clave text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE v_huella text; v_prev jsonb; t record; c public.puntos_clientes; v_res jsonb; v_id uuid := gen_random_uuid();
BEGIN
  PERFORM public.lacava__h1_puntos_sesion(p_id_licencia);
  SET LOCAL lock_timeout = '3s';
  PERFORM public.puntos__validar_clave(p_op_clave); PERFORM public.puntos__exigir_activo(p_id_licencia);
  IF p_puntos IS NULL OR p_puntos < 500 OR p_puntos % 500 <> 0 THEN RAISE EXCEPTION 'El canje por descuento es en múltiplos de 500 puntos.' USING ERRCODE = 'PU030'; END IF;
  v_huella := md5(jsonb_build_object('op', 'descuento', 'lic', p_id_licencia, 'wa', p_whatsapp, 'pts', p_puntos)::text);
  v_prev := public.puntos__clave_usada(p_op_clave, v_huella); IF v_prev IS NOT NULL THEN RETURN v_prev; END IF;
  SELECT * INTO t FROM public.puntos__tomar_cliente(p_id_licencia, p_whatsapp, p_puntos);
  v_prev := public.puntos__clave_usada(p_op_clave, v_huella); IF v_prev IS NOT NULL THEN RETURN v_prev; END IF;   -- otro envio con la misma clave termino mientras se esperaba
  IF t.rechazo IS NOT NULL THEN RETURN t.rechazo; END IF;
  UPDATE public.puntos_clientes SET puntos_saldo = puntos_saldo - p_puntos, puntos_canjeados_total = COALESCE(puntos_canjeados_total, 0) + p_puntos, ultima_actividad = t.ahora
   WHERE id = (t.c).id RETURNING * INTO c;
  v_res := jsonb_build_object('ok', true, 'repetida', false, 'canje_id', v_id, 'puntos', p_puntos, 'valor', p_puntos * 16, 'cliente', public.puntos__json_cliente(c, t.ahora));
  INSERT INTO public.puntos_transacciones (id, created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, descripcion, registrado_por, op_clave, huella, ciclo, vence_at, resultado, momento)
  VALUES (v_id, clock_timestamp(), p_id_licencia, p_whatsapp, 'canje', p_puntos, (t.c).puntos_saldo, c.puntos_saldo, 'Canje por $' || to_char(p_puntos * 16, 'FM999,999,990') || ' de descuento', 'admin', p_op_clave, v_huella, c.ciclo, c.vence_at, v_res, t.ahora);
  RETURN v_res;
EXCEPTION
  WHEN lock_not_available OR deadlock_detected THEN RAISE EXCEPTION 'Otra operación está usando los puntos de este cliente. No se registró nada; inténtalo de nuevo.' USING ERRCODE = 'PU050';
  WHEN unique_violation THEN RAISE EXCEPTION 'La clave de operación ya se usó. No se registró nada.' USING ERRCODE = 'PU020';
END $f$;

-- p_items: [{"prod_id":"..","cantidad":n}]. Los puntos y el costo salen de la base; p_puntos_esperados evita canjear a un valor distinto al mostrado.
CREATE FUNCTION public.puntos_canjear_productos(p_id_licencia text, p_whatsapp text, p_items jsonb, p_puntos_esperados integer, p_op_clave text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE v_huella text; v_prev jsonb; t record; c public.puntos_clientes; v_res jsonb; v_id uuid := gen_random_uuid(); it jsonb; v_req jsonb := '{}'; k text; q int; p record;
        v_total bigint := 0; v_costo numeric := 0; v_nombres text := ''; v_venta uuid; v_num int;
BEGIN
  PERFORM public.lacava__h1_puntos_sesion(p_id_licencia);
  SET LOCAL lock_timeout = '3s';
  PERFORM public.puntos__validar_clave(p_op_clave); PERFORM public.puntos__exigir_activo(p_id_licencia);
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'El canje no tiene productos.' USING ERRCODE = 'PU031'; END IF;
  v_huella := md5(jsonb_build_object('op', 'productos', 'lic', p_id_licencia, 'wa', p_whatsapp, 'items', p_items, 'pts', p_puntos_esperados)::text);
  v_prev := public.puntos__clave_usada(p_op_clave, v_huella); IF v_prev IS NOT NULL THEN RETURN v_prev; END IF;
  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    k := it->>'prod_id';
    IF k IS NULL OR COALESCE(it->>'cantidad', '') !~ '^[1-9][0-9]{0,4}$' OR v_req ? k THEN RAISE EXCEPTION 'Producto o cantidad no válidos en el canje.' USING ERRCODE = 'PU031'; END IF;
    v_req := v_req || jsonb_build_object(k, (it->>'cantidad')::int);
  END LOOP;
  PERFORM 1 FROM public.inventario WHERE id_licencia = p_id_licencia AND v_req ? id ORDER BY id FOR UPDATE;
  SELECT * INTO t FROM public.puntos__tomar_cliente(p_id_licencia, p_whatsapp, COALESCE(p_puntos_esperados, 0));
  v_prev := public.puntos__clave_usada(p_op_clave, v_huella); IF v_prev IS NOT NULL THEN RETURN v_prev; END IF;
  IF t.rechazo IS NOT NULL THEN RETURN t.rechazo; END IF;
  FOR k, q IN SELECT key, value::int FROM jsonb_each_text(v_req) ORDER BY key LOOP
    SELECT i.nombre, COALESCE(i.stock, 0) AS stock, COALESCE(i.precio_costo, 0) AS costo,
           COALESCE(cf.valor_puntos, ceil(COALESCE(NULLIF(i.precio_venta, 0), i.precio_costo, 0) / 16)::int) AS pts INTO p
      FROM public.inventario i LEFT JOIN public.canje_puntos_config cf ON cf.id_licencia = p_id_licencia AND cf.producto_id = i.id
     WHERE i.id = k AND i.id_licencia = p_id_licencia;
    IF NOT FOUND OR p.pts <= 0 THEN RAISE EXCEPTION 'Un producto del canje ya no está disponible.' USING ERRCODE = 'PU032'; END IF;
    IF p.stock < q THEN RAISE EXCEPTION 'Stock insuficiente de % (hay %).', p.nombre, p.stock USING ERRCODE = 'PU033'; END IF;
    v_total := v_total + p.pts::bigint * q; v_costo := v_costo + p.costo * q; v_nombres := v_nombres || CASE WHEN v_nombres = '' THEN '' ELSE ', ' END || q || 'x ' || p.nombre;
  END LOOP;
  IF v_total IS DISTINCT FROM p_puntos_esperados::bigint THEN RAISE EXCEPTION 'Los puntos del canje cambiaron (% en pantalla, % en la base). Vuelve a abrir el catálogo.', p_puntos_esperados, v_total USING ERRCODE = 'PU034'; END IF;

  INSERT INTO public.ventas (id_cliente, cliente_nombre, cliente_whatsapp, total, subtotal, descuento, metodo_pago, estado, puntos_ganados, domicilio)
  VALUES (p_id_licencia, COALESCE((t.c).nombre, 'Cliente'), p_whatsapp, 0, 0, 0, 'puntos', 'canje', 0, 0) RETURNING id, numero_venta INTO v_venta, v_num;
  INSERT INTO public.detalle_ventas (venta_id, prod_id, producto_nombre, categoria, cantidad, precio_unitario, precio_total, es_unidad, uds_empaque)
  SELECT v_venta, i.id, i.nombre || ' (CANJE)', COALESCE(i.categoria, 'General'), (v_req->>i.id)::int, 0, 0, false, COALESCE(i.uds_empaque, 1)
    FROM public.inventario i WHERE i.id_licencia = p_id_licencia AND v_req ? i.id;
  UPDATE public.inventario SET stock = COALESCE(stock, 0) - (v_req->>id)::int WHERE id_licencia = p_id_licencia AND v_req ? id;
  IF v_costo > 0 THEN   -- misma fecha (UTC) y etiqueta que el flujo publicado
    INSERT INTO public.gastos (id_licencia, descripcion, valor, categoria, fecha)
    VALUES (p_id_licencia, 'Fidelización - Canje de puntos: ' || v_nombres || ' (cliente: ' || COALESCE((t.c).nombre, '') || ') [canje:' || v_venta || ']', v_costo, 'Fidelización', (t.ahora AT TIME ZONE 'UTC')::date);
  END IF;
  UPDATE public.puntos_clientes SET puntos_saldo = puntos_saldo - v_total::int, puntos_canjeados_total = COALESCE(puntos_canjeados_total, 0) + v_total::int, ultima_actividad = t.ahora
   WHERE id = (t.c).id RETURNING * INTO c;
  v_res := jsonb_build_object('ok', true, 'repetida', false, 'canje_id', v_id, 'venta_id', v_venta, 'numero_venta', v_num, 'puntos', v_total, 'cliente', public.puntos__json_cliente(c, t.ahora));
  INSERT INTO public.puntos_transacciones (id, created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, venta_id, descripcion, registrado_por, op_clave, huella, ciclo, vence_at, resultado, momento)
  VALUES (v_id, clock_timestamp(), p_id_licencia, p_whatsapp, 'canje', v_total::int, (t.c).puntos_saldo, c.puntos_saldo, v_venta, 'Canje: ' || v_nombres, 'admin', p_op_clave, v_huella, c.ciclo, c.vence_at, v_res, t.ahora);
  RETURN v_res;
EXCEPTION
  WHEN lock_not_available OR deadlock_detected THEN RAISE EXCEPTION 'Otra operación está usando estos puntos o productos. No se registró nada; inténtalo de nuevo.' USING ERRCODE = 'PU050';
  WHEN unique_violation THEN RAISE EXCEPTION 'La clave de operación ya se usó. No se registró nada.' USING ERRCODE = 'PU020';
END $f$;

-- Reversion: deshace inventario, venta y gasto como el flujo publicado, conserva el movimiento original y SOLO devuelve puntos si el canje es
-- del ciclo vigente. Nunca cambia vence_at.
CREATE FUNCTION public.puntos_revertir_canje(p_id_licencia text, p_canje_id uuid, p_op_clave text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
DECLARE v_huella text; v_prev jsonb; m public.puntos_transacciones; c public.puntos_clientes; v public.ventas; v_ahora timestamptz; v_dev int := 0; v_ant int := 0; v_lineas jsonb := '[]'; v_sin int := 0; v_res jsonb; v_hay boolean; v_gastos int := 0; v_ref uuid;
BEGIN
  PERFORM public.lacava__h1_puntos_sesion(p_id_licencia);
  SET LOCAL lock_timeout = '3s';
  PERFORM public.puntos__validar_clave(p_op_clave); PERFORM public.puntos__exigir_activo(p_id_licencia);
  v_huella := md5(jsonb_build_object('op', 'revertir', 'lic', p_id_licencia, 'canje', p_canje_id)::text);
  v_prev := public.puntos__clave_usada(p_op_clave, v_huella); IF v_prev IS NOT NULL THEN RETURN v_prev; END IF;
  SELECT * INTO m FROM public.puntos_transacciones WHERE id = p_canje_id AND id_licencia = p_id_licencia AND tipo = 'canje';
  IF NOT FOUND THEN RAISE EXCEPTION 'El canje no existe.' USING ERRCODE = 'PU012'; END IF;
  IF m.venta_id IS NOT NULL THEN
    PERFORM 1 FROM public.inventario WHERE id_licencia = p_id_licencia AND id IN (SELECT prod_id FROM public.detalle_ventas WHERE venta_id = m.venta_id) ORDER BY id FOR UPDATE;
    SELECT * INTO v FROM public.ventas WHERE id = m.venta_id AND id_cliente = p_id_licencia AND estado = 'canje' FOR UPDATE;
  END IF;
  SELECT * INTO c FROM public.puntos_clientes WHERE id_licencia = p_id_licencia AND whatsapp = m.cliente_whatsapp FOR UPDATE;
  v_hay := FOUND;
  v_prev := public.puntos__clave_usada(p_op_clave, v_huella); IF v_prev IS NOT NULL THEN RETURN v_prev; END IF;
  IF EXISTS (SELECT 1 FROM public.puntos_transacciones WHERE canje_id = p_canje_id) THEN RAISE EXCEPTION 'Este canje ya fue revertido.' USING ERRCODE = 'PU013'; END IF;
  v_ahora := public.puntos__ahora();
  IF v_hay THEN
    PERFORM public.puntos__vencer(c.id, v_ahora);
    SELECT * INTO c FROM public.puntos_clientes WHERE id = c.id;
    v_ant := COALESCE(c.puntos_saldo, 0);
    IF m.momento >= c.ciclo_inicio AND c.vence_at > v_ahora THEN v_dev := m.puntos; END IF;
  END IF;
  IF v.id IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('prod_id', prod_id, 'producto', producto_nombre, 'cantidad', cantidad)), '[]'::jsonb) INTO v_lineas FROM public.detalle_ventas WHERE venta_id = v.id;
    UPDATE public.inventario i SET stock = COALESCE(i.stock, 0) + d.n FROM (SELECT prod_id, sum(cantidad)::int AS n FROM public.detalle_ventas WHERE venta_id = v.id GROUP BY prod_id) d
     WHERE i.id = d.prod_id AND i.id_licencia = p_id_licencia;
    SELECT count(*) INTO v_sin FROM public.detalle_ventas d WHERE d.venta_id = v.id AND NOT EXISTS (SELECT 1 FROM public.inventario i WHERE i.id = d.prod_id AND i.id_licencia = p_id_licencia);
    DELETE FROM public.detalle_ventas WHERE venta_id = v.id;
    DELETE FROM public.gastos WHERE id_licencia = p_id_licencia AND strpos(descripcion, '[canje:' || v.id || ']') > 0;
    GET DIAGNOSTICS v_gastos = ROW_COUNT;
  END IF;
  IF v_dev > 0 THEN
    UPDATE public.puntos_clientes SET puntos_saldo = v_ant + v_dev, puntos_canjeados_total = GREATEST(0, COALESCE(puntos_canjeados_total, 0) - v_dev), ultima_actividad = v_ahora WHERE id = c.id RETURNING * INTO c;
  END IF;
  v_res := jsonb_build_object('ok', true, 'repetida', false, 'canje_id', p_canje_id, 'puntos_devueltos', v_dev, 'venta_numero', v.numero_venta, 'lineas', v_lineas, 'lineas_sin_producto', v_sin, 'gastos_revertidos', v_gastos,
                              'cliente', CASE WHEN v_hay THEN public.puntos__json_cliente(c, v_ahora) END);
  -- La devolucion referencia la venta del canje mientras todavia existe (H1 valida las referencias al insertar); si ya no existia, va sin referencia
  -- (el canje original la conserva). La venta se retira DESPUES, en la misma transaccion.
  SELECT id INTO v_ref FROM public.ventas WHERE id = m.venta_id AND id_cliente = p_id_licencia;
  INSERT INTO public.puntos_transacciones (created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, venta_id, descripcion, registrado_por, op_clave, huella, ciclo, canje_id, vence_at, resultado, momento)
  VALUES (clock_timestamp(), p_id_licencia, m.cliente_whatsapp, 'devolucion', v_dev, v_ant, v_ant + v_dev, v_ref,
          'Reversa de canje: ' || COALESCE(m.descripcion, '') || CASE WHEN v_dev = 0 THEN ' (sin devolver ' || m.puntos || ' pts: canje anterior al reinicio o de un ciclo vencido)' ELSE '' END,
          'admin', p_op_clave, v_huella, CASE WHEN v_hay THEN c.ciclo END, p_canje_id, CASE WHEN v_hay THEN c.vence_at END, v_res, v_ahora);
  IF v.id IS NOT NULL THEN DELETE FROM public.ventas WHERE id = v.id; END IF;
  RETURN v_res;
EXCEPTION
  WHEN lock_not_available OR deadlock_detected THEN RAISE EXCEPTION 'Otra operación está usando estos puntos o productos. No se registró nada; inténtalo de nuevo.' USING ERRCODE = 'PU050';
  WHEN unique_violation THEN RAISE EXCEPTION 'Este canje ya fue revertido o la clave ya se usó. No se registró nada.' USING ERRCODE = 'PU013';
END $f$;

-- ---------------------------------------------------------------- PROTECCIONES (inertes hasta el corte)
-- Solo limitan a anon/authenticated escribiendo DIRECTAMENTE (versiones antiguas). Las funciones corren como puntos_ejecutor/cotconv_ejecutor.
CREATE FUNCTION public.puntos__directo(p_lic text) RETURNS boolean LANGUAGE sql VOLATILE SET search_path = public, pg_temp AS $f$
  SELECT current_user IN ('anon', 'authenticated') AND public.puntos__activo(p_lic) $f$;
-- Rechazo de una escritura directa: error normal, sin efectos.
CREATE FUNCTION public.puntos__rechazar(p_msg text) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  RAISE EXCEPTION '%', p_msg USING ERRCODE = 'PU090', DETAIL = 'Actualiza la aplicación (aviso "Actualizar").';
END $f$;

CREATE FUNCTION public.puntos__g_clientes() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Acumulacion de la version antigua (cliente nuevo): no se escribe, pero se responde sin error para que envie su movimiento, que es la evidencia.
    IF public.puntos__directo(NEW.id_licencia) AND NEW.puntos_saldo > 0 AND NEW.puntos_saldo = NEW.puntos_ganados_total AND COALESCE(NEW.puntos_canjeados_total, 0) = 0 AND NEW.num_pedidos = 1 AND NEW.vence_at IS NULL THEN RETURN NULL; END IF;
    IF public.puntos__directo(NEW.id_licencia) AND (COALESCE(NEW.puntos_saldo, 0) <> 0 OR COALESCE(NEW.puntos_ganados_total, 0) <> 0 OR COALESCE(NEW.puntos_canjeados_total, 0) <> 0
       OR NEW.vence_at IS NOT NULL OR NEW.ciclo <> 0 OR NEW.ciclo_inicio IS NOT NULL OR NEW.ultima_compra_elegible IS NOT NULL) THEN
      PERFORM public.puntos__rechazar('El saldo de puntos solo lo modifica el programa de puntos.'); END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Acumulacion de la version antigua (suma a saldo, ganados y pedidos): no se escribe nada y se deja pasar a su movimiento.
    IF public.puntos__directo(OLD.id_licencia) AND NEW.puntos_saldo > COALESCE(OLD.puntos_saldo, 0) AND NEW.puntos_saldo - COALESCE(OLD.puntos_saldo, 0) = NEW.puntos_ganados_total - COALESCE(OLD.puntos_ganados_total, 0)
       AND NEW.num_pedidos = COALESCE(OLD.num_pedidos, 0) + 1 AND NEW.puntos_canjeados_total IS NOT DISTINCT FROM OLD.puntos_canjeados_total AND NEW.whatsapp = OLD.whatsapp AND NEW.vence_at IS NOT DISTINCT FROM OLD.vence_at
       AND NEW.ciclo = OLD.ciclo AND NEW.ciclo_inicio IS NOT DISTINCT FROM OLD.ciclo_inicio THEN RETURN NULL; END IF;
    IF public.puntos__directo(OLD.id_licencia) AND (to_jsonb(NEW) - 'nombre') IS DISTINCT FROM (to_jsonb(OLD) - 'nombre') THEN
      PERFORM public.puntos__rechazar('El saldo de puntos solo lo modifica el programa de puntos.'); END IF;
    RETURN NEW;
  END IF;
  IF public.puntos__activo(OLD.id_licencia) AND (COALESCE(OLD.puntos_saldo, 0) <> 0 OR public.puntos__tiene_movimientos(OLD.id_licencia, OLD.whatsapp)) THEN
    PERFORM public.puntos__rechazar('Este cliente tiene movimientos de puntos: no se puede eliminar.'); END IF;
  RETURN OLD;
END $f$;
CREATE TRIGGER puntos_g_clientes BEFORE INSERT OR UPDATE OR DELETE ON public.puntos_clientes FOR EACH ROW EXECUTE FUNCTION public.puntos__g_clientes();

CREATE FUNCTION public.puntos__g_historial() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.tipo = 'acumulacion' AND NEW.venta_id IS NOT NULL AND public.puntos__directo(NEW.id_licencia) THEN PERFORM set_config('lacava.puntos_reclamo', NEW.id::text, true); RETURN NEW; END IF;   -- lo toma el disparador siguiente
    IF public.puntos__directo(NEW.id_licencia) THEN PERFORM public.puntos__rechazar('Los movimientos de puntos solo los registra el programa de puntos.'); END IF;
    RETURN NEW;
  END IF;
  -- Desde el corte el historial es de solo anadir para TODOS los roles.
  IF public.puntos__activo(OLD.id_licencia) THEN PERFORM public.puntos__rechazar('El historial de puntos no se puede modificar ni borrar.'); END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $f$;
CREATE TRIGGER puntos_g_historial BEFORE INSERT OR UPDATE OR DELETE ON public.puntos_transacciones FOR EACH ROW EXECUTE FUNCTION public.puntos__g_historial();
-- Guarda (solo como evidencia) lo que la version antigua intento acumular de una venta registrada y NO deja crear el movimiento. No acredita nada.
-- Es un disparador: no se puede invocar. Corre despues de puntos_g_historial (orden alfabetico), que es quien marca la fila.
CREATE FUNCTION public.puntos__g_reclamo() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  IF current_setting('lacava.puntos_reclamo', true) IS DISTINCT FROM NEW.id::text THEN RETURN NEW; END IF;
  PERFORM set_config('lacava.puntos_reclamo', '', true);
  UPDATE public.puntos_ventas SET reclamo_whatsapp = NULLIF(btrim(NEW.cliente_whatsapp), ''), reclamo_en = public.puntos__ahora()
   WHERE venta_id = NEW.venta_id AND id_licencia = NEW.id_licencia AND reclamo_en IS NULL AND es_mayorista IS NULL AND cotizacion_id IS NULL;
  RETURN NULL;
END $f$;
CREATE TRIGGER puntos_g_historial_reclamo BEFORE INSERT ON public.puntos_transacciones FOR EACH ROW EXECUTE FUNCTION public.puntos__g_reclamo();

CREATE FUNCTION public.puntos__g_truncar() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  IF public.puntos__activo(NULL) THEN PERFORM public.puntos__rechazar('Los datos de puntos no se pueden vaciar.'); END IF;
  RETURN NULL;
END $f$;
CREATE TRIGGER puntos_g_truncar BEFORE TRUNCATE ON public.puntos_transacciones FOR EACH STATEMENT EXECUTE FUNCTION public.puntos__g_truncar();
CREATE TRIGGER puntos_g_truncar BEFORE TRUNCATE ON public.puntos_clientes FOR EACH STATEMENT EXECUTE FUNCTION public.puntos__g_truncar();

-- Ficha del cliente: se guarda con normalidad, pero su contador "puntos" queda congelado (en cero tras el corte).
CREATE FUNCTION public.puntos__g_fichas() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.puntos__directo(OLD.id_licencia) AND NULLIF(btrim(COALESCE(OLD.whatsapp, '')), '') IS NOT NULL AND public.puntos__tiene_movimientos(OLD.id_licencia, OLD.whatsapp) THEN
      PERFORM public.puntos__rechazar('Este cliente tiene movimientos de puntos: no se puede eliminar.'); END IF;
    RETURN OLD;
  END IF;
  IF public.puntos__directo(NEW.id_licencia) THEN NEW.puntos := CASE WHEN TG_OP = 'INSERT' THEN 0 ELSE OLD.puntos END; END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER puntos_g_fichas BEFORE INSERT OR UPDATE OR DELETE ON public.clientes_frecuentes FOR EACH ROW EXECUTE FUNCTION public.puntos__g_fichas();

-- Ventas de canje: solo las crea y las elimina el programa de puntos. Una venta con puntos acreditados no se elimina.
CREATE FUNCTION public.puntos__g_ventas() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF (NEW.estado = 'canje' OR NEW.metodo_pago = 'puntos') AND public.puntos__directo(NEW.id_cliente) THEN PERFORM public.puntos__rechazar('Los canjes solo los registra el programa de puntos. No se registró nada.'); END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF (OLD.estado = 'canje' OR NEW.estado = 'canje') AND public.puntos__directo(OLD.id_cliente) THEN PERFORM public.puntos__rechazar('Un canje no se edita: se revierte desde Historial de Puntos. No se modificó nada.'); END IF;
    RETURN NEW;
  END IF;
  IF public.puntos__directo(OLD.id_cliente) AND (OLD.estado = 'canje' OR public.puntos__venta_con_movimientos(OLD.id)) THEN
    PERFORM public.puntos__rechazar('Esta venta tiene movimientos de puntos: no se puede eliminar.'); END IF;
  RETURN OLD;
END $f$;
CREATE TRIGGER puntos_g_ventas BEFORE INSERT OR UPDATE OR DELETE ON public.ventas FOR EACH ROW EXECUTE FUNCTION public.puntos__g_ventas();

-- Detalle de una venta de canje: nadie lo escribe directamente (ni insertar, ni cambiar, ni borrar, ni mover lineas hacia o desde un canje).
CREATE FUNCTION public.puntos__g_detalle() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  IF public.puntos__directo(NULL) AND EXISTS (SELECT 1 FROM public.ventas WHERE estado = 'canje' AND id IN (CASE WHEN TG_OP <> 'INSERT' THEN OLD.venta_id END, CASE WHEN TG_OP <> 'DELETE' THEN NEW.venta_id END)) THEN
    PERFORM public.puntos__rechazar('Un canje no se edita: se revierte desde Historial de Puntos. No se modificó nada.'); END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $f$;
CREATE TRIGGER puntos_g_detalle BEFORE INSERT OR UPDATE OR DELETE ON public.detalle_ventas FOR EACH ROW EXECUTE FUNCTION public.puntos__g_detalle();

-- RIESGO ACEPTADO (diseño B): el editor de una pestaña anterior ajusta el inventario ANTES de escribir el detalle, con una escritura igual a la de cualquier
-- venta; la base rechaza el detalle y la venta, pero no puede reconocer ese ajuste. Lo cubre el procedimiento operativo del corte (PUNTOS_30D.md).

-- REGISTRO de cada venta y de su primer detalle, con la hora del servidor y el precio de lista de ese momento.
CREATE FUNCTION public.puntos__g_foto_venta() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  IF NEW.estado IS DISTINCT FROM 'canje' AND public.puntos__activo(NEW.id_cliente) THEN
    INSERT INTO public.puntos_ventas (venta_id, id_licencia, registrada_en, numero_venta, nombre, whatsapp, estado, total, subtotal, descuento, domicilio, puntos_ganados, es_mayorista, cotizacion_id)
    VALUES (NEW.id, NEW.id_cliente, public.puntos__ahora(), NEW.numero_venta, NEW.cliente_nombre, NULLIF(btrim(NEW.cliente_whatsapp), ''), NEW.estado, NEW.total, NEW.subtotal, NEW.descuento, NEW.domicilio, NEW.puntos_ganados, NEW.es_mayorista, NEW.cotizacion_id)
    ON CONFLICT (venta_id) DO NOTHING;
  END IF;
  RETURN NULL;
END $f$;
CREATE TRIGGER puntos_g_foto_venta AFTER INSERT ON public.ventas FOR EACH ROW EXECUTE FUNCTION public.puntos__g_foto_venta();
CREATE FUNCTION public.puntos__g_foto_detalle() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
BEGIN
  UPDATE public.puntos_ventas v SET lineas = COALESCE(v.lineas, x.l), lineas_ultimas = x.l FROM (
    SELECT n.venta_id, jsonb_agg(jsonb_build_object('id', n.id, 'und', COALESCE(n.es_unidad, false), 'prod_id', n.prod_id, 'cantidad', n.cantidad, 'precio', n.precio_unitario, 'total', n.precio_total, 'desc_item', n.desc_item,
             'lista', CASE WHEN NOT COALESCE(n.es_unidad, false) OR COALESCE(i.uds_empaque, 1) = 1 THEN i.precio_venta END)) AS l   -- la unidad suelta de un empaque tiene precio libre: no comprobable
      FROM nuevas n LEFT JOIN public.inventario i ON i.id = n.prod_id GROUP BY n.venta_id) x
   WHERE v.venta_id = x.venta_id AND NOT EXISTS (SELECT 1 FROM public.puntos_transacciones t WHERE t.venta_id = v.venta_id AND t.tipo = 'acumulacion');   -- lo ya acreditado queda fuera
  RETURN NULL;
END $f$;
CREATE TRIGGER puntos_g_foto_detalle AFTER INSERT ON public.detalle_ventas REFERENCING NEW TABLE AS nuevas FOR EACH STATEMENT EXECUTE FUNCTION public.puntos__g_foto_detalle();

CREATE FUNCTION public.puntos__g_gastos() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  IF NEW.descripcion LIKE 'Fidelización - Canje de puntos:%' AND public.puntos__directo(NEW.id_licencia) THEN
    PERFORM public.puntos__rechazar('El gasto de un canje solo lo registra el programa de puntos.'); END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER puntos_g_gastos BEFORE INSERT ON public.gastos FOR EACH ROW EXECUTE FUNCTION public.puntos__g_gastos();

-- Inventario: en la aplicacion publicada SOLO el canje y la reversion antiguos escriben "stock" sin "uds_sueltas" (todo lo demas usa el ajuste
-- atomico, que escribe las dos). Se distingue por las columnas del SET: A marca que viene uds_sueltas; B rechaza stock sin esa marca.
CREATE FUNCTION public.puntos__g_inv_marca() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN PERFORM set_config('lacava.inv_completo', '1', true); RETURN NULL; END $f$;
CREATE FUNCTION public.puntos__g_inv_stock() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN
  IF COALESCE(current_setting('lacava.inv_completo', true), '') <> '1' AND public.puntos__directo(NULL) THEN
    PERFORM public.puntos__rechazar('Esta versión no puede ajustar el inventario de un canje. No se modificó nada.'); END IF;
  RETURN NULL;
END $f$;
CREATE FUNCTION public.puntos__g_inv_limpia() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $f$
BEGIN PERFORM set_config('lacava.inv_completo', '', true); RETURN NULL; END $f$;
CREATE TRIGGER puntos_g_inv_a BEFORE UPDATE OF uds_sueltas ON public.inventario FOR EACH STATEMENT EXECUTE FUNCTION public.puntos__g_inv_marca();
CREATE TRIGGER puntos_g_inv_b BEFORE UPDATE OF stock ON public.inventario FOR EACH STATEMENT EXECUTE FUNCTION public.puntos__g_inv_stock();
CREATE TRIGGER puntos_g_inv_c AFTER UPDATE ON public.inventario FOR EACH STATEMENT EXECUTE FUNCTION public.puntos__g_inv_limpia();

-- ---------------------------------------------------------------- COTIZACIONES: acreditacion DENTRO de convertir_cotizacion_atomica
-- Se parcha el cuerpo instalado (sirve igual para el publicado y para el adaptado de staging) y se guarda el original para revertir exactamente.
DO $cot$
DECLARE f regprocedure := 'public.convertir_cotizacion_atomica(text,uuid,text,timestamptz,jsonb,uuid,jsonb)'::regprocedure; d text; n text; a1 text; a2 text;
BEGIN
  d := pg_get_functiondef(f); n := d;
  a1 := 'IF v_estado <> ''credito'' AND NOT v_desc AND v_wa IS NOT NULL';
  a2 := 'v_res := jsonb_build_object(''ok'', true, ''venta_id'', v_venta_id';
  IF (length(d) - length(replace(d, a1, ''))) / length(a1) <> 1 OR (length(d) - length(replace(d, a2, ''))) / length(a2) <> 1 OR strpos(d, 'puntos__acreditar') > 0 THEN
    RAISE EXCEPTION 'PRECHEQUEO: convertir_cotizacion_atomica no tiene el cuerpo esperado. No se instala.'; END IF;
  n := replace(n, a1, 'IF p_pago ? ''mayorista'' AND jsonb_typeof(p_pago->''mayorista'') <> ''boolean'' THEN RAISE EXCEPTION ''Dato de mayorista no válido.'' USING ERRCODE=''CV040''; END IF;' || chr(10)
    || '  IF NOT COALESCE((p_pago->>''mayorista'')::boolean, false) AND v_estado <> ''credito'' AND NOT v_desc AND v_wa IS NOT NULL');
  n := replace(n, a2, '-- PUNTOS 30D: acredita en esta misma transaccion (una sola vez por venta); si falla, se deshace toda la conversion.' || chr(10)
    || '  IF v_puntos > 0 AND public.puntos__activo(p_id_licencia) THEN' || chr(10)
    || '    IF NOT COALESCE((public.puntos__acreditar(p_id_licencia, v_venta_id, ''cotizacion'')->>''ok'')::boolean, false) THEN' || chr(10)
    || '      RAISE EXCEPTION ''No se pudieron acreditar los puntos de la cotización. No se registró nada.'' USING ERRCODE=''CV070''; END IF;' || chr(10)
    || '  END IF;' || chr(10) || '  ' || a2);
  INSERT INTO public.puntos_instalacion (clave, valor) VALUES ('convertir_original', d), ('convertir_original_md5', md5((SELECT prosrc FROM pg_proc WHERE oid = f)))
    ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, creado = now();
  EXECUTE n;
  INSERT INTO public.puntos_instalacion (clave, valor) VALUES ('convertir_parchado_md5', md5((SELECT prosrc FROM pg_proc WHERE oid = f)))
    ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, creado = now();
END $cot$;

-- ---------------------------------------------------------------- DUEÑOS Y PERMISOS
DO $perm$
-- Permisos EXPLICITOS, nada para PUBLIC:
--  entradas de negocio (puntos_*)  -> authenticated, y anon SOLO sin H1
--  ayudas de disparadores          -> los roles que escriben esas tablas (necesitan EXECUTE para que sus escrituras sigan funcionando)
--  acreditacion                    -> cotconv_ejecutor
--  consultas y resolucion internas -> solo el administrador que instala
--  todo lo demas                   -> nadie salvo puntos_ejecutor (dueño)
DECLARE
  r record; g record;
  v_h1 boolean := EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = 'licencia_actual');
  v_ayudas constant text[] := ARRAY['puntos__directo', 'puntos__rechazar', 'puntos__activo', 'puntos__tiene_movimientos', 'puntos__venta_con_movimientos'];
  v_tablas constant regclass[] := ARRAY['public.ventas', 'public.detalle_ventas', 'public.inventario', 'public.gastos', 'public.clientes_frecuentes', 'public.puntos_clientes', 'public.puntos_transacciones']::regclass[];
  v_escritores text;
BEGIN
  SELECT string_agg(quote_ident(x.rol), ', ' ORDER BY x.rol) INTO v_escritores FROM (
    SELECT rolname::text AS rol FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role', 'cotconv_ejecutor', current_user)
    UNION SELECT o.rolname::text FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a JOIN pg_roles o ON o.oid = a.grantee
      WHERE c.oid = ANY (v_tablas) AND a.privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')
    UNION SELECT o.rolname::text FROM pg_attribute t CROSS JOIN LATERAL aclexplode(t.attacl) a JOIN pg_roles o ON o.oid = a.grantee
      WHERE t.attrelid = ANY (v_tablas) AND a.privilege_type IN ('INSERT', 'UPDATE')) x
   WHERE x.rol <> 'puntos_ejecutor' AND NOT (v_h1 AND x.rol = 'anon');
  GRANT EXECUTE ON FUNCTION public.lacava__h1_puntos_sesion(text) TO puntos_ejecutor;
  FOR r IN SELECT oid, oid::regprocedure AS f, proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'puntos\_%' LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO puntos_ejecutor', r.f);
    -- Se retira TODO lo concedido (incluido PUBLIC y los privilegios por defecto) y despues se concede solo lo necesario.
    FOR g IN SELECT DISTINCT a.grantee, o.rolname FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
               LEFT JOIN pg_roles o ON o.oid = a.grantee WHERE p.oid = r.oid AND a.grantee <> p.proowner LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', r.f, CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(g.rolname) END);
    END LOOP;
    IF r.proname NOT LIKE 'puntos\_\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.f, CASE WHEN v_h1 THEN 'authenticated' ELSE 'anon, authenticated' END);
    ELSIF r.proname = ANY (v_ayudas) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', r.f, v_escritores);
    ELSIF r.proname = 'puntos__acreditar' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO cotconv_ejecutor', r.f);
    ELSIF r.proname IN ('puntos__resolver_venta', 'puntos__por_revisar', 'puntos__pendientes') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', r.f, current_user);
    END IF;
  END LOOP;
END $perm$;
REVOKE CREATE ON SCHEMA public FROM puntos_ejecutor, cotconv_ejecutor;
DO $rm$ BEGIN
  EXECUTE format('REVOKE puntos_ejecutor FROM %I', current_user);
  EXECUTE format('REVOKE cotconv_ejecutor FROM %I', current_user);
END $rm$;

-- ---------------------------------------------------------------- VERIFICACION (si algo no cumple, se deshace TODO)
DO $post$
DECLARE r record; x text; t text; q text;
  v_h1 boolean := EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app' AND p.proname = 'licencia_actual');
  v_ayudas constant text[] := ARRAY['puntos__directo', 'puntos__rechazar', 'puntos__activo', 'puntos__tiene_movimientos', 'puntos__venta_con_movimientos'];
  v_entrada boolean; v_espera boolean;
BEGIN
  FOR r IN SELECT oid, oid::regprocedure::text AS f, proname, prosecdef, proowner::regrole::text AS d, proconfig FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'puntos\_%' LOOP
    IF r.d <> 'puntos_ejecutor' THEN RAISE EXCEPTION 'VERIFICACION: % debe pertenecer a puntos_ejecutor', r.f; END IF;
    IF NOT COALESCE(r.proconfig @> ARRAY['search_path=public, pg_temp'], false) THEN RAISE EXCEPTION 'VERIFICACION: % sin search_path fijo', r.f; END IF;
    IF has_function_privilege('public', r.oid, 'EXECUTE') THEN RAISE EXCEPTION 'VERIFICACION: PUBLIC no debe ejecutar %', r.f; END IF;
    v_entrada := r.proname NOT LIKE 'puntos\_\_%';
    IF v_entrada AND NOT r.prosecdef THEN RAISE EXCEPTION 'VERIFICACION: % debe ser SECURITY DEFINER', r.f; END IF;
    -- Permisos EFECTIVOS de los roles de la aplicacion.
    FOREACH q IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      v_espera := (v_entrada OR r.proname = ANY (v_ayudas)) AND NOT (v_h1 AND q = 'anon');
      IF has_function_privilege(q, r.oid, 'EXECUTE') IS DISTINCT FROM v_espera THEN
        RAISE EXCEPTION 'VERIFICACION: % % debe ejecutar %', q, CASE WHEN v_espera THEN 'SI' ELSE 'NO' END, r.f; END IF;
    END LOOP;
    IF to_regrole('service_role') IS NOT NULL AND has_function_privilege('service_role', r.oid, 'EXECUTE') AND NOT r.proname = ANY (v_ayudas) THEN
      RAISE EXCEPTION 'VERIFICACION: service_role no debe ejecutar %', r.f; END IF;
  END LOOP;
  FOREACH q IN ARRAY ARRAY['public', 'anon', 'authenticated'] LOOP
    IF has_function_privilege(q, 'public.lacava__h1_puntos_sesion(text)', 'EXECUTE') THEN RAISE EXCEPTION 'VERIFICACION: % no debe ejecutar la ayuda de sesion', q; END IF;
  END LOOP;
  IF NOT has_function_privilege('puntos_ejecutor', 'public.lacava__h1_puntos_sesion(text)', 'EXECUTE') THEN RAISE EXCEPTION 'VERIFICACION: el programa debe poder verificar la sesion'; END IF;
  FOREACH x IN ARRAY ARRAY['public.puntos__resolver_venta(text,uuid,text,text,boolean,boolean,text,text)', 'public.puntos__por_revisar(text)', 'public.puntos__pendientes(text)'] LOOP
    IF NOT has_function_privilege(current_user, x, 'EXECUTE') THEN RAISE EXCEPTION 'VERIFICACION: el administrador debe poder ejecutar %', x; END IF;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['puntos_programa','puntos_reinicios','puntos_reinicio_saldos','puntos_instalacion','puntos_ventas','puntos_resoluciones'] LOOP
    FOREACH x IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
      IF has_table_privilege('anon', 'public.'||t, x) OR has_table_privilege('authenticated', 'public.'||t, x) THEN RAISE EXCEPTION 'VERIFICACION: anon/authenticated no deben tener % sobre %', x, t; END IF;
    END LOOP; END LOOP;
  IF has_schema_privilege('puntos_ejecutor', 'public', 'CREATE') OR has_schema_privilege('cotconv_ejecutor', 'public', 'CREATE') THEN RAISE EXCEPTION 'VERIFICACION: los roles ejecutores no deben tener CREATE'; END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.roleid IN ('puntos_ejecutor'::regrole, 'cotconv_ejecutor'::regrole) AND m.member = current_user::regrole
      AND (current_setting('server_version_num')::int < 160000 OR COALESCE((to_jsonb(m)->>'set_option')::boolean, true) OR COALESCE((to_jsonb(m)->>'inherit_option')::boolean, true))) THEN
    RAISE EXCEPTION 'VERIFICACION: quedo una membresia temporal'; END IF;
  IF (SELECT proowner::regrole::text FROM pg_proc WHERE oid = 'public.convertir_cotizacion_atomica(text,uuid,text,timestamptz,jsonb,uuid,jsonb)'::regprocedure) <> 'cotconv_ejecutor' THEN
    RAISE EXCEPTION 'VERIFICACION: convertir_cotizacion_atomica cambio de dueño'; END IF;
END $post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
