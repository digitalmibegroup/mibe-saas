-- PROGRAMA DE PUNTOS 30 DIAS — resolver UNA venta cuya elegibilidad no se puede demostrar (version antigua, o editada antes de acreditarse).
-- Solo el administrador de la base y con autorizacion de Michel.
-- Cuenta la venta original (debia ser elegible) y su estado FINAL (debe seguir cumpliendo): se acreditan los puntos del estado final.
-- 1) Ver la evidencia (contiene datos del cliente: no compartir):   SELECT jsonb_pretty(public.puntos__por_revisar('lacava'));
-- 2) Sustituir TODOS los valores y ejecutar. Acredita una sola vez, con la fecha original de la compra, y guarda quien, por que y con que evidencia.
--    p_no_mayorista y p_sin_descuento son afirmaciones de quien resuelve: comprobarlas con la factura o con el negocio. Ante la duda: 'descartar' o no resolver.
BEGIN;
SELECT public.puntos__resolver_venta(
  p_lic           => 'lacava',
  p_venta         => '00000000-0000-0000-0000-000000000000',   -- venta_id
  p_decision      => 'acreditar',                              -- 'acreditar' o 'descartar'
  p_whatsapp      => 'SUSTITUIR',
  p_no_mayorista  => NULL,                                     -- true solo si se comprobo
  p_sin_descuento => NULL,                                     -- true solo si se comprobo
  p_responsable   => '',
  p_motivo        => '');
COMMIT;
