-- PROGRAMA DE PUNTOS 30 DIAS — VERIFICACION. Solo lectura y solo agregados (sin datos de clientes). Requiere PUNTOS_30D_INSTALAR.sql.
BEGIN TRANSACTION READ ONLY;
SELECT 'INSTALADO|funciones=' || (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'puntos\_%' AND proowner = 'puntos_ejecutor'::regrole)
    || '|disparadores_activos=' || (SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'puntos\_g\_%' AND tgenabled = 'O')
    || '|cotizaciones=' || (SELECT CASE WHEN md5(p.prosrc) = (SELECT valor FROM public.puntos_instalacion WHERE clave = 'convertir_parchado_md5') THEN 'acredita' ELSE 'DISTINTA' END FROM pg_proc p WHERE p.oid = 'public.convertir_cotizacion_atomica(text,uuid,text,timestamptz,jsonb,uuid,jsonb)'::regprocedure);
SELECT 'PROGRAMA|' || COALESCE((SELECT 'ACTIVO|clave=' || clave || '|corte_bogota=' || to_char(corte AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI') FROM public.puntos_programa WHERE id_licencia = 'lacava'), 'INACTIVO');
SELECT 'REINICIO|' || clave || '|clientes=' || clientes || '|saldo_total=' || saldo_total || '|fichas=' || fichas || '|fichas_total=' || fichas_total || '|historial_previo=' || tx_previas
    || '|movimientos_reinicio=' || (SELECT count(*) FROM public.puntos_transacciones t WHERE t.op_clave LIKE r.clave || ':%' AND t.tipo = 'reinicio')
    || '|copia_programa=' || (SELECT COALESCE(sum(saldo_anterior), 0) FROM public.puntos_reinicio_saldos s WHERE s.clave = r.clave AND origen = 'programa')
    || '|copia_fichas=' || (SELECT COALESCE(sum(saldo_anterior), 0) FROM public.puntos_reinicio_saldos s WHERE s.clave = r.clave AND origen = 'ficha') FROM public.puntos_reinicios r;
SELECT 'SALDOS|programa_distinto_de_cero=' || count(*) FILTER (WHERE puntos_saldo IS DISTINCT FROM 0) || '|total=' || COALESCE(sum(puntos_saldo), 0)
    || '|con_saldo_sin_fecha=' || count(*) FILTER (WHERE puntos_saldo > 0 AND vence_at IS NULL) || '|negativos=' || count(*) FILTER (WHERE puntos_saldo < 0)
    || '|vencidos_por_registrar=' || count(*) FILTER (WHERE vence_at <= clock_timestamp()) FROM public.puntos_clientes WHERE id_licencia = 'lacava';
SELECT 'FICHAS|distintas_de_cero=' || count(*) FILTER (WHERE puntos IS DISTINCT FROM 0) FROM public.clientes_frecuentes WHERE id_licencia = 'lacava';
SELECT 'DESDE_EL_CORTE|' || COALESCE(string_agg(tipo || '=' || n, ', ' ORDER BY tipo), 'sin movimientos') FROM (SELECT t.tipo, count(*) n FROM public.puntos_transacciones t JOIN public.puntos_programa p USING (id_licencia)
   WHERE t.created_at >= p.corte GROUP BY t.tipo) x;
SELECT 'ACREDITACIONES|pendientes_version_nueva=' || jsonb_array_length(public.puntos__pendientes('lacava')) || '|por_revisar=' || jsonb_array_length(public.puntos__por_revisar('lacava')) || '|por_revisar_completas=' || (SELECT count(*) FROM jsonb_array_elements(public.puntos__por_revisar('lacava')) x WHERE x->>'estado' = 'COMPLETA') || '|resueltas=' || (SELECT count(*) FROM public.puntos_resoluciones);
ROLLBACK;
