-- PROGRAMA DE PUNTOS 30 DIAS — REVERSION DE LA ESTRUCTURA. Solo con autorizacion expresa de Michel.
-- Se rechaza si el corte esta activo (quitaria las protecciones): antes, PUNTOS_30D_REVERTIR_CORTE.sql.
-- Retira funciones, disparadores, politicas y rol, y restaura EXACTAMENTE la conversion de cotizaciones guardada al instalar.
-- Conserva columnas, indices y tablas de evidencia (aditivas e inertes): la pantalla nueva escribe ventas.es_mayorista y detalle_ventas.desc_item.
-- Publicar antes la version anterior de la pantalla.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $pre$ BEGIN
  IF to_regclass('public.puntos_programa') IS NULL THEN RAISE EXCEPTION 'REVERTIR: no está instalado.'; END IF;
  IF EXISTS (SELECT 1 FROM public.puntos_programa) THEN RAISE EXCEPTION 'REVERTIR: el corte está activo. No se modificó nada.'; END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.convertir_cotizacion_atomica(text,uuid,text,timestamptz,jsonb,uuid,jsonb)'::regprocedure) IS DISTINCT FROM (SELECT valor FROM public.puntos_instalacion WHERE clave = 'convertir_parchado_md5') THEN
    RAISE EXCEPTION 'REVERTIR: convertir_cotizacion_atomica cambió después de la instalación. No se modificó nada.'; END IF;
  IF current_setting('server_version_num')::int >= 160000 THEN
    EXECUTE format('GRANT puntos_ejecutor TO %I WITH SET TRUE, INHERIT TRUE', current_user);
    EXECUTE format('GRANT cotconv_ejecutor TO %I WITH SET TRUE, INHERIT TRUE', current_user);
  ELSE EXECUTE format('GRANT puntos_ejecutor, cotconv_ejecutor TO %I', current_user); END IF;
END $pre$;
DO $des$ DECLARE r record; BEGIN
  EXECUTE (SELECT valor FROM public.puntos_instalacion WHERE clave = 'convertir_original');
  FOR r IN SELECT tgname, tgrelid::regclass AS t FROM pg_trigger WHERE tgname LIKE 'puntos\_g\_%' LOOP EXECUTE format('DROP TRIGGER %I ON %s', r.tgname, r.t); END LOOP;
  FOR r IN SELECT polname, polrelid::regclass AS t FROM pg_policy WHERE polname LIKE 'puntos\_ejecutor\_%' LOOP EXECUTE format('DROP POLICY %I ON %s', r.polname, r.t); END LOOP;
  FOR r IN SELECT oid::regprocedure AS f FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'puntos\_%' LOOP EXECUTE format('DROP FUNCTION %s', r.f); END LOOP;
  DROP FUNCTION IF EXISTS public.lacava__h1_puntos_sesion(text);
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.convertir_cotizacion_atomica(text,uuid,text,timestamptz,jsonb,uuid,jsonb)'::regprocedure) IS DISTINCT FROM (SELECT valor FROM public.puntos_instalacion WHERE clave = 'convertir_original_md5') THEN
    RAISE EXCEPTION 'REVERTIR: la conversión de cotizaciones no quedó idéntica. No se modificó nada.'; END IF;
END $des$;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM puntos_ejecutor;
REVOKE ALL (stock) ON public.inventario FROM puntos_ejecutor;
REVOKE ALL (lineas, lineas_ultimas, reclamo_whatsapp, reclamo_en) ON public.puntos_ventas FROM puntos_ejecutor;
REVOKE ALL (puntos_ganados) ON public.ventas FROM puntos_ejecutor;
REVOKE ALL (puntos_saldo, puntos_ganados_total, puntos_canjeados_total, total_compras, num_pedidos, ultima_compra, ultima_actividad, ultima_compra_elegible, vence_at, ciclo, ciclo_inicio) ON public.puntos_clientes FROM puntos_ejecutor;
REVOKE ALL ON SEQUENCE public.ventas_numero_venta_seq FROM puntos_ejecutor;
REVOKE ALL ON SCHEMA public FROM puntos_ejecutor;
DROP ROLE puntos_ejecutor;
DO $rm$ BEGIN EXECUTE format('REVOKE cotconv_ejecutor FROM %I', current_user); END $rm$;
NOTIFY pgrst, 'reload schema';
COMMIT;
