\set ON_ERROR_STOP on
-- FOTO de estado (solo lectura, solo resumenes md5 y estructura; sin datos de clientes). Se ejecuta ANTES y DESPUES del ensayo y se comparan las salidas.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL row_security = off;
SELECT 'DATOS|' || n.nspname || '.' || c.relname || '|' || (xpath('/row/r/text()', query_to_xml(format('SELECT count(*) || '':'' || md5(COALESCE(string_agg(t::text, ''|'' ORDER BY t::text), '''')) AS r FROM %I.%I t', n.nspname, c.relname), false, true, '')))[1]::text
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'app', 'staging_marca') ORDER BY 1;
SELECT 'ESQUEMA|' || nspname || '|' || nspowner::regrole || '|' || COALESCE(nspacl::text, '-') FROM pg_namespace WHERE nspname !~ '^pg_(toast_)?temp' ORDER BY 1;
SELECT 'RELACION|' || n.nspname || '.' || c.relname || '|' || c.relkind::text || '|' || c.relowner::regrole || '|rls=' || c.relrowsecurity || ',' || c.relforcerowsecurity || '|' || COALESCE(c.relacl::text, '-')
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('public', 'app', 'staging_marca') ORDER BY 1;
SELECT 'COLUMNA|' || n.nspname || '.' || c.relname || '.' || a.attname || '|' || a.attnum || '|' || format_type(a.atttypid, a.atttypmod) || '|' || a.attnotnull || '|' || a.attisdropped || '|' || COALESCE(pg_get_expr(d.adbin, d.adrelid), '-') || '|' || COALESCE(a.attacl::text, '-')
  FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
 WHERE a.attnum > 0 AND c.relkind IN ('r', 'p', 'v') AND n.nspname IN ('public', 'app', 'staging_marca') ORDER BY 1;
SELECT 'VISTA|' || n.nspname || '.' || c.relname || '|' || md5(pg_get_viewdef(c.oid)) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('v', 'm') AND n.nspname IN ('public', 'app', 'staging_marca') ORDER BY 1;
SELECT 'RESTRICCION|'|| conrelid::regclass || '|' || conname || '|' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace IN ('public'::regnamespace, 'app'::regnamespace) ORDER BY 1;
SELECT 'INDICE|' || indexdef FROM pg_indexes WHERE schemaname IN ('public', 'app') ORDER BY 1;
SELECT 'POLITICA|' || schemaname || '.' || tablename || '|' || policyname || '|' || permissive || '|' || cmd || '|' || array_to_string(roles, ',') || '|' || COALESCE(qual, '-') || '|' || COALESCE(with_check, '-') FROM pg_policies ORDER BY 1;
SELECT 'DISPARADOR|' || tgrelid::regclass || '|' || tgname || '|' || tgenabled::text || '|' || md5(pg_get_triggerdef(oid)) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text !~ '^pg_temp' ORDER BY 1;
SELECT 'FUNCION|' || p.oid::regprocedure || '|' || p.proowner::regrole || '|' || p.prosecdef || '|' || COALESCE(p.proacl::text, '-') || '|' || md5(pg_get_functiondef(p.oid))
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname IN ('public', 'app') AND p.prokind IN ('f', 'p') ORDER BY 1;
SELECT 'ROL|' || rolname || '|' || rolsuper || ',' || rolcreaterole || ',' || rolcreatedb || ',' || rolcanlogin || ',' || rolbypassrls || ',' || rolinherit || ',' || rolreplication || '|' || COALESCE(array_to_string(rolconfig, ';'), '-') FROM pg_roles ORDER BY 1;
SELECT 'MEMBRESIA|' || roleid::regrole || '>' || member::regrole || '|' || grantor::regrole || '|' || admin_option || ',' || inherit_option || ',' || set_option FROM pg_auth_members ORDER BY 1;
SELECT 'ACL_DEFECTO|' || defaclrole::regrole || '|' || defaclnamespace::regnamespace || '|' || defaclobjtype::text || '|' || defaclacl::text FROM pg_default_acl ORDER BY 1;
SELECT 'COMENTARIOS|' || count(*) FROM pg_description WHERE objoid >= 16384;
-- Las SECUENCIAS se informan aparte: ROLLBACK no deshace sus avances.
SELECT 'SECUENCIA|' || schemaname || '.' || sequencename || '|' || COALESCE(last_value::text, 'sin usar') FROM pg_sequences WHERE schemaname IN ('public', 'app') ORDER BY 1;
ROLLBACK;
SELECT 'FIN|FOTO';
