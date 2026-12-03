'use strict';
/* Precarga (node --require) para repetir las regresiones publicadas de cotizaciones con Puntos 30 dias INSTALADO y con el corte ACTIVO. */
const fs = require('node:fs');
const base = require('../hotfix-cotizaciones/pg/pg-temporal.cjs');
/* Las pruebas que cambian de expectativa con Puntos lo declaran asi y comprueban que la base coincide. */
process.env.LACAVA_CON_PUNTOS = '1';
const original = base.prepararBase;
base.prepararBase = function (pg, conFuncion) {
  original(pg, conFuncion);
  if (conFuncion === false) return;
  const src = fs.readFileSync(require.resolve('./comun-puntos.cjs'), 'utf8');
  const i = src.indexOf('const ESQUEMA_EXTRA = `') + 'const ESQUEMA_EXTRA = `'.length;
  const r = pg.sql(src.slice(i, src.indexOf('`;', i))); if (!r.ok) throw new Error(r.err);
  for (const f of ['PUNTOS_30D_INSTALAR.sql', 'PUNTOS_30D_REINICIO.sql']) pg.archivo(require('node:path').join(base.RAIZ, f));
  console.log('# puntos-30d activo');
};
