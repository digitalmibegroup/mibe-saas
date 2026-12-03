-- ============================================================================
-- PROGRAMA DE PUNTOS, VIGENCIA DE 30 DIAS — 2 de 2: CORTE (reinicio de saldos + activacion de protecciones)
-- ============================================================================
-- CAMBIA DATOS. NO ejecutar sin autorizacion expresa de Michel. Requiere PUNTOS_30D_INSTALAR.sql y el corte operativo de PUNTOS_30D.md.
-- Una sola transaccion: bloquea las escrituras, comprueba que no haya ventas ni movimientos desde el corte, guarda los saldos anteriores,
-- deja los dos contadores en cero, registra un movimiento 'reinicio' por saldo y activa las protecciones. Si algo no cumple, no cambia NADA.
-- La fecha de corte es FIJA. Si ya hubo ventas, se rechaza: no se mueve la fecha automaticamente; Michel decide.
-- La clave es unica: el mismo corte no puede repetirse ni despues de revertirlo.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $corte$
DECLARE
  c_lic constant text := 'lacava';
  c_clave constant text := 'reinicio-2026-12-01';
  c_corte constant timestamptz := timestamptz '2026-12-01 00:00:00-05';   -- 00:00 America/Bogota
  n bigint; v_cli int; v_saldo bigint; v_fic int; v_ftot bigint; v_tx bigint; v_md5 text; v_mov int;
BEGIN
  IF to_regclass('public.puntos_programa') IS NULL OR to_regprocedure('public.puntos__acreditar(text,uuid,text,text)') IS NULL THEN
    RAISE EXCEPTION 'CORTE: falta PUNTOS_30D_INSTALAR.sql. No se modificó nada.'; END IF;
  -- Espera a que terminen las escrituras en curso y detiene las nuevas hasta el final (mismo orden que las funciones).
  LOCK TABLE public.cotizaciones, public.inventario, public.ventas, public.detalle_ventas, public.gastos, public.clientes_frecuentes, public.puntos_clientes, public.puntos_transacciones
    IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.puntos_programa, public.puntos_reinicios, public.puntos_reinicio_saldos IN EXCLUSIVE MODE;

  IF EXISTS (SELECT 1 FROM public.puntos_reinicios WHERE clave = c_clave) THEN RAISE EXCEPTION 'CORTE: el reinicio % ya se ejecutó. No se modificó nada.', c_clave; END IF;
  IF EXISTS (SELECT 1 FROM public.puntos_programa WHERE id_licencia = c_lic) THEN RAISE EXCEPTION 'CORTE: el programa ya está activado. No se modificó nada.'; END IF;
  IF clock_timestamp() < c_corte THEN RAISE EXCEPTION 'CORTE: todavía no ha llegado la fecha de corte. No se modificó nada.'; END IF;
  SELECT count(*) INTO n FROM public.ventas WHERE id_cliente = c_lic AND (created_at >= c_corte OR created_at IS NULL);
  IF n > 0 THEN RAISE EXCEPTION 'CORTE: hay % venta(s) desde el 1-dic-2026 00:00 (o sin fecha). No se modificó nada: se requiere decisión de Michel.', n; END IF;
  SELECT count(*) INTO n FROM public.puntos_transacciones WHERE id_licencia = c_lic AND (created_at >= c_corte OR created_at IS NULL);
  IF n > 0 THEN RAISE EXCEPTION 'CORTE: hay % movimiento(s) de puntos desde el 1-dic-2026 00:00 (o sin fecha). No se modificó nada: se requiere decisión de Michel.', n; END IF;
  -- Un saldo escrito sin su movimiento (la version antigua escribe primero el saldo y despues el movimiento)
  SELECT count(*) INTO n FROM public.puntos_clientes WHERE id_licencia = c_lic AND COALESCE(puntos_ganados_total, 0) + COALESCE(puntos_saldo, 0) <> 0 AND (ultima_compra >= c_corte OR ultima_actividad >= c_corte);
  IF n > 0 THEN RAISE EXCEPTION 'CORTE: hay % saldo(s) modificados desde el 1-dic-2026 00:00. No se modificó nada: se requiere decisión de Michel.', n; END IF;

  SELECT count(*), COALESCE(sum(puntos_saldo), 0) INTO v_cli, v_saldo FROM public.puntos_clientes WHERE id_licencia = c_lic AND puntos_saldo IS DISTINCT FROM 0;
  SELECT count(*), COALESCE(sum(puntos), 0) INTO v_fic, v_ftot FROM public.clientes_frecuentes WHERE id_licencia = c_lic AND puntos IS DISTINCT FROM 0;
  SELECT count(*), md5(COALESCE(string_agg(md5(t::text), '' ORDER BY t.id), '')) INTO v_tx, v_md5 FROM public.puntos_transacciones t WHERE id_licencia = c_lic;

  INSERT INTO public.puntos_reinicios (clave, id_licencia, corte, clientes, saldo_total, fichas, fichas_total, tx_previas, tx_md5) VALUES (c_clave, c_lic, c_corte, v_cli, v_saldo, v_fic, v_ftot, v_tx, v_md5);
  INSERT INTO public.puntos_reinicio_saldos (clave, origen, fila_id, saldo_anterior) SELECT c_clave, 'programa', id, puntos_saldo FROM public.puntos_clientes WHERE id_licencia = c_lic;
  INSERT INTO public.puntos_reinicio_saldos (clave, origen, fila_id, saldo_anterior) SELECT c_clave, 'ficha', id, puntos FROM public.clientes_frecuentes WHERE id_licencia = c_lic;

  INSERT INTO public.puntos_transacciones (created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, descripcion, registrado_por, op_clave)
  SELECT clock_timestamp(), c_lic, whatsapp, 'reinicio', abs(puntos_saldo), puntos_saldo, 0, 'Reinicio general del programa de puntos (' || c_clave || ')', 'sistema', c_clave || ':' || id
    FROM public.puntos_clientes WHERE id_licencia = c_lic AND COALESCE(puntos_saldo, 0) <> 0;
  GET DIAGNOSTICS v_mov = ROW_COUNT;
  UPDATE public.puntos_clientes SET puntos_saldo = 0, vence_at = NULL, ciclo_inicio = NULL, ciclo = 0, ultima_compra_elegible = NULL WHERE id_licencia = c_lic;
  UPDATE public.clientes_frecuentes SET puntos = 0 WHERE id_licencia = c_lic AND puntos IS DISTINCT FROM 0;
  INSERT INTO public.puntos_programa (id_licencia, corte, clave) VALUES (c_lic, c_corte, c_clave);   -- ACTIVA las protecciones

  -- Comprobaciones finales dentro de la misma transaccion
  IF EXISTS (SELECT 1 FROM public.puntos_clientes WHERE id_licencia = c_lic AND puntos_saldo IS DISTINCT FROM 0) OR EXISTS (SELECT 1 FROM public.clientes_frecuentes WHERE id_licencia = c_lic AND puntos IS DISTINCT FROM 0) THEN
    RAISE EXCEPTION 'CORTE: quedó algún saldo distinto de cero. No se modificó nada.'; END IF;
  IF (SELECT count(*) FROM public.puntos_transacciones WHERE id_licencia = c_lic) <> v_tx + v_mov
     OR v_md5 IS DISTINCT FROM (SELECT md5(COALESCE(string_agg(md5(t::text), '' ORDER BY t.id), '')) FROM public.puntos_transacciones t WHERE id_licencia = c_lic AND NOT (tipo = 'reinicio' AND starts_with(COALESCE(op_clave, ''), c_clave || ':'))) THEN
    RAISE EXCEPTION 'CORTE: el historial anterior no quedó idéntico. No se modificó nada.'; END IF;
  RAISE NOTICE 'CORTE %: % cliente(s) con % puntos y % ficha(s) con % puntos en cero; % movimientos de reinicio; historial previo intacto (%).', c_clave, v_cli, v_saldo, v_fic, v_ftot, v_mov, v_tx;
END $corte$;
COMMIT;
