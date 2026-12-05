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
