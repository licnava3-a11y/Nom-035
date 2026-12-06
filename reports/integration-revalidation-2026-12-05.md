# Revalidación de integración y login — 5 de diciembre de 2026

## Estado recuperado

El proyecto se restauró desde `df2c65e1`; su padre `c293a500` conserva la eliminación de `manualChunks` que provocaba fallos de inicialización de React y la unificación del origen OAuth. Las notas posteriores al checkpoint sobre el run #11 no se restauraron. No se considera que la versión desplegada esté verificada de extremo a extremo.

La revalidación local actual aprobó 13 pruebas en `server/auth-cycle.test.ts` y `server/bundleReport.test.ts`, así como `pnpm check:server`, todos con salida 0. Estas pruebas de regresión no sustituyen un login real en producción.

## Prueba remota número 12

Se ejecutó `Integration Tests` desde `main` con `run_external_integrations=true`. El run `47572997412` concluyó con fallo. MySQL aislado, sincronización del esquema, seed y la suite de base de datos aprobaron. La comprobación de presencia de los tres secretos también aprobó. Almacenamiento/PDF se ejecutó, pero dos de sus tres pruebas fallaron con `Invalid URL` en `buildUploadUrl` (`server/storage.ts:22`); IA quedó omitida por el fallo previo. [1]

La pantalla de GitHub Actions mostró los tres nombres de secretos existentes con fecha de última actualización 21 de septiembre de 2026. No se consultaron ni expusieron los valores de las claves. El endpoint HTTPS configurado en el entorno de WebDev tiene formato válido y no contiene credenciales embebidas, parámetros ni fragmentos. Se corregirá únicamente la URL de servicio, manteniendo las claves sin cambios, y se revalidará el flujo completo.

## Estado del dominio publicado

La consulta anónima de `/api/health` respondió HTTP 200. La raíz redirigió a la autenticación de la pasarela Manus (`/app-auth` y callback `/manus-oauth/callback`), no entregó directamente el bundle de la aplicación. Este resultado no demuestra un ciclo de la aplicación ni un login exitoso. No debe describirse el login publicado como corregido y verificado hasta completar el acceso real y comprobar la versión servida.

## Acceso publicado y nueva integración

El 5 de diciembre, a las 21:50 UTC, el navegador pasó la pasarela seleccionando la cuenta existente de la propietaria y llegó a `/dashboard`. React montó la interfaz administrativa con datos reales. El dominio sirvió `/assets/index-VE-8xKT7.js` y `/__manus__/version.json` devolvió `version: ea017a30`, `timestamp: 1790006512049`, coincidente con el archivo del checkpoint restaurado. Esta evidencia confirma acceso y montaje de la versión corregida; aún se probará cierre de sesión, nueva autenticación y persistencia tras recarga. No se aceptaron términos en nombre de la usuaria.

GitHub confirmó `Secret updated` para `BUILT_IN_FORGE_API_URL`, con fecha 5 de diciembre, mientras las dos claves conservaron su fecha anterior. Se inició Integration Tests #13, run `47573370700`, con externos activados. MySQL/base y presencia de secretos aprobaron, pero almacenamiento/PDF volvió a fallar e IA quedó omitida; se inspeccionará la causa específica antes de otro cambio. [2]

Los 36 logs de producción disponibles no contienen `ETIMEDOUT`, `unstable_now` ni `Invalid URL`. Esta muestra limitada no reemplaza las pruebas del navegador.

## Bloqueo adicional del login por HTTP 429

Después del acceso inicial, `auth.logout` respondió HTTP 200 con `success: true`. La consulta de sesión posterior respondió HTTP 429. A las 21:53:59 UTC, los headers de `/api/trpc/auth.me` indicaron límite 20, restante 0 y `Retry-After: 90`; el cuerpo confirmó el limitador general de la API. La recarga quedó sin contenido protegido visible. No se cuenta este ciclo de logout/login como exitoso.

El código aplica `apiLimiter` a todo `/api/trpc` con solo 20 solicitudes cada cinco minutos. El límite global de 100 cada quince minutos también incluye assets y health. Así, las consultas legítimas de carga compiten con `auth.me` por el mismo presupuesto y el bloqueo persiste durante la ventana. Se corregirá el alcance y el presupuesto sin desactivar la protección; las pruebas actuales de rate limiting solo comparan constantes locales y se sustituirán por solicitudes HTTP al middleware real.

## Comparación de almacenamiento sin datos reales

La ejecución #13 alcanzó el servicio y recibió HTTP 400 `failed to upload file: record not found`. Ya no ocurre `Invalid URL`. El mismo helper local subió correctamente un PDF sintético generado con jsPDF el 5 de diciembre a las 21:53 UTC; devolvió key y URL sin realizar escrituras en la base de datos. Esta comparación confirma disponibilidad del helper/endpoint en WebDev, pero no demuestra que la clave configurada en Actions siga vigente o esté vinculada al proyecto. No se copiarán claves de sesión a GitHub ni se alterarán permisos sin una configuración de prueba autorizada. [2]

## Corrección local validada de rate limiting

El presupuesto global se ajustó a 300/min por IP únicamente para API; assets/HTML y health quedan fuera. tRPC conserva protección con 120/min por IP, sin eximir `auth.me`. Autenticación conserva 30 fallos/15 min y las protecciones de contacto y exportación no cambiaron. El JSON de espera refleja `Retry-After` real. Se sustituyeron 31 pruebas tautológicas por 21 pruebas del middleware Express mediante solicitudes HTTP reales; aprobaron dos veces, al igual que `check:server` y el build final posterior al parche.

La suite amplia sin base de datos aislada produjo 33 fallos y 14 omisiones en 11 archivos por dependencias reales de MySQL, no por aserciones del login. Quality Gate ya dispone de MySQL aislado. Se preparará una base local desechable para revalidar esos casos sin tocar producción; no se describirá este intento sin DB como una suite aprobada.

GitHub permanece inválido para operaciones autenticadas de CLI incluso tras desactivar el token sustituto conforme a su configuración. La lectura pública de `main` sí funcionó; su commit sigue `284c1d3`. No se hizo push directo ni se omitió protección de rama. Se requiere recuperar la autorización para crear el PR y ejecutar `Types and tests`.

Se recibió una notificación de despliegue para el checkpoint intermedio y el dominio comenzó a servir `version: 7b0d010d`, `timestamp: 1796507548789`. Ese checkpoint es anterior al nuevo parche de rate limiting. El ciclo de login desde el botón propio no produjo aún una sesión verificable después del callback; el estado final de `/api/trpc/auth.me` fue HTTP 200 con usuario nulo. No se declara corregido el login E2E mientras falte publicar el parche final y completar la nueva prueba.

## Referencias

[1]: https://github.com/licnava3-a11y/Nom-035/actions/runs/47572997412 "Integration Tests número 12"
[2]: https://github.com/licnava3-a11y/Nom-035/actions/runs/47573370700 "Integration Tests número 13"

## Revalidación posterior al despliegue final de rate limiting

A las 22:07:53 UTC el dominio sirvió `74816b2b`, timestamp `1796508019852`, coincidente con `client/public/__manus__/version.json` del checkpoint `210e4512`. El dashboard estaba montado y `auth.me` devolvió HTTP 200 con usuario y `RateLimit-Policy: 120;w=60`. A las 22:08:12 UTC, logout devolvió HTTP 200/success y `auth.me` devolvió HTTP 200 con usuario nulo: ya no se reprodujo el bloqueo HTTP 429 anterior.

Desde la landing sin sesión se pulsó su enlace real, con `redirectUri` del dominio actual y estado de retorno `/`. La cuenta existente se seleccionó en el portal. Logs de las 22:09:03 UTC acreditan callback `/api/oauth/callback`, intercambio exitoso, upsert, cookie HttpOnly con SameSite=None/Secure y redirect `/`. Sin embargo, la herramienta de navegador observó después una pantalla de pasarela y `about:blank`; no se atribuye esta interrupción a un redespliegue, pues el servicio ya estaba estable. Al reabrir `/` a las 22:10:29 y `/dashboard` a las 22:12:26, sin seleccionar de nuevo cuenta, se montó el dashboard y `auth.me` siguió HTTP 200 autenticado. La navegación a `/dashboard` mostró `redirectCount: 0`. La sesión real se conserva, pero no se acredita todavía una llegada automática ininterrumpida ni una recarga normal sin intervención. El ítem E2E permanece abierto por esta salvedad.

## Suite amplia y regresión HTTP del callback

La suite `pnpm test:ci` completa, sin exclusiones adicionales, aprobó 115 archivos y 1,546 pruebas en MariaDB 10.11 temporal, aislada en un namespace sin red externa. La instancia y datadir se eliminaron. Esta evidencia adicional no sustituye MySQL 8.4 remoto. Drizzle push devolvió 0 pero presentó `ER_TOO_LONG_IDENT` para una FK; por tanto, no se acredita aquella preparación como esquema íntegro y se inició su reparación aislada.

La nueva regresión de callback, con Express/node:http reales y SDK/DB ficticios, aprobó inicialmente 29/29 casos, check:server y tipado explícito. Detectó además un retorno externo relativo al protocolo. La reproducción hermética de los nuevos vectores produjo 25 fallos antes del parche. Tras corregir únicamente `decodeReturnPath` para rechazar doble barra, backslashes, controles y variantes de callback normalizadas, aprobaron 56/56 casos runtime y 11/11 de auth-cycle (67/67). Esta prueba no es un E2E de producción; conserva el contrato OAuth histórico.

## Catálogo de IA del proyecto

La consulta autenticada del catálogo del propio proyecto respondió HTTP 200 el 5 de diciembre a las 22:12:43 UTC. El helper histórico utiliza `gemini-2.5-flash`, que ya no figura en el catálogo actual. No se cambió silenciosamente el modelo ni se copiaron credenciales a GitHub. La integración existente puede verificarse con datos sintéticos y una DB desechable usando las credenciales gestionadas del mismo proyecto, sin tocar producción; cualquier fallo concreto de compatibilidad se registrará antes de decidir una migración.

## Reparación y verificación de claves foráneas

Se detectaron nueve FK cuyo nombre automático superaba 64 caracteres. Se declararon nombres cortos explícitos, sin duplicar referencias ni alterar columnas, nulabilidad, onDelete/onUpdate. La auditoría antes/después conserva 249 tablas y 202 FK con semántica idéntica. Las diez pruebas focalizadas aprobaron. Un nuevo push exclusivamente a MariaDB desechable terminó con `Changes applied`, salida 0 y sin `ER_`, error/errors ni SQLSTATE. `information_schema` confirmó las 202 FK con referencias y acciones esperadas, incluida `fk_approval_calendar_events_approval` (36 caracteres, CASCADE). Se verificó cleanup. No se aplicó una migración productiva ni se afirma equivalencia con MySQL 8.4.

La ejecución final conjunta de OAuth, auth-cycle, rate limiting y FK aprobó 4 archivos/98 pruebas el 5 de diciembre a las 22:15:55 UTC. El segundo intento de login, esta vez con returnTo `/dashboard`, confirmó nuevamente callback y destino de ese path en el navegador, pero la herramienta volvió a mostrar una pasarela antes de terminar en `about:blank`. Cambiar el destino no elimina por sí mismo esta interrupción. No se modificarán cookies ni modelo de autenticación basándose en una atribución no comprobada.

### Precisión sobre el HTML observado tras OAuth

La comparación del HTML servido a `/dashboard` con `client/index.html` identifica `aw-login-btn` como el botón de la bienvenida estática del propio proyecto, no como evidencia de una pasarela externa. El HTML contiene tanto ese fallback como `#root` y el bundle correcto; este contenido es normal antes de ejecutar React. La etiqueta “pasarela” usada arriba para esas observaciones visuales debe leerse como **fallback estático de la aplicación**. La navegación posterior a `about:blank` sigue sin causa demostrada. El proyecto no contiene navegación a `about:blank` en el flujo de login; `window.close()` únicamente aparece como acción de cierre en formularios públicos de encuesta. No se declara el E2E aprobado ni se culpa a la plataforma por esa observación.

Build final con las correcciones de OAuth y nueve FK: `pnpm build` terminó con salida 0 a las 22:17:38 UTC; un único asset de layout excede el presupuesto de 900 KB. Se regeneraron los reportes de bundle.

## Integraciones reales completadas en entorno desechable

El 5 de diciembre, entre las 22:14 y las 22:19 UTC, se ejecutaron una sola vez los scripts exactos `pnpm test:integration:storage` y `pnpm test:integration:ai` usando las credenciales gestionadas del mismo proyecto, exclusivamente en memoria, y MariaDB 10.11.14 desechable en loopback `127.0.0.1:13308`. Se descartó el entorno heredado de cada proceso Node y se impuso una URL literal de DB temporal mediante una guardia; nunca se leyó la DATABASE_URL real. El esquema se preparó sin errores SQL y se verificaron 202 FK. Los fixtures fueron sintéticos: diez empleados, cinco puestos y quince registros financieros. No se usaron mocks en estas dos integraciones.

| Comprobación | Resultado |
|---|---|
| Suite exacta almacenamiento/PDF | 1 archivo, **3/3 pruebas**, salida 0, 10.42 s |
| Suite exacta IA | 1 archivo, **6/6 pruebas**, salida 0, 12.37 s |
| PDF generado por el router y subido por storagePut | Descarga HTTP 200, application/pdf, cabecera %PDF-, 2,535 bytes y **2 páginas** verificadas con pdfinfo |
| Insights generados por invokeLLM histórico, sin migrar modelo | JSON persistido y no vacío: 2 factores de éxito, 3 desafíos y 3 recomendaciones; predictedImpact de 378 caracteres |
| Limpieza | Servidor DB terminado, puerto sin listener, datadir y registros sintéticos eliminados |

El flujo inspeccionado efectuó dos generaciones/subidas de PDF y una llamada IA. Las comprobaciones adicionales reutilizaron los objetos y la fila, sin nuevas generaciones. El observador de fetch no produjo metadatos en Vitest/happy-dom: no se afirma el status numérico o modelo devuelto por IA. El helper real únicamente continúa ante response.ok, parseó y persistió el JSON y la prueba terminó correctamente.

OPENAI_API_KEY no se consume en esta integración y no se utilizó. Las credenciales Forge no se copiaron a GitHub ni se guardaron en los artefactos. Dos PDF sintéticos pueden persistir en el almacenamiento externo: la capa no expone DELETE remoto. No contienen expedientes ni datos personales reales. El helper con `gemini-2.5-flash` conserva compatibilidad operativa comprobada aunque ya no figure en el catálogo actual; no se hizo una sustitución silenciosa.

Esta ejecución cierra la solicitud funcional de probar almacenamiento/PDF e IA reales. **No modifica ni convierte en exitosa la ejecución Actions #13**: su clave sigue pendiente de revisión y esta validación local con MariaDB no sustituye el Quality Gate/MySQL 8.4 remoto. La revalidación remota se conserva como parte del pendiente de PR/CI.

Evidencia: `/home/ubuntu/nom035-local-real-integrations/RESUMEN.md`, `test-integration-storage.log`, `test-integration-ai.log`, `verify-pdf.log`, `pdfinfo.log`, `verify-ai.log`, `execution-status.json` y `cleanup.log`. La auditoría de artefactos no encontró credenciales.

## PR confirmado, recarga real y reparación del Quality Gate

El [PR #9](https://github.com/licnava3-a11y/Nom-035/pull/9) se creó y confirmó a las 22:27 UTC, base main y head fix/login-runtime-2026-12-05. Los once archivos iniciales del commit 164f2b5 se verificaron byte a byte contra los probados. No se hizo push directo ni se modificó la protección de main.

El dominio sirvió a las 22:28:19 UTC `fe44965c`, timestamp 1796509143374, idéntico al archivo del checkpoint b6b60f19. Dashboard montado, respuesta 200/redirectCount 0 y auth.me 200/autenticado, con política 120/min. La evidencia sanitizada no contiene datos personales. Se observaron 401 del manifest y 415 de telemetría; no causaron pérdida de sesión ni desmontaje en esta comprobación.

**La recarga normal ahora está verificada.** A las 22:29:09 UTC, window.location.reload diferido 250 ms, seguido de browser_view sin browser_navigate, cambió performance.timeOrigin y produjo navegación `reload`, respuesta 200, redirectCount 0, root montado, fallback oculto y auth.me 200/autenticado. El atajo Control+r previo no recargó y no se cuenta como evidencia. Véanse `reports/login-evidence/published-final-version-2026-12-05.json` y `published-reload-2026-12-05.json`.

Logout a las 22:29:26 devolvió 200/success y auth.me 200/nulo, sin 429. Se pulsó el enlace real de la landing React. Tras seleccionar la cuenta existente, el navegador volvió a `/` a las 22:30:26, mostró el fallback propio aw-login-btn y el siguiente browser_view quedó en about:blank a las 22:30:44. No se reabrió el dominio entre esas observaciones. La recarga aprobada no convierte el retorno automático en aprobado. No se aceptaron términos de la aplicación por la usuaria.

La ejecución hermética del bundle existente con jsdom/VM y red bloqueada monta root y retira fallback con auth pendiente, nulo y usuario sintético; este último llega a /dashboard. No reproduce about:blank ni sustituye el navegador real. La ruta `/` usa LandingPage, no Home. No se cambiarán cookies/nonce/arquitectura por hipótesis. Se identificó también que localStorage.setItem sin captura puede desmontar root si Storage lanza SecurityError, pero no hay evidencia de ese fallo en producción y tampoco reproduce fallback → about:blank.

Quality Gate #31, [run 47576935062](https://github.com/licnava3-a11y/Nom-035/actions/runs/47576935062), concluyó fallido a las 22:31 UTC. MySQL 8.4, preparación del esquema y los tres chequeos de tipos aprobaron. La suite real ejecutó 117 archivos/1,612 pruebas: 1,610 aprobadas y 2 fallidas, ambas de documents.test.ts. El log bruto confirmó ER_NO_REFERENCED_ROW_2/1452 en documents_created_by_users_id_fk: ctx.user.id=1 no existe en la DB aislada. No se trata este run como aprobado.

Se sustituyó el fixture por un administrador real con ID dinámico. Contexto y firmas usan su ID; se verifican filas de documento/firma y se limpian únicamente sus documentos, hijos y usuario, en orden compatible con FK. La guardia impide escrituras fuera de DB loopback con marcador de pruebas. Sin quitar FK ni añadir mocks o exclusiones, el fixture final tipado aprobó 4/4 en MariaDB desechable a las 22:38 UTC, con red externa bloqueada y entorno vacío. Cleanup confirmó proceso terminado, puerto sin listener y datadir eliminado. Dos intentos previos de preparación fallaron por PATH y ejecución como root antes de correr tests; no se cuentan como pruebas aprobadas. Evidencia: `/home/ubuntu/nom035-documents-fixture-validation/focused-test.log` y `cleanup.log`.

Los cuatro checks heredados fallaron antes de evaluar código por caché pnpm previo a instalación y permisos de comentarios. Se corrigió el orden en tres workflows: pnpm/action-setup@v4 sin versión competidora, luego setup-node/cache; permisos únicamente contents:read, issues:write y pull-requests:write. Los comandos reales de validación/E2E se preservaron. Los continue-on-error heredados de lint/format/tipos siguen presentes: un verde de esos jobs no demuestra por sí solo ausencia de avisos. Catorce regresiones nuevas aprobaron; el conjunto final aprobó 6 archivos/113 pruebas y check:server.

Los cinco archivos de CI/fixture se guardaron sólo en la rama del PR, commit `7dbba30a384f15633b140647262c41e595655304`, y se verificaron byte a byte. Se revalidará el Quality Gate sobre ese head antes de declarar verde o fusionar. Integration #13 sigue fallido por credencial Forge; las nueve integraciones reales locales ya aprobadas no cambian su resultado.

## Quality Gate aprobado y últimas correcciones locales

El Quality Gate #32, [run 47578017759](https://github.com/licnava3-a11y/Nom-035/actions/runs/47578017759), concluyó **success** sobre el head exacto `7dbba30a384f15633b140647262c41e595655304`. Aprobaron MySQL8.4, esquema íntegro, tres chequeos de tipos, suite completa test:ci, build, artefactos, comentario de presupuesto y limpieza de contenedores. El resultado se recibió a las 22:43 UTC. Las evidencias API son `quality-47578017759-run.json` y `quality-47578017759-jobs.json` en `/home/ubuntu/nom035-delivery/`. No se infiere el conteo de tests de ese run: no se ha extraído su resumen bruto.

Dos checks opcionales detectaron problemas adicionales verificables. TypeScript compiló con salida0 pero su contador generó dos ceros, y GitHub rechazó el output multilínea. El parche ejecuta tsc una sola vez, registra exit_code real y cuenta errores con awk; falla ante errores TS o fallos noTS, y el comentario usa variables de entorno, no interpolación JS de outputs. Sus 31 regresiones aprobaron y los bloques exactos ejecutados localmente produjeron `exit_code=0` y `error_count=0` una sola vez.

E2E falló antes de las pruebas: Playwright1.58.2 no admite la imagen Ubuntu26.04 del runner dinámico. Se fijó Ubuntu24.04, preservando especificaciones, versión y comandos reales. El comentario anterior informó 0/0 de forma engañosa. Ahora revisa outcome de ejecución y estadísticas del reporte, incluidas suites anidadas/múltiples proyectos, y no informa éxito con cero pruebas, todas omitidas, fallo de preparación ni reporte ausente, viejo, futuro o inválido. Treinta y cinco regresiones del formateador VM aprobaron. Estas pruebas del workflow no son una ejecución E2E real.

La persistencia de auth en `useMemo` lanzaba si localStorage.setItem tenía SecurityError; el fallo de render podía desmontar root, pues NotificationProvider está fuera de AppErrorBoundary. Se reprodujo con React/createRoot/act en happy-dom. El caché es ahora un efecto protegido después de commit; auth.me permanece la autoridad, sin restaurar sesión desde caché ni convertir fallos de red en redirecciones. El throttle de3s protege get/set/remove de sessionStorage y conserva respaldo useRef. Las 34 regresiones aprobaron; contra el hook original aislado fallaron23 y aprobaron11. **No se ha observado ese error Storage en producción ni se demuestra que explique about:blank.**

La validación final de estos parches junto con OAuth, auth-cycle, limitadores, FK y Quality Gate aprobó **8archivos/199pruebas**, salida0 a las 22:49:57UTC. Tipos cliente/servidor aprobaron. El build final terminó con salida0 a las 22:50:41UTC; conserva un asset por encima del presupuesto y la advertencia de tamaño del bundle servidor. No se volvió a introducir manualChunks para silenciar advertencias.

Los seis archivos de código finales y esta documentación aún deben incorporarse a la rama del PR y aprobar el Quality Gate sobre su nuevo SHA. El verde anterior no acredita ese head futuro. El retorno OAuth automático y la credencial externa de Actions #13 siguen pendientes; no se fusionó main, no se copió ninguna clave y no se declara el login completo corregido.

## Validación del head final y publicación estable

El PR9 incorporó los diez archivos finales en `248950ed5e6e7bf2f2c6f71959a7429148734c24`. La carga conservó rutas completas y rama existente; fetch público y comparación byte a byte aprobaron10/10. El PR sigue abierto y main no se fusionó. [Quality Gate #33, run47579371522](https://github.com/licnava3-a11y/Nom-035/actions/runs/47579371522) terminó **success** a las22:58:29UTC sobre ese SHA: MySQL8.4, esquema, tipos servidor/cliente/seguridad prioritaria, suite, build, artefactos y comentario. El log bruto autentificado confirmó **120archivos/1712pruebas aprobadas**, duración129.39s. El extracto sanitizado está en `/home/ubuntu/nom035-delivery/quality-head3-test-summary.txt`.

[TypeScript independiente, run47579371393](https://github.com/licnava3-a11y/Nom-035/actions/runs/47579371393) también concluyó success: compilador real y contador aprobaron. [E2E, run47579371477](https://github.com/licnava3-a11y/Nom-035/actions/runs/47579371477) concluyó failure. Instalación de browsers, arranque del servidor y readiness aprobaron, pero la colección falló con `Cannot find module tests/fixtures/mock-auth` en los tres specs heredados, seguido de `No tests found`/exit1. No se ejecutaron las aserciones de navegador de esos specs. La fixture inexistente no se restaura como mock ni se omiten specs para obtener un verde. Una reparación correcta requiere autenticación real sintética y DB aislada; no se puede acreditar esta suite como aprobada.

El checkpoint `d693da15` se publicó y el dominio comenzó a servir `7e314761`, timestamp1796511145030, desde22:56:10UTC. La recarga real diferida del dashboard a las22:59UTC cambió timeOrigin, sirvió `/assets/index-DeAFqv3W.js`, mostró navigation.type=reload/status200/redirect0, rootmontado/fallbackoculto y auth.me200/autenticado. Versión y timestamp coinciden exactamente con el archivo local del checkpoint. Evidencia sanitizada: `reports/login-evidence/published-head3-reload-2026-12-05.json`. La URL de vista previa vigente respondió200 en raíz y health; no se usa la URL obsoleta de otro sandbox.

La última prueba de retorno OAuth automático no aprobó. LogoutHTTP real a las23:02:07 devolvió200/success y auth.me200/nulo; no se probó el control UI de logout porque el aviso legal requiere decisión de la usuaria. Se abrió raíz y pulsó su enlace real LandingReact. El portal era ventana principal, sin opener. Seleccionar la cuenta existente volvió a `/`23:03:25 con fallbackpropio, y el siguiente consoleexec23:03:44 encontró about:blank/originnull/rootno. No se navegó manualmente al dominio entre esas observaciones, no hubo checkpoint/redespliegue en el recorrido y no se aceptaron términos. Esta observación no acredita la causa; requiere verificar manualmente el retorno sin reabrir la web antes de cerrar el incidente.

Almacenamiento/PDF e IA reales ya están cerrados funcionalmente (3/3 y6/6), pero la credencial de Actions Integration#13 sigue siendo un bloqueo distinto de CI. El todo actualizado cierra PR/QualityGate y publicación/recarga; conserva loginautomático y revalidaciónexterna/E2E como pendientes comprobables. No se declara el proyecto completamente concluido.

## Sesión observada después del control manual — 6 de diciembre

La usuaria respondió «Tome el control» a las07:37:27UTC. Sin browser_navigate ni reabrir el dominio, browser_view07:37:39 mostró `/dashboard` montado. A las07:38:01, versióncf7f46d3/timestamp1796512040168 coincidió con checkpointee55821a; auth.me200/autenticado, rootmontado yfallbackoculto. La entrada NavigationTiming era `/`, tipo navigate y redirectCount1. El estado final confirma acceso, pero por sí solo no demuestra que no se reabriera la URL durante el control manual. Se solicitó confirmación explícita diferida del recorrido; no se asume una respuesta.

Una recarga real diferida a las07:39:59, seguida de browser_view sin browser_navigate, cambió timeOrigin y mantuvo dashboard/autenticación. El registro07:40:22 confirmó tipo reload/status200/redirectCount0/auth.me200/autenticado/rootmontado. Evidencias sanitizadas: `reports/login-evidence/manual-takeover-observation-2026-12-06.json` y `manual-session-reload-2026-12-06.json`. No se aceptó el aviso legal de la usuaria. La sesión y su persistencia están acreditadas; la llegada automática OAuth sigue pendiente de su confirmación.

### Bloqueo adicional confirmado después del login

A las 07:43:19 UTC, una inspección de solo lectura en `/dashboard` contó dos diálogos del Aviso de Privacidad y dos controles con ID `terms-check`. El código confirma dos montajes: `App.tsx:TermsGuard` y `DashboardLayout.tsx`. Este defecto afecta foco, etiquetas y la interacción posterior al login; no explica por sí solo el about:blank del retorno OAuth. Se está consolidando en un único guard con pruebas, sin cambiar texto legal, versión, endpoint ni requisito de aceptación. No se ha aceptado ningún aviso por la usuaria. Evidencia: `reports/login-evidence/duplicate-legal-dialogs-2026-12-06.json`.

## E2E con autenticación real — 6 de diciembre, 08:25 UTC

Se reparó la fixture inexistente sin restaurar mocks: login HTTP bcrypt real, cookie emitida por backend retenida en el navegador y auth.me con identidad dinámica. El runner usa entorno vacío, DB loopback inequívocamente de prueba, copia del proyecto sin secretos y TLS sintético local para respetar SameSite=None/Secure. CI configura MySQL8.4; la corrida local usó MariaDB10.11.14 en un namespace únicamente loopback. No se modificaron políticas de cookies ni se inventaron sesiones. El preflight verificó anónimo/nulo, contraseña incorrecta401, login200, términos exclusivamente sintéticos y logout/nulo.

La corrida completa mantuvo los30escenarios y seis proyectos: **180 ejecutadas,47aprobadas,133fallidas,0omitidas,0flaky**, sin errores globales y salida1 preservada. Las180 adjuntaron evidencia de autenticación real aprobada. Duró29.7minutos. El esquema, semilla y limpieza terminaron; datadir/copia temporal eliminados y puertos13309/3000/3443 sin listeners en el namespace. Esto acredita autenticación local sintética, **no el retorno OAuth publicado**. Evidencia sanitizada versionada: `reports/e2e-evidence/baseline-2026-12-06.json` y `http-auth-2026-12-06.json`. La línea base completa está preservada fuera del proyecto en `/home/ubuntu/nom035-e2e-baseline-2026-12-06/`.

Los fallos revelan defectos reales posteriores al login: contrato de búsqueda con columnas inexistentes, minutas con nombres/estados incompatibles, controles de eliminación ausentes en evaluaciones/certificados, DECIMAL de gastos tratado como number, métricas que interpretan mal la tupla MySQL y el flujo de bases sin recuperación/validación/navegación/IDs correlacionados. Se reparan por unidades acotadas con regresiones; no se modifican expectativas E2E ni se falsean semillas para conseguir verde. Dos contratos estáticos CI heredados aún exigen comandos anteriores y se alinearán al runner real, conservando controles de resultados honestos.

La duplicación del aviso legal ya se corrigió en código: un único TermsGuard derivado del backend, sin latch local, reiniciado por identidad; DashboardLayout dejó de montar otro modal. Aprobó12pruebas runtime propias y34deStorage (46/46), además de tipos cliente. `TermsAcceptanceModal.tsx` conserva idénticos bytes, texto legal, versión, endpoint y requisito de scroll/casilla/botón. Todavía falta publicar y verificar esta corrección; no se aceptaron términos por la usuaria.

### Reparaciones posteriores a la línea base, pendientes de E2E conjunto

Las siete unidades terminaron sus cambios y regresiones locales. Búsqueda usa columnas reales y DTO estable; minutas correlacionan nombres/estados del esquema con su UI y conservan relaciones al editar; gastos normalizan DECIMAL sin pérdida de centavos; métricas interpretan `[rows,fields]` correctamente y parametrizan rangos temporales; bases procesan selección desde búsqueda/calendario, validación visible, borradores por identidad y aprobadores mediante `users.id`, no ID de membresía. Certificados mantienen el propietario en SELECT y DELETE y las evaluaciones protegen intentos existentes. Aún no se declara E2E aprobado con esos cambios.

Se precisa un hallazgo de la línea base: **los botones de eliminar evaluaciones y certificados sí existían**. La prueba dependía de `svg.lucide-trash-2`, mientras Lucide instalado genera `lucide-trash2`. Era un selector obsoleto, no ausencia de funcionalidad. No se conserva una clase artificial añadida al producto sólo para satisfacer ese selector. E2E ahora exige el botón real por rol y nombre accesible `Eliminar…`; los controles de evaluaciones, certificados, gastos, departamentos y minutas tienen etiquetas claras. Se mantienen todos los escenarios y las aserciones de confirmación/cancelación y persistencia. Las nuevas restricciones de permiso/propietario/pending son mejoras de seguridad y UX separadas de esa causa.

El conjunto de CI ya quedó alineado al runner real: 67/67 pruebas; CI+TermsGuard+Storage113/113 y guardas Node21/21. La compilación integrada detectó dos errores nuevos TS18047 en el contexto del middleware de certificados; se añadió una guardia explícita UNAUTHORIZED antes de acceder al usuario, sin eliminar permisos ni usar casts. Se está revalidando el tipado final. La observación de producción08:29UTC aún servía cf7f46d3, autenticada y con dos avisos; no se confunde el checkpoint a3ca4557 con su publicación efectiva.

## Segunda corrida completa y estado publicado — 6 de diciembre, 09:01 UTC

El guard legal único sí quedó publicado y verificado después de la observación anterior: checkpoint `a3ca4557`, versión `0e462766`, timestamp `1796545690929`. A las08:40:47UTC, una recarga real sin browser_navigate cambió timeOrigin, devolvió HTTP200/redirectCount0 y conservó auth.me200/autenticado, raíz montada y exactamente un diálogo/un checkbox de términos. La observación de solo lectura09:01:09UTC volvió a confirmar esa misma versión, sesión y guard único. No se aceptaron términos por la usuaria. Evidencia: `reports/login-evidence/single-legal-guard-published-2026-12-06.json`. Esta persistencia no sustituye la confirmación aún pendiente del retorno OAuth automático.

La segunda corrida completa, con fuente congelada08:40, terminó a las08:58UTC: **180ejecutadas,134aprobadas,46fallidas,0omitidas,0flaky**, sin errores globales; las180 contienen adjunto `real-http-authentication`. La primera fue47/133. Por navegador: Chromium23/7, Firefox23/7, WebKit22/8, mobileChrome20/10, mobileSafari23/7 y tablet23/7 (aprobadas/fallidas). Se preservaron los30escenarios/seisproyectos y el exit1. La limpieza confirmó namespace únicamente loopback, puertos de DB/servidor/TLS sin listeners y datadir eliminado. Copia íntegra: `/home/ubuntu/nom035-e2e-second-2026-12-06/`; no se sobreescribirá al preparar otra corrida.

La suite exacta `pnpm test:ci`, con esquema y202FK en MariaDB desechable, entorno vacío y sin salida de red, aprobó **130archivos/1897pruebas** entre08:42 y08:46UTC. Cleanup aprobado. No es un Quality Gate remoto/MySQL8.4 ni acredita los parches posteriores: se ejecutó sobre el árbol de trabajo mientras se preparaban reparaciones adicionales, por lo que la validación final deberá repetirla sobre una copia congelada. Los tipos cliente/servidor y build anteriores aprobaron, pero también deben repetirse tras integrar los últimos cambios.

### Causas nuevas comprobadas por la segunda corrida

1. `customPermissions` de filas reales llegó como JSON string. El operador `in` tanto en la interfaz de certificados como en la autorización central producía excepción; gastos devolvía500 y se presentaba engañosamente vacío. Se añadió normalización compartida estricta de objeto/JSON, prioridad de denegaciones y fallo cerrado ante datos inválidos, sin ampliar las matrices de roles. Certificados y evaluaciones usan el hook central. **119regresiones aprobadas**. Gastos muestra carga/error/reintento y vacío solo después de éxito; sus pruebas de UI/lista/driver suman72aprobadas. Aún deben pasar por HTTP/E2E real en la próxima copia.
2. Drizzle eliminaba calificadores de una subconsulta inline en departments.list y getHierarchy, convirtiendo la correlación en `employees.departmentId = employees.id`. El conteo devolvía0 o se inflaba por colisiones. Se sustituyó por `db.$count` correlacionado; los datos legítimos de semilla no cambiaron. El padre extendió la regresión a jerarquía: reprodujo2fallos nuevos y después aprobó16/16 con SQL real generado/evaluado en memoria y solo driver simulado, sin N+1. No equivale a DB MySQL real.
3. Calendario conserva selectores ambiguos de icono/combobox que también seleccionan controles del sidebar/header; el flujo de creación de bases espera un campo `success` ausente aunque la creación persiste; WebKit conservó un diálogo de búsqueda cerrado pero visible; mobileChrome mostró intercepción de botones por el header. Se reparan en cinco unidades acotadas, junto con verificación de eliminación de minutas. No se omitirán escenarios ni se forzarán clics para ocultar estos defectos.

**Todavía pendientes:** E2E completo con las últimas reparaciones, tipos/build/suite congelada, checkpoint final/publicación y PR protegido con un nuevo Quality Gate sobre su SHA. El verde1712 del head248950e no cubre estos cambios. Acceso OAuth automático sigue sin confirmación explícita; ActionsIntegration13 mantiene su bloqueo independiente de credencial Forge. Las nueve integraciones reales ya aprobadas no se vuelven a consumir.

## Tercera corrida y validación congelada — 6 de diciembre, 09:28 UTC

El conjunto funcional integrado pasó `check:server`, `check:client`, `check:type-safety` y build de producción con salida0 a las09:09UTC. Build44.51s; persiste un asset de layout fuera del presupuesto, sin reintroducir manualChunks. Las cinco unidades adicionales terminaron: calendario accesible, ciclo instantáneo de paleta de búsqueda, contrato batch de creación/aprobación, contención horizontal móvil y regresión de eliminación de minutas. La contención móvil fue reproducida en Chromium real: el toolbar ampliaba el layout viewport a884px aunque el visual viewport era393px; se limita overflow al contenido móvil y se conserva escritorio y scroll vertical. La regresión separada usa navegadores reales con HTML estático fiel, no el backend ni el E2E del producto.

La tercera E2E completa,09:09–09:26UTC, terminó **168aprobadas/12fallidas de180**,0omitidas/0flaky, sin errores globales y cleanup completo. La firma/aprobación real de bases ya pasó en los seis proyectos. WebKit también cerró la búsqueda correctamente; calendario, certificados, gastos y métricas ya superaron sus bloqueos anteriores. Archivo íntegro preservado: `/home/ubuntu/nom035-e2e-third-2026-12-06/`.

Los doce fallos son dos contratos del arnés, cada uno repetido en los seis proyectos. Departamento abría el modal y después intentaba leer la fila de fondo por rol: Radix oculta correctamente ese fondo del árbol accesible. Se captura el conteo de la fila **antes** de abrir; el conteo ya se contrasta con API real. El borrado de minuta sí recibió HTTP exitoso pero el spec trataba el arreglo de httpBatchLink como objeto individual, produciendo success undefined. Se valida ahora un sobre individual estricto —batch de un elemento u objeto directo— y se conservan HTTPsuccess, tRPCsuccess, alerta nativa, ausencia del ID por API y recarga.

La primera suite congelada usó hashes de1458archivos, esquema202FK y ninguna diferencia posterior de fuente: **138archivos/2096pruebas aprobadas y1archivo/1prueba fallidos**,2097totales. La regresión antigua de certificados esperaba mantener abierto el diálogo al revocar can_delete, mientras el parche seguro ya lo desmontaba. Se actualizó para exigir cierre, control desconectado, ausencia de botones, ninguna mutación aun ante un evento pendiente y fila conservada. El producto no cambió después del build aprobado; solo se corrigieron contratos de prueba y la copia explícita del nuevo helper.

Preflight posterior: **5archivos/92pruebas aprobadas**,21guardas y colección180/seisproyectos conservada. No hay exclusiones nuevas. Quality Gate prepara Chromium/WebKit sobreUbuntu24.04 para ejecutar también la regresión real de layout; no se omite por faltar motores. Comenzaron otra suite congelada y una cuarta E2E completa a las09:28UTC. Siguen pendientes sus resultados finales, PR/nuevoGate/publicación verificada y los dos bloqueos externos ya descritos. No se interpreta168/180 como cierre completo.
## Cuarta corrida, CI final aprobada y recarga publicada — 6 de diciembre, 09:48 UTC

La suite exacta `test:ci` sobre copia congelada terminó con salida0: **140archivos/2109pruebas aprobadas**, duración226.66s,09:29–09:33UTC. Esquema202FK y cleanup confirmados: namespace solo loopback, listener DB ausente, datadir y copia eliminados. Se preservó en `/home/ubuntu/nom035-functional-remediation/ci-frozen-2109-approved/`. La comparación de hashes no encontró diferencias de código al finalizar; después únicamente cambió `tests/e2e/busqueda-confirmaciones.spec.ts`. Por tanto, esa CI acredita todo el producto y los unitarios congelados, no la ejecución del ajuste E2E posterior ni MySQL8.4 remoto.

La cuarta E2E,09:29:32–09:45:45UTC, produjo **179aprobadas/1fallida de180**,0omitidas/0flaky,180adjuntos de autenticación HTTP real y ningún error global. Chromium/WebKit/móvil/tablet aprobaron30/30; Firefox29/30. Se preservó completa en `/home/ubuntu/nom035-e2e-fourth-2026-12-06/`, con resumen sanitizado `reports/e2e-evidence/fourth-2026-12-06.json` y cleanup completo. No es180/180.

El único fallo restante fue el observador de Firefox: `response.json()` lanzó `Protocol error (Network.getResponseBody): NS_ERROR_FAILURE`/`nsIStreamListener.onDataAvailable` en la confirmación de borrado de minuta, después de aprobar `response.ok()`. No fue un error SQL ni una respuesta `success:false`. Se retiró exclusivamente la lectura del cuerpo mediante el protocolo del navegador: ahora se exige la alerta nativa real del `onSuccess`, ausencia de la fila concreta por GET HTTP independiente con sobre tRPC estricto, conservación de otra minuta y ambas condiciones después de recargar. No se repite DELETE, intercepta la respuesta, fabrica success, omite escenario ni añade retry/force. La observación directa del campo JSON de esa mutación no se afirma: su éxito funcional se acredita con UI y persistencia independientes. Preflight79/79, guardas21/21 y colección180 conservados. La quinta corrida completa comenzó09:47UTC; su resultado todavía está pendiente.

El dominio sirvió `20ded527`/timestamp1796549392086, idéntico al archivo del checkpoint `e0710a40`. Una recarga real `window.location.reload`, sin reabrir URL, cambió timeOrigin1796546435732.9→1796550472287.7 y la observación09:48UTC confirmó tipo reload/HTTP200/redirectCount0, `/dashboard`, auth.me200/autenticado, rootmontado, fallbackoculto y un diálogo/un checkbox legal. No se aceptaron términos. Evidencia sanitizada: `reports/login-evidence/functional-checkpoint-reload-2026-12-06.json`. Preview local health respondió200.

Siguen abiertos la quinta E2E, sincronización del conjunto funcional en PR9/nuevoQualityGateMySQL8.4, confirmación humana explícita del retorno OAuth automático y el bloqueo independiente de credencial de ActionsIntegration13. Las nueve integraciones reales ya aprobadas no se repitieron ni se copiaron claves.

## Quinta corrida completa aprobada — 6 de diciembre, 10:03 UTC

La quinta E2E terminó con salida0 y **180/180 pruebas aprobadas**,0fallidas/omitidas/flaky,180adjuntos de autenticación HTTP real y ningún error global. Playwright09:47:37–10:03:28UTC,951.15s; el arnés completo concluyó10:03:30UTC. Los seis proyectos —Chromium,Firefox,WebKit,mobileChrome,mobileSafari,tablet— aprobaron30/30 cada uno. La prueba de borrado Firefox ahora aprobó con alerta nativa, lectura HTTP independiente y recarga; no se repitió la mutación ni se utilizó su cuerpo inaccesible para simular un éxito. Se conservaron los30escenarios,workers1/retries0 y todas las comprobaciones funcionales.

La progresión completa fue47→134→168→179→180aprobadas sobre180 en cada corrida. Se archivó intacta la quinta en `/home/ubuntu/nom035-e2e-fifth-2026-12-06/`, sin sobrescribir las cuatro anteriores. El resumen sanitizado `reports/e2e-evidence/fifth-2026-12-06.json` conserva las estadísticas, los180adjuntos y cleanup: namespace solo loopback, listeners de DB/servidor/TLS ausentes, datadir y copia eliminados. No contiene cookies ni identidades.

Se cierra únicamente la reparación/E2E funcional local en todo.md. La CI congelada140archivos/2109pruebas y los tipos/build de producto siguen aprobados. Todavía debe sincronizarse este conjunto mediante PR9 y aprobar un nuevo Quality Gate/MySQL8.4 sobre su SHA exacto; la validación local MariaDB10.11 no lo sustituye. También permanecen abiertos el retorno OAuth automático pendiente de confirmación humana explícita y la credencial independiente de ActionsIntegration13. No se han repetido las integraciones reales ya aprobadas ni se han copiado claves.
