-- ENSAYO EN SECO, parte 2: la estructura recien instalada es INERTE (no cambia saldos ni opera).
DO $x$
DECLARE a record; v_uid uuid; v_cod text;
BEGIN
  SELECT * INTO a FROM ensayo_antes; SELECT user_id INTO v_uid FROM ensayo_sesion;
  IF EXISTS (SELECT 1 FROM public.puntos_programa) THEN RAISE EXCEPTION 'ENSAYO inerte: el programa no deberia estar activo'; END IF;
  IF (SELECT COALESCE(sum(puntos_saldo), 0) FROM public.puntos_clientes WHERE id_licencia = 'lacava') <> a.saldo OR (SELECT count(*) FROM public.puntos_transacciones) <> a.movimientos THEN
    RAISE EXCEPTION 'ENSAYO inerte: cambiaron saldos o movimientos'; END IF;
  IF strpos(pg_get_functiondef('public.convertir_cotizacion_atomica(text,uuid,text,timestamptz,jsonb,uuid,jsonb)'::regprocedure), 'puntos__acreditar') = 0
     OR strpos(pg_get_functiondef('public.convertir_cotizacion_atomica(text,uuid,text,timestamptz,jsonb,uuid,jsonb)'::regprocedure), 'lacava__h1_conv_sesion') = 0 THEN
    RAISE EXCEPTION 'ENSAYO inerte: la conversion no conserva la sesion H1 junto con la acreditacion'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    PERFORM public.puntos_canjear_descuento('lacava', '0000300001', 500, 'pts-00000000-0000-4000-8000-000000000001');
    v_cod := 'sin error';
  EXCEPTION WHEN OTHERS THEN v_cod := SQLSTATE; END;
  EXECUTE 'RESET ROLE';
  IF v_cod <> 'PU001' THEN RAISE EXCEPTION 'ENSAYO inerte: se esperaba PU001 y se obtuvo %', v_cod; END IF;
  INSERT INTO ensayo_resultado (paso, detalle) VALUES ('INERTE', 'saldos_intactos=si,canje=PU001,conversion=parchada_con_sesion');
  -- Permisos EFECTIVOS sobre un staging con H1: anon y PUBLIC no ejecutan nada de Puntos; authenticated solo las entradas y las ayudas de disparador.
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND (proname LIKE 'puntos\_%' OR proname = 'lacava__h1_puntos_sesion')
       AND (has_function_privilege('anon', oid, 'EXECUTE') OR has_function_privilege('public', oid, 'EXECUTE'))) THEN
    RAISE EXCEPTION 'ENSAYO permisos: anon o PUBLIC pueden ejecutar funciones de Puntos'; END IF;
  IF (SELECT array_agg(proname::text ORDER BY proname::text COLLATE "C") FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'puntos\_%' AND has_function_privilege('authenticated', oid, 'EXECUTE'))
     IS DISTINCT FROM ARRAY['puntos__activo', 'puntos__directo', 'puntos__rechazar', 'puntos__tiene_movimientos', 'puntos__venta_con_movimientos', 'puntos_acreditar_venta',
       'puntos_canjear_descuento', 'puntos_canjear_productos', 'puntos_consultar', 'puntos_pendientes', 'puntos_por_revisar', 'puntos_registrar_vencidos', 'puntos_revertir_canje'] THEN
    RAISE EXCEPTION 'ENSAYO permisos: authenticated ejecuta un conjunto distinto del esperado'; END IF;
  INSERT INTO ensayo_resultado (paso, detalle) VALUES ('PERMISOS', 'anon=0,PUBLIC=0,authenticated=8_entradas+5_ayudas_de_disparador');
END $x$;
