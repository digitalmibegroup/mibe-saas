-- ENSAYO EN SECO, parte 1: foto de partida DENTRO de la transaccion (se compara despues). No cambia nada del negocio.
CREATE TEMP TABLE ensayo_resultado (n serial, paso text, detalle text);
CREATE TEMP TABLE ensayo_antes AS SELECT
  (SELECT count(*) FROM public.puntos_clientes WHERE id_licencia = 'lacava' AND puntos_saldo IS DISTINCT FROM 0) AS clientes,
  (SELECT COALESCE(sum(puntos_saldo), 0) FROM public.puntos_clientes WHERE id_licencia = 'lacava') AS saldo,
  (SELECT count(*) FROM public.clientes_frecuentes WHERE id_licencia = 'lacava' AND puntos IS DISTINCT FROM 0) AS fichas,
  (SELECT COALESCE(sum(puntos), 0) FROM public.clientes_frecuentes WHERE id_licencia = 'lacava') AS fichas_total,
  (SELECT count(*) FROM public.puntos_transacciones) AS movimientos,
  (SELECT md5(COALESCE(string_agg(concat_ws('~', id, created_at, id_licencia, cliente_whatsapp, tipo, puntos, saldo_anterior, saldo_nuevo, venta_id, valor_venta, descripcion, registrado_por), '|' ORDER BY id), '')) FROM public.puntos_transacciones) AS historial,
  (SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x.id), '')) FROM public.cartera x) AS cartera,
  (SELECT md5(COALESCE(string_agg(concat_ws('~', id, stock, uds_sueltas, precio_venta, precio_costo), '|' ORDER BY id), '')) FROM public.inventario) AS inventario,
  (SELECT count(*) FROM public.ventas) AS ventas,
  (SELECT count(*) FROM public.gastos) AS gastos,
  (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND has_function_privilege('anon', oid, 'EXECUTE')) AS funciones_anon,
  (SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND has_table_privilege('anon', oid, 'SELECT,INSERT,UPDATE,DELETE')) AS tablas_anon;
CREATE TEMP TABLE ensayo_sesion AS SELECT user_id FROM app.perfiles_usuario WHERE activo AND id_licencia = 'lacava' AND id_cliente = 'lacava' ORDER BY user_id LIMIT 1;
GRANT SELECT ON ensayo_sesion TO authenticated;
DO $x$ BEGIN
  IF (SELECT count(*) FROM ensayo_sesion) <> 1 THEN RAISE EXCEPTION 'ENSAYO: no hay un perfil activo de lacava'; END IF;
  IF EXISTS (SELECT 1 FROM public.inventario WHERE id LIKE 'ens-pts-%') OR EXISTS (SELECT 1 FROM public.puntos_clientes WHERE whatsapp = '0000300001')
     OR EXISTS (SELECT 1 FROM public.clientes_frecuentes WHERE whatsapp = '0000300001') THEN RAISE EXCEPTION 'ENSAYO: ya existen los identificadores ficticios'; END IF;
END $x$;
INSERT INTO ensayo_resultado (paso, detalle) SELECT 'PARTIDA', 'clientes=' || clientes || ',saldo=' || saldo || ',fichas=' || fichas || ',fichas_total=' || fichas_total || ',movimientos=' || movimientos || ',funciones_anon=' || funciones_anon || ',tablas_anon=' || tablas_anon FROM ensayo_antes;
