-- PROGRAMA DE PUNTOS 30 DIAS — REVERSION DEL CORTE. CAMBIA DATOS: solo con autorizacion expresa de Michel.
-- SOLO es posible si despues del corte no hubo ventas ni movimientos: restaura los saldos guardados, deja un movimiento compensatorio
-- 'reversion_reinicio' por cliente y desactiva las protecciones. Si ya hubo actividad, se rechaza (mezclaria ciclos).
-- La clave del corte queda usada: ese reinicio no puede volver a ejecutarse.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $rev$
DECLARE c_lic constant text := 'lacava'; c_clave constant text := 'reinicio-2026-12-01'; r public.puntos_reinicios; n bigint;
BEGIN
  LOCK TABLE public.cotizaciones, public.inventario, public.ventas, public.detalle_ventas, public.gastos, public.clientes_frecuentes, public.puntos_clientes, public.puntos_transacciones IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.puntos_programa IN EXCLUSIVE MODE;
  SELECT * INTO r FROM public.puntos_reinicios WHERE clave = c_clave;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.puntos_programa WHERE id_licencia = c_lic AND clave = c_clave) THEN RAISE EXCEPTION 'REVERTIR CORTE: el corte no está activo. No se modificó nada.'; END IF;
  SELECT count(*) INTO n FROM public.puntos_transacciones WHERE id_licencia = c_lic AND (created_at >= r.corte OR created_at IS NULL) AND tipo <> 'reinicio';
  n := n + (SELECT count(*) FROM public.ventas WHERE id_cliente = c_lic AND (created_at >= r.corte OR created_at IS NULL));
  IF n > 0 THEN RAISE EXCEPTION 'REVERTIR CORTE: hay % venta(s) o movimiento(s) posteriores al corte. No se modificó nada.', n; END IF;
  INSERT INTO public.puntos_transacciones (created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, descripcion, registrado_por, op_clave)
  SELECT clock_timestamp(), c_lic, c.whatsapp, 'reversion_reinicio', abs(s.saldo_anterior), COALESCE(c.puntos_saldo, 0), s.saldo_anterior, 'Reversión del reinicio general (' || c_clave || ')', 'sistema', 'revierte-' || c_clave || ':' || c.id
    FROM public.puntos_reinicio_saldos s JOIN public.puntos_clientes c ON c.id = s.fila_id WHERE s.clave = c_clave AND s.origen = 'programa' AND COALESCE(s.saldo_anterior, 0) <> 0;
  UPDATE public.puntos_clientes c SET puntos_saldo = s.saldo_anterior FROM public.puntos_reinicio_saldos s WHERE s.clave = c_clave AND s.origen = 'programa' AND s.fila_id = c.id;
  UPDATE public.clientes_frecuentes c SET puntos = s.saldo_anterior FROM public.puntos_reinicio_saldos s WHERE s.clave = c_clave AND s.origen = 'ficha' AND s.fila_id = c.id;
  DELETE FROM public.puntos_programa WHERE id_licencia = c_lic;
  IF (SELECT COALESCE(sum(puntos_saldo), 0) FROM public.puntos_clientes WHERE id_licencia = c_lic) <> r.saldo_total OR (SELECT COALESCE(sum(puntos), 0) FROM public.clientes_frecuentes WHERE id_licencia = c_lic) <> r.fichas_total THEN
    RAISE EXCEPTION 'REVERTIR CORTE: los totales no coinciden con los guardados. No se modificó nada.'; END IF;
END $rev$;
COMMIT;
