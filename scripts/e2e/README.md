# E2E con autenticación HTTP real

Este runner no usa mocks, cookies fabricadas, identidades de producción ni endpoints de login de prueba. La fixture `tests/fixtures/authenticated.ts` exporta `test`, `expect` y `authenticatedPage`. Realiza login contra `/api/auth/login`, recibe la cookie emitida por el backend en el mismo `BrowserContext`, consulta `auth.me` y verifica el ID dinámico y el rol del usuario sintético.

## CI

`.github/workflows/ci-e2e-tests.yml` inicia un servicio MySQL 8.4 descartable, instala dependencias y los tres motores Playwright y ejecuta:

```bash
bash scripts/e2e/run-real.sh "$RUNNER_TEMP/nom035-e2e-real" 3306
```

El runner borra variables heredadas mediante `env -i`, fija una URL MySQL loopback literal con base `nom035_e2e_test` y credenciales públicas exclusivamente sintéticas, exige marcadores `E2E_REAL_AUTH`/`E2E_DB_DISPOSABLE`, realiza `drizzle-kit push --force` en una copia del código sin archivos de entorno y siembra usuarios bcrypt más datos de escenarios. No utiliza el comando `pnpm run dev` para que `NODE_ENV=test` proteja las escrituras de seed; arranca el servidor real con `NODE_ENV=development` sólo para servir Vite.

La cookie actual del backend tiene `SameSite=None`, por lo que el navegador necesita HTTPS incluso en pruebas locales. Un proxy TLS transparente en `https://127.0.0.1:3443` reenvía al backend real en puerto 3000 con `x-forwarded-proto=https`. Certificado y llave son generados localmente para una sola ejecución y eliminados con la copia descartable. No se cambia la política de cookies de la aplicación.

La verificación HTTP previa exige: anónimo `auth.me=null`, contraseña incorrecta 401, login válido 200 con Set-Cookie/HttpOnly, `auth.me` con el mismo ID dinámico, términos aceptados sólo por usuarios sintéticos y logout que vuelve a `null`. Sólo se guardan metadatos no sensibles; traces y videos están desactivados para no persistir cuerpos de login o tokens.

La colección y ejecución usan los tres specs existentes y los seis proyectos configurados, sin filtros en CI. Una sola worker permite reseed transaccional por prueba. La limpieza de escenarios descubre las dependencias FK reales y borra hijos antes de padres sin desactivar las restricciones. No se crean campos/status inexistentes para ocultar defectos de producto.

Los traps conservan el código de salida real y limpian los grupos de procesos servidor/proxy/Playwright y la copia de trabajo. El servicio MySQL de GitHub es descartado por el ciclo de vida del job. El runner no borra bases arbitrarias ni toma una `DATABASE_URL` heredada.

## Validación local aislada en este entorno

```bash
bash /home/ubuntu/nom035-e2e-real-validation/run-real.sh
```

Ese harness usa un namespace de red con sólo loopback, MariaDB temporal en 13309 y el backend en 3000 dentro del namespace; no toca el servidor de preview en el host. Limpia DB, datadir y listeners al salir. La validación local usa MariaDB 10.11; CI está configurado para MySQL 8.4, por lo que no se debe afirmar que se ejecutó CI/MySQL a partir del resultado local.

## Regresiones sin DB

```bash
node --test scripts/e2e/guard.test.mjs
```

Cubren host/nombre/puerto/marcadores DB, no exposición de URL en errores, workflow MySQL aislado, entorno sanitizado, TLS transparente, cookie/auth.me reales, guardias antes de conectar, limpieza FK y lifecycle. Un fallo de aplicación E2E es un resultado real, no una autorización para modificar producción, omitir escenarios o inventar respuestas.
