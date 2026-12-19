# Guardián de Google

Repositorio **separado** que guarda unos secretos de Google y hace, sin intervención, una lista cerrada de operaciones de
Google para un repositorio principal privado. La app de Claude **no** está instalada aquí: ninguna sesión de Claude puede
leer estos secretos ni cambiar este código o sus workflows. Diseño completo: `docs/GUARDIAN_GOOGLE.md` del repositorio
principal. Este repositorio no contiene datos privados, credenciales ni código del repositorio principal.

## Qué hace (y nada más)
- Lee del repositorio principal (el único al que da acceso de escritura el token `OFICIOPRO_TOKEN`), rama de referencia,
  el archivo `estado/google-solicitud.json` y, si es de lote, el plan, la aprobación y el diario de ese lote. Solo datos:
  nunca ejecuta código de ese repositorio.
- Solicitudes permitidas: `{"id","accion":"comprobar"}` y `{"id","accion":"lote","lote","fase":"token"|"alta"}`.
- Lotes: solo con aprobación del propietario vigente para ese plan exacto (hash recalculado aquí), solo sitios
  `https://<proyecto>.pages.dev/`, como mucho 10 webs, y la fase `alta` solo si la web responde 200. Las peticiones a Google
  las construye el guardián; las URLs del plan no se usan.
- Escribe la respuesta en el repositorio principal, rama `google/resultados`, archivo `respuestas/<id>.json`: códigos HTTP,
  recuentos y el token META (público). Nunca tokens ni secretos. El registro de Actions solo muestra un resumen.

## Secretos (Settings → Secrets and variables → Actions)
`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN` y `OFICIOPRO_TOKEN` (token de grano
fino de GitHub: solo el repositorio principal, permiso «Contents: Read and write»). Opcional: `OFICIOPRO_REPO`.

## Cambiar este código
Solo el propietario: editando aquí, o dando acceso temporal a la app de Claude y quitándolo después.
