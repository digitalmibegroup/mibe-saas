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

## Reglas del lote correctivo (cubiertas por correctivo.test.cjs)

- El pedido en espera guarda el descuento general como importe en pesos y al recuperarlo se limpia antes todo el carrito.
- limpiarCarritoPOS() es el unico punto de limpieza (Limpiar pedido, guardar en espera y venta registrada).
- Mayorista es una condicion de la venta actual; no se guarda en la ficha.
- Credito: cliente registrado, abono entre 0 y el total, plazo entero de 1 a 365 (vacio = 30). Abono igual al total = contado.
- Descuento general: 0 a 100 % o $0 al subtotal; el total debe ser mayor que cero.
- Si la venta ya existe y el proceso falla despues (detalle, cartera o abono inicial), no hay cierre normal: el pedido queda en pantalla,
  no se puede volver a registrar ni guardar en espera, y limpiarlo pide confirmacion.

## Pendientes conocidos (no corregidos aqui)

- El pedido en espera no guarda el cliente.
- Si la respuesta al crear la venta se pierde (corte de red), no se sabe si quedo registrada y el carrito permite reintentar.
- La cartera incompleta requiere revision manual (no se repara automaticamente).
- El bloqueo vive en la pagina: si se recarga, se pierde junto con el pedido en pantalla.
- El domicilio admite valores negativos escritos a mano.
