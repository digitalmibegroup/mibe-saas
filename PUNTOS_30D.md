# Programa de Puntos: reinicio y vigencia de 30 días (diseño B)

Estado: implementado y probado **solo en local**. Nada se instaló en staging ni en producción. La instalación y el corte remotos **no están autorizados**.

## Archivos
| Archivo | Qué hace |
|---|---|
| `PUNTOS_30D_INSTALAR.sql` | Estructura, funciones y protecciones. No cambia saldos y queda inerte. |
| `PUNTOS_30D_REINICIO.sql` | **El corte**: saldos en cero y activación, en una transacción. Cambia datos. |
| `PUNTOS_30D_VERIFICAR.sql` | Solo lectura, solo agregados. |
| `PUNTOS_30D_RESOLVER_VENTA.sql` | El administrador resuelve una venta sin evidencia suficiente. |
| `PUNTOS_30D_REVERTIR_CORTE.sql` | Deshace el corte **solo si no hubo actividad posterior**. |
| `PUNTOS_30D_REVERTIR.sql` | Retira la estructura (con el corte inactivo) y restaura exactamente la conversión de cotizaciones. |

## Corte operativo
Cada paso termina con una comprobación hecha y anotada. **Un equipo sin comprobar detiene el corte.**

**No son prueba de que no queden pestañas antiguas:** el tiempo transcurrido, una consulta de sesiones ni la ausencia de transacciones. Un equipo suspendido o sin red no aparece en ninguna de ellas. La única prueba admitida es la comprobación física de cada equipo del inventario.

1. **Inventario de equipos y accesos.** Computadores, celulares, tabletas, aplicaciones instaladas, otros navegadores y perfiles, accesos de administración y de soporte. Responsable de cada uno. Lo no inventariado detiene el corte.
2. **Cerrar la operación.** Sin ventas, canjes ni ediciones hasta reabrir. En cada equipo: nada guardándose y ningún formulario abierto. Cerrar una pestaña a mitad de un guardado puede dejarlo incompleto.
3. **Respaldo** del mismo día, verificado restaurándolo en local.
4. **Fotografía de control** (solo lectura): existencias de inventario y lista de canjes con su detalle. Se guarda para el paso 10.
5. **Instalar** `PUNTOS_30D_INSTALAR.sql` y verificar con `PUNTOS_30D_VERIFICAR.sql` que dice `PROGRAMA|INACTIVO`.
6. **Publicar la pantalla.**
7. **Comprobar el sello exacto en cada equipo:** pulsar «Actualizar» y, en la consola del navegador, ejecutar `__lcUpd.estado().build`. Debe coincidir con el sello autorizado. En un celular sin consola se conecta por depuración; si no es posible, se retira su acceso y se cierra. «Puntos → Reglas» (30 días) orienta, pero **no sustituye** al sello.
8. **Cerrar** todas las demás pestañas y aplicaciones instaladas, también en segundo plano. Dejar solo la que se comprobó.
9. **Corte** (`PUNTOS_30D_REINICIO.sql`) y verificación. Se rechaza solo si hubo ventas o movimientos desde el 1-dic-2026 00:00 America/Bogota: la fecha no se cambia automáticamente.
10. **Comparar** inventario y canjes con la fotografía del paso 4. Cualquier diferencia se investiga **antes** de reabrir.
11. **Reabrir**, y repetir la comparación de canjes al cierre del día.

Entre los pasos 2 y 9 no se vende: una venta hace que el corte se rechace.

### Riesgo aceptado por Michel (pérdida de garantía frente al diseño anterior)
Una pestaña **anterior** que siga viva después del corte:
- **puede alterar el inventario** al editar un canje: ajusta existencias antes de escribir el detalle, con una escritura igual a la de cualquier venta, y la base no puede reconocerla. El detalle, la venta, el saldo, los movimientos y el dinero sí quedan protegidos;
- **puede anunciar «Canje exitoso»** aunque la base haya rechazado todo: alguien podría entregar el producto.

La comparación del paso 10 detecta lo primero en esa ventana; no lo impide. Ambos comportamientos tienen una prueba que los demuestra.

## Vigencia y acreditación
- **Vigencia:** 720 horas exactas desde la compra elegible. En `vence_at` ya no hay saldo.
- **Fecha de la compra:** la sella la base al crear la venta. Ni editar la venta ni cambiar `created_at` la alteran.
- **Periodos:** se calculan solo con las fechas de las compras, sin importar el orden de llegada. Una compra **anterior** al límite continúa el periodo; en el límite o después empieza otro.
- **Acreditación tardía:** si demuestra que un vencimiento registrado no ocurrió, se agrega `correccion_vencimiento` y el original se conserva. Lo vencido de verdad no se recupera, lo canjeado no vuelve y nunca se acorta una fecha.

## Venta editada antes de acreditarse
- Debe cumplir la venta **original** y su **estado final**. Los puntos y el valor salen del estado final; la fecha, de la compra original.
- Una venta que no era elegible no lo será por editarla. Si se eliminó, no acredita.
- Lo ya acreditado no se ajusta.
- Si falta evidencia (dato de descuento, precio menor que el original o que el de lista, precio no comprobable, WhatsApp cambiado o detalle incompleto), queda por revisar y exige resolución documentada.

## Reversión y acreditación tardía
- Si una compra acreditada tarde demuestra que la reversión ocurrió **dentro** de un periodo vigente, se registra `compensacion_reversion` por lo que no se devolvió. La devolución original no se modifica y el inventario no se vuelve a mover.
- Si el periodo sigue vigente, los puntos quedan disponibles. Si ya venció, la compensación queda en el historial y vence en el acto.
- Una por canje, aunque se repita o llegue a la vez. No cambia la fecha límite.

## Ventas de versiones anteriores
Se registran completas. Su intento de acumular no escribe saldo ni acredita: queda como evidencia. Las resuelve el administrador de la base, con responsable, motivo y evidencia. Nunca se acreditan por suposición.

## Permisos
Nada se concede a `PUBLIC`.
| Funciones | Quién las ejecuta |
|---|---|
| Entradas `puntos_*` (8) | `authenticated`; además `anon` **solo sin H1** |
| Ayudas de disparador (`puntos__activo`, `__directo`, `__rechazar`, `__tiene_movimientos`, `__venta_con_movimientos`) | Los roles que escriben las tablas vigiladas. Las dos que consultan movimientos solo responden dentro de un disparador |
| `puntos__acreditar` | `cotconv_ejecutor` |
| `puntos__resolver_venta`, `puntos__por_revisar`, `puntos__pendientes` | Solo el administrador que instaló |
| Resto, incluidas las que escriben saldos, movimientos y evidencia | Nadie de la aplicación (solo `puntos_ejecutor`) |

La evidencia de versiones antiguas la guarda un disparador, que no se puede invocar. Un rol nuevo que después deba escribir esas tablas necesita que se le concedan las ayudas.

## Convivencia con H1
- Se decide **al instalar**. Con H1, cada entrada exige sesión, perfil activo y que la licencia pedida sea la del usuario y la de sus ventas (`lacava__verificar_licencia` y `app.cliente_ventas_actual`, vía `lacava__h1_puntos_sesion`). H1 no se modifica.
- El administrador de la base usa las funciones `puntos__*` de la tabla anterior (sin sesión de la app).
- Si H1 se instala **después**, las entradas se niegan (`PU091` o permiso denegado) y hay que revertir y reinstalar Puntos. Además, H1 reemplaza las políticas de `public`: ese orden **no está probado ni soportado**.
- La reversión registra la devolución **antes** de retirar la venta del canje, para que H1 valide la referencia. Si la venta ya no existía, la devolución va sin referencia y el canje original la conserva.

## Ensayo en seco
`node tests/puntos-30d/ensayo-seco/envoltorio.cjs --salida <carpeta fuera del repositorio>` genera `ensayo-seco.sql` y `foto.sql`. Éxito **solo** si el veredicto es `EXITO`:
`node tests/puntos-30d/ensayo-seco/envoltorio.cjs --veredicto --codigo <código de psql> --ensayo <salida> --antes <foto previa> --despues <foto posterior>`
- `INCOMPLETA` (salida 4): falta `FIN|ROLLBACK`, aunque `psql` haya salido con 0.
- `FALLIDA` (salida 5): error, paso faltante, estado distinto o avance de una secuencia distinta de `lacava_version_cambios` y `ventas_numero_venta_seq`.

### Lanzador para staging `ca10112ba2`
**Ejecutarlo requiere autorización aparte.** Antes: cambiar la contraseña de staging que quedó expuesta, abrir Docker Desktop y dejar staging **sin uso** mientras dura (el ensayo bloquea tablas y cualquier cambio ajeno hace fallar la comparación). Desde la raíz de esta copia:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ".\tests\puntos-30d\ensayo-seco\EJECUTAR-ENSAYO-PUNTOS-STAGING.ps1"
```

- Pide servidor y usuario del Session pooler (no se guardan) y la frase `ENSAYAR PUNTOS EN STAGING ca10112ba2`.
- Tres sesiones, y `psql` pide la contraseña en cada una: foto previa (solo lectura, exige `staging_marca`), ensayo, foto posterior (solo lectura).
- Evidencia nueva en `..\evidencia-staging\puntos30d-ensayo\<fecha-hora>\` (fuera del repositorio): `generado\`, `*.out.txt`, `*.err.txt`, `RESULTADO.txt`.
- Efectos: nada confirmado (`ROLLBACK`). Las secuencias `lacava_version_cambios` y `ventas_numero_venta_seq` **pueden avanzar** y no se restauran.
- Salidas: 0 `EXITO`; 2 detenido antes de conectar; 4 destino rechazado; 5 `FALLIDA`; 6 `INCOMPLETA`; 7 sin confirmación; 8 bloqueado; 9 `INTERRUMPIDA`. No repite ni repara.
- Ctrl+C mientras `psql` está en el contenedor corta **esa** sesión; el lanzador sigue con la foto posterior (otro Ctrl+C la cancela). Sin comparación no hay éxito.

**Bloqueo huérfano** (`BLOQUEO-ca10112ba2.lock`, queda si se cierra la ventana o se mata el proceso):
1. `Get-Content` del archivo y anotar `pid`; `Get-Process -Id <pid>` no debe encontrar nada.
2. `docker ps -a --filter name=lacava-ensayo-puntos-ca10112ba2` debe salir vacío; si hay contenedor y el proceso no existe, `docker rm -f` con ese nombre.
3. Solo entonces borrar el archivo, borrar `%TEMP%\lacava-ensayo-*` y esperar 60 s. La ejecución cortada no tiene resultado válido.

El bloqueo vale para las copias que comparten la carpeta de evidencias en este equipo; **no** impide una ejecución desde otro computador.

## Orden de bloqueos
cotización → inventario (por id) → venta → puntos_clientes → inserciones. El corte toma las tablas en ese orden.

## Límites
- La llave pública sigue abierta (sin H1): la base no puede saber si el descuento por línea, la marca de mayorista o la bolsa que declara la versión nueva son ciertos, ni impedir que alguien con esa llave cree ventas o ajuste inventario.
- La identidad del cliente es su WhatsApp exacto, como hoy.
- Un canje por descuento no queda unido a una venta, como hoy.

## Pruebas
```
node --test tests/puntos-30d/puntos-sql.test.cjs
node --test tests/puntos-30d/puntos-cierre.test.cjs
node --test tests/puntos-30d/puntos-navegador.test.cjs
node --require ./tests/puntos-30d/con-puntos-activos.cjs tests/hotfix-cotizaciones/pg/frontend-e2e.test.cjs
node --test tests/puntos-30d/puntos-h1.test.cjs
node --test tests/puntos-30d/ensayo-seco/ensayo-seco.test.cjs
node --test tests/puntos-30d/ensayo-seco/lanzador-staging.test.cjs
```
La del lanzador usa PostgreSQL temporal real y un `docker` simulado: no prueba Supabase ni el Session pooler.

Validación de la API y la pantalla con PostgREST real (requiere Docker abierto y las imágenes ya descargadas; no descarga nada):
```
node --test tests/puntos-30d/postgrest-real/postgrest-real.test.cjs
```
Versión **local de prueba**, que no se asume igual a la de Supabase: PostgreSQL 17.12 y PostgREST 14.18 (`postgrest/postgrest@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf`). La puerta `/rest/v1` con llave obligatoria es propia de la prueba, no la de Supabase.
Con H1 la pantalla publicada, que usa la llave pública sin sesión, no puede operar Puntos.

## Al reintegrar v5–v8
Su sistema de puntos (180 días) debe adaptarse antes de combinarlo con este.
