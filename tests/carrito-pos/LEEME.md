# Pruebas del carrito POS reorganizado

Sin dependencias (Node y Chrome o Edge). Supabase simulado con datos ficticios; sin red externa. Desde la raíz:

```bash
node --test tests/carrito-pos/
```

Variables opcionales: `LACAVA_REV_BASE` (commit de comparación, por defecto `0f6d701`), `LACAVA_EVIDENCIA`
(capturas y resultados; por defecto `~/LaCava-evidencia-local/carrito-pos`).

- `datos-venta.test.cjs`: para entradas equivalentes, la versión base y la reorganizada envían los mismos datos
  (venta, detalle, cartera, abono, gasto de domicilio, puntos, espera y alta de cliente) y muestran la misma confirmación.
- `interaccion.test.cjs`: cliente (buscar, seleccionar, crear, duplicado, fallo, editar, quitar), mayorista y puntos,
  totales, efectivo, transferencia y crédito (aceptar, cancelar, reabrir, medio del abono), espera y limpieza, y aviso de actualización.
- `pantallas.test.cjs`: 768×1024, 800×1280, 1024×768, 1280×800, 1366×768 y 1920×1080 en emulación de Chrome. El teclado
  en pantalla se simula reduciendo el espacio visible al 55 %: no sustituye una prueba en la tablet real.

## Pendientes conocidos (anteriores a este cambio, no corregidos aquí)

- Recuperar un pedido en espera no restaura el descuento general.
- Guardar en espera no quita el cliente seleccionado ni el crédito; Limpiar pedido tampoco quita cliente, mayorista ni crédito.
- La marca de mayorista no se guarda en la ficha del cliente (la columna no existe en `clientes_frecuentes`); la venta actual sí la aplica.
- El crédito no exige cliente y acepta un abono mayor que el total; el descuento en porcentaje no tiene tope.
