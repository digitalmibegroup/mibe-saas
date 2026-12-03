-- ENSAYO EN SECO, parte 3: despues del corte. Las llamadas de negocio se hacen como AUTHENTICATED con la sesion del perfil H1 (nunca anon).
DO $x$
DECLARE a record; r record;
BEGIN
  SELECT * INTO a FROM ensayo_antes; SELECT * INTO r FROM public.puntos_reinicios;
  IF r.clientes <> a.clientes OR r.saldo_total <> a.saldo OR r.fichas <> a.fichas OR r.fichas_total <> a.fichas_total THEN RAISE EXCEPTION 'ENSAYO corte: los totales copiados no coinciden'; END IF;
  IF EXISTS (SELECT 1 FROM public.puntos_clientes WHERE id_licencia = 'lacava' AND puntos_saldo IS DISTINCT FROM 0) OR EXISTS (SELECT 1 FROM public.clientes_frecuentes WHERE id_licencia = 'lacava' AND puntos IS DISTINCT FROM 0) THEN
    RAISE EXCEPTION 'ENSAYO corte: quedo algun saldo'; END IF;
  IF (SELECT count(*) FROM public.puntos_transacciones WHERE tipo = 'reinicio') <> a.clientes THEN RAISE EXCEPTION 'ENSAYO corte: movimientos de reinicio distintos'; END IF;
  IF a.historial <> (SELECT md5(COALESCE(string_agg(concat_ws('~', id, created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, venta_id, valor_venta, descripcion, registrado_por), '|' ORDER BY id), '')) FROM public.puntos_transacciones WHERE tipo <> 'reinicio') THEN
    RAISE EXCEPTION 'ENSAYO corte: el historial anterior cambio'; END IF;
  INSERT INTO ensayo_resultado (paso, detalle) VALUES ('CORTE', 'clientes_en_cero=' || r.clientes || ',puntos=' || r.saldo_total || ',fichas_en_cero=' || r.fichas || ',puntos_fichas=' || r.fichas_total || ',historial_previo=intacto');
END $x$;

DO $x$
DECLARE v_uid uuid; v_ficha uuid; v_venta uuid; v_cot uuid; v_ver timestamptz; v_canje jsonb; v_rev jsonb; r jsonb; r2 jsonb; v_clave text; v_conv text; v_vence timestamptz; v_cod text; n int; v_num int;
BEGIN
  SELECT user_id INTO v_uid FROM ensayo_sesion;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);

  -- Datos ficticios, como los crearia la aplicacion con sesion
  EXECUTE 'SET LOCAL ROLE authenticated';
  INSERT INTO public.inventario (id, nombre, categoria, precio_venta, precio_costo, stock, uds_sueltas, uds_empaque, id_licencia) VALUES
    ('ens-pts-ron', 'Ron (ENSAYO PUNTOS)', 'Ensayo puntos', 80000, 50000, 30, 0, 1, 'lacava'), ('ens-pts-vino', 'Vino (ENSAYO PUNTOS)', 'Ensayo puntos', 8000, 5000, 20, 0, 1, 'lacava');
  INSERT INTO public.canje_puntos_config (id_licencia, producto_id, valor_puntos) VALUES ('lacava', 'ens-pts-vino', 500);
  INSERT INTO public.clientes_frecuentes (id_licencia, nombre, whatsapp) VALUES ('lacava', 'ENSAYO PUNTOS A', '0000300001') RETURNING id INTO v_ficha;

  -- COMPRA elegible de caja: inventario, venta, detalle y acreditacion
  UPDATE public.inventario SET stock = 20, uds_sueltas = 0 WHERE id = 'ens-pts-ron';
  INSERT INTO public.ventas (id_cliente, cliente_nombre, cliente_whatsapp, total, subtotal, descuento, metodo_pago, estado, puntos_ganados, es_mayorista)
    VALUES ('lacava', 'ENSAYO PUNTOS A', '0000300001', 800000, 800000, 0, 'efectivo', 'completada', 1000, false) RETURNING id INTO v_venta;
  INSERT INTO public.detalle_ventas (venta_id, prod_id, producto_nombre, categoria, cantidad, precio_unitario, precio_total, es_unidad, uds_empaque, desc_item)
    VALUES (v_venta, 'ens-pts-ron', 'Ron (ENSAYO PUNTOS)', 'Ensayo puntos', 10, 80000, 800000, false, 1, 0);
  r := public.puntos_acreditar_venta('lacava', v_venta); r2 := public.puntos_acreditar_venta('lacava', v_venta);
  IF (r->>'ok')::boolean IS NOT TRUE OR (r->>'puntos')::int <> 1000 OR (r2->>'repetida')::boolean IS NOT TRUE OR (r2->'cliente'->>'puntos_saldo')::int <> 1000 THEN RAISE EXCEPTION 'ENSAYO compra: % / %', r, r2; END IF;
  EXECUTE 'RESET ROLE';
  IF (SELECT p.vence_at - v.registrada_en FROM public.puntos_clientes p, public.puntos_ventas v WHERE p.whatsapp = '0000300001' AND v.venta_id = v_venta) <> make_interval(hours => 720) THEN RAISE EXCEPTION 'ENSAYO compra: la vigencia no es de 720 horas'; END IF;
  IF (SELECT costo_registrado FROM public.detalle_ventas WHERE venta_id = v_venta) IS NOT TRUE THEN RAISE EXCEPTION 'ENSAYO compra: no actuo el disparador de costo de v5'; END IF;
  INSERT INTO ensayo_resultado (paso, detalle) VALUES ('COMPRA', 'puntos=1000,reintento=sin_duplicar,vigencia=720h,costo_v5=registrado');

  -- COTIZACION elegible convertida con su RPC (sesion H1), con reintento
  EXECUTE 'SET LOCAL ROLE authenticated';
  INSERT INTO public.cotizaciones (id_licencia, numero_local, numero, cliente_nombre, cliente_whatsapp, estado, items, total, fecha_creacion)
    VALUES ('lacava', 900000000001, 900001, 'ENSAYO PUNTOS A', '0000300001', 'aprobada', '[{"prod_id":"ens-pts-ron","nombre":"Ron (ENSAYO PUNTOS)","cantidad":1,"precio_unitario":80000,"precio_total":80000,"tipo":"und","_precioBase":80000,"descItem":0}]'::jsonb, 80000, now())
    RETURNING id, updated_at INTO v_cot, v_ver;
  v_conv := 'conv-' || gen_random_uuid();
  r := public.convertir_cotizacion_atomica('lacava', v_cot, v_conv, v_ver, '{"tipo":"efectivo","total_esperado":80000}'::jsonb, v_ficha, '{}'::jsonb);
  r2 := public.convertir_cotizacion_atomica('lacava', v_cot, v_conv, v_ver, '{"tipo":"efectivo","total_esperado":80000}'::jsonb, v_ficha, '{}'::jsonb);
  EXECUTE 'RESET ROLE';
  IF (r->>'puntos_ganados')::int <> 100 OR (r2->>'repetida')::boolean IS NOT TRUE OR r2->>'venta_id' <> r->>'venta_id' THEN RAISE EXCEPTION 'ENSAYO cotizacion: % / %', r, r2; END IF;
  SELECT puntos_saldo, vence_at INTO n, v_vence FROM public.puntos_clientes WHERE whatsapp = '0000300001';
  IF n <> 1100 OR (SELECT count(*) FROM public.puntos_transacciones WHERE cliente_whatsapp = '0000300001' AND tipo = 'acumulacion') <> 2 OR (SELECT stock FROM public.inventario WHERE id = 'ens-pts-ron') <> 19
     OR (SELECT estado FROM public.cotizaciones WHERE id = v_cot) <> 'convertida' OR v_vence <= (SELECT registrada_en + make_interval(hours => 720) FROM public.puntos_ventas WHERE venta_id = v_venta) THEN
    RAISE EXCEPTION 'ENSAYO cotizacion: saldo %, o estado incoherente', n; END IF;
  INSERT INTO ensayo_resultado (paso, detalle) VALUES ('COTIZACION', 'puntos=100,saldo=1100,renueva=si,reintento=sin_duplicar,inventario=descontado');

  -- CANJE de producto, con reintento
  v_clave := 'pts-' || gen_random_uuid();
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_canje := public.puntos_canjear_productos('lacava', '0000300001', '[{"prod_id":"ens-pts-vino","cantidad":1}]'::jsonb, 500, v_clave);
  r2 := public.puntos_canjear_productos('lacava', '0000300001', '[{"prod_id":"ens-pts-vino","cantidad":1}]'::jsonb, 500, v_clave);
  EXECUTE 'RESET ROLE';
  IF (v_canje->>'ok')::boolean IS NOT TRUE OR (r2->>'repetida')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'ENSAYO canje: % / %', v_canje, r2; END IF;
  IF (SELECT puntos_saldo FROM public.puntos_clientes WHERE whatsapp = '0000300001') <> 600 OR (SELECT stock FROM public.inventario WHERE id = 'ens-pts-vino') <> 19
     OR (SELECT count(*) FROM public.ventas WHERE id = (v_canje->>'venta_id')::uuid AND estado = 'canje' AND total = 0) <> 1 OR (SELECT count(*) FROM public.detalle_ventas WHERE venta_id = (v_canje->>'venta_id')::uuid) <> 1
     OR (SELECT count(*) FROM public.gastos WHERE strpos(descripcion, '[canje:' || (v_canje->>'venta_id') || ']') > 0 AND valor = 5000 AND id_licencia = 'lacava') <> 1 THEN RAISE EXCEPTION 'ENSAYO canje: efectos incompletos'; END IF;
  INSERT INTO ensayo_resultado (paso, detalle) VALUES ('CANJE', 'saldo=600,venta=canje,detalle=1,inventario=19,gasto=5000,reintento=sin_duplicar');

  -- REVERSION del canje por producto, con reintento
  v_clave := 'pts-' || gen_random_uuid();
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_rev := public.puntos_revertir_canje('lacava', (v_canje->>'canje_id')::uuid, v_clave);
  r2 := public.puntos_revertir_canje('lacava', (v_canje->>'canje_id')::uuid, v_clave);
  EXECUTE 'RESET ROLE';
  IF (v_rev->>'puntos_devueltos')::int IS DISTINCT FROM 500 OR (r2->>'repetida')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'ENSAYO reversion: % / %', v_rev, r2; END IF;
  IF (SELECT puntos_saldo FROM public.puntos_clientes WHERE whatsapp = '0000300001') <> 1100 OR (SELECT vence_at FROM public.puntos_clientes WHERE whatsapp = '0000300001') <> v_vence OR (SELECT stock FROM public.inventario WHERE id = 'ens-pts-vino') <> 20
     OR EXISTS (SELECT 1 FROM public.ventas WHERE id = (v_canje->>'venta_id')::uuid) OR EXISTS (SELECT 1 FROM public.detalle_ventas WHERE venta_id = (v_canje->>'venta_id')::uuid)
     OR EXISTS (SELECT 1 FROM public.gastos WHERE strpos(descripcion, '[canje:' || (v_canje->>'venta_id') || ']') > 0)
     OR (SELECT count(*) FROM public.puntos_transacciones WHERE id = (v_canje->>'canje_id')::uuid AND tipo = 'canje' AND venta_id = (v_canje->>'venta_id')::uuid) <> 1
     OR (SELECT count(*) FROM public.puntos_transacciones WHERE canje_id = (v_canje->>'canje_id')::uuid AND tipo = 'devolucion' AND puntos = 500 AND venta_id = (v_canje->>'venta_id')::uuid) <> 1 THEN
    RAISE EXCEPTION 'ENSAYO reversion: efectos incompletos o duplicados'; END IF;
  INSERT INTO ensayo_resultado (paso, detalle) VALUES ('REVERSION', 'devueltos=500,saldo=1100,vigencia=sin_cambio,inventario=restaurado,venta_y_gasto=retirados,canje_original=conservado,reintento=sin_duplicar');

  -- Canje por descuento y su reversion (no tiene venta asociada)
  SELECT puntos_saldo INTO n FROM public.puntos_clientes WHERE whatsapp = '0000300001';
  EXECUTE 'SET LOCAL ROLE authenticated';
  v_canje := public.puntos_canjear_descuento('lacava', '0000300001', 500, 'pts-' || gen_random_uuid());
  v_rev := public.puntos_revertir_canje('lacava', (v_canje->>'canje_id')::uuid, 'pts-' || gen_random_uuid());
  EXECUTE 'RESET ROLE';
  IF (v_canje->>'ok')::boolean IS NOT TRUE OR (v_rev->>'puntos_devueltos')::int <> 500 OR (SELECT puntos_saldo FROM public.puntos_clientes WHERE whatsapp = '0000300001') <> n
     OR (SELECT vence_at FROM public.puntos_clientes WHERE whatsapp = '0000300001') <> v_vence THEN RAISE EXCEPTION 'ENSAYO descuento: % / %', v_canje, v_rev; END IF;
  INSERT INTO ensayo_resultado (paso, detalle) VALUES ('DESCUENTO', 'canje_y_reversion=correctos,saldo=' || n || ',vigencia=sin_cambio');

  -- Escritura directa de saldo con sesion: rechazada
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN UPDATE public.puntos_clientes SET puntos_saldo = 5000 WHERE whatsapp = '0000300001'; v_cod := 'sin error'; EXCEPTION WHEN OTHERS THEN v_cod := SQLSTATE; END;
  EXECUTE 'RESET ROLE';
  IF v_cod <> 'PU090' THEN RAISE EXCEPTION 'ENSAYO proteccion: se esperaba PU090 y se obtuvo %', v_cod; END IF;
  INSERT INTO ensayo_resultado (paso, detalle) VALUES ('PROTECCION', 'escritura_directa=PU090');

  -- SESION H1: sin perfil, otra licencia y anon no consultan ni operan. El administrador conserva sus consultas internas.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  FOREACH v_conv IN ARRAY ARRAY[$q$public.puntos_consultar('lacava')$q$, $q$public.puntos_pendientes('lacava')$q$, $q$public.puntos_por_revisar('lacava')$q$, $q$public.puntos_registrar_vencidos('lacava')$q$,
      $q$public.puntos_acreditar_venta('lacava', gen_random_uuid())$q$, $q$public.puntos_canjear_descuento('lacava', '0000300001', 500, 'pts-' || gen_random_uuid())$q$,
      $q$public.puntos_canjear_productos('lacava', '0000300001', '[]'::jsonb, 500, 'pts-' || gen_random_uuid())$q$, $q$public.puntos_revertir_canje('lacava', gen_random_uuid(), 'pts-' || gen_random_uuid())$q$] LOOP
    BEGIN EXECUTE 'SELECT ' || v_conv; v_cod := 'sin error'; EXCEPTION WHEN OTHERS THEN v_cod := SQLSTATE; END;
    IF v_cod <> 'LH001' THEN RAISE EXCEPTION 'ENSAYO sesion: sin perfil se esperaba LH001 y se obtuvo % en %', v_cod, v_conv; END IF;
  END LOOP;
  BEGIN PERFORM public.puntos__tiene_movimientos('lacava', '0000300001'); v_cod := 'sin error'; EXCEPTION WHEN OTHERS THEN v_cod := SQLSTATE; END;
  IF v_cod <> '42501' THEN RAISE EXCEPTION 'ENSAYO sesion: la sonda interna respondio (%)', v_cod; END IF;
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN PERFORM public.puntos_consultar('otra'); v_cod := 'sin error'; EXCEPTION WHEN OTHERS THEN v_cod := SQLSTATE; END;
  IF v_cod <> 'LH002' THEN RAISE EXCEPTION 'ENSAYO sesion: otra licencia, se esperaba LH002 y se obtuvo %', v_cod; END IF;
  IF jsonb_array_length(public.puntos_consultar('lacava', 'ENSAYO PUNTOS', 10)) <> 1 THEN RAISE EXCEPTION 'ENSAYO sesion: la sesion legitima no consulta'; END IF;
  EXECUTE 'RESET ROLE';
  EXECUTE 'SET LOCAL ROLE anon';
  BEGIN PERFORM public.puntos_consultar('lacava'); v_cod := 'sin error'; EXCEPTION WHEN OTHERS THEN v_cod := SQLSTATE; END;
  EXECUTE 'RESET ROLE';
  IF v_cod <> '42501' THEN RAISE EXCEPTION 'ENSAYO sesion: anon, se esperaba 42501 y se obtuvo %', v_cod; END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM public.puntos__pendientes('lacava'), public.puntos__por_revisar('lacava');
  INSERT INTO ensayo_resultado (paso, detalle) VALUES ('SESION_H1', 'sin_perfil=LH001(8_entradas),otra_licencia=LH002,anon=42501,sonda_interna=42501,sesion_legitima=opera,administrador=consulta');
END $x$;

DO $x$
DECLARE a record;
BEGIN
  SELECT * INTO a FROM ensayo_antes;
  IF a.cartera <> (SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x.id), '')) FROM public.cartera x) THEN RAISE EXCEPTION 'ENSAYO final: Cartera cambio'; END IF;
  IF a.inventario <> (SELECT md5(COALESCE(string_agg(concat_ws('~', id, stock, uds_sueltas, precio_venta, precio_costo), '|' ORDER BY id), '')) FROM public.inventario WHERE id NOT LIKE 'ens-pts-%') THEN RAISE EXCEPTION 'ENSAYO final: cambio inventario que no era de ensayo'; END IF;
  IF a.historial <> (SELECT md5(COALESCE(string_agg(concat_ws('~', id, created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, venta_id, valor_venta, descripcion, registrado_por), '|' ORDER BY id), '')) FROM public.puntos_transacciones WHERE tipo <> 'reinicio' AND cliente_whatsapp <> '0000300001') THEN
    RAISE EXCEPTION 'ENSAYO final: el historial anterior cambio'; END IF;
  INSERT INTO ensayo_resultado (paso, detalle) SELECT 'FINAL', 'cartera=sin_cambio,inventario_ajeno=sin_cambio,historial_previo=intacto,ventas_ensayo=' || ((SELECT count(*) FROM public.ventas) - a.ventas) || ',gastos_ensayo=' || ((SELECT count(*) FROM public.gastos) - a.gastos)
      || ',movimientos_nuevos=' || ((SELECT count(*) FROM public.puntos_transacciones) - a.movimientos);
END $x$;
