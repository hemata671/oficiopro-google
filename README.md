# Guardián de Google

Repositorio **separado** que guarda unos secretos de Google y hace, sin intervención, una lista cerrada de operaciones de
Google para un repositorio principal privado. La app de Claude **no** está instalada aquí: ninguna sesión de Claude puede
leer estos secretos ni cambiar este código o sus workflows. Diseño completo: `docs/GUARDIAN_GOOGLE.md` del repositorio
principal. Este repositorio no contiene datos privados, credenciales ni código del repositorio principal.

## Qué hace (y nada más) — versión 2
- Lee del repositorio principal (el único al que da acceso de escritura el token `OFICIOPRO_TOKEN`), rama de referencia,
  el archivo `estado/google-solicitud.json` y, si es de lote, el plan de ese lote. Solo datos: nunca ejecuta código de ese
  repositorio, y no lee ni su diario ni ninguna «aprobación» suya.
- Solicitudes permitidas: `{"id","accion":"comprobar"}` y `{"id","accion":"lote","lote","fase":"token"|"alta"}`.
- Lotes: solo sitios `https://<proyecto>.pages.dev/`, como mucho 50 webs, y la fase `alta` solo si la web responde 200. Las
  peticiones a Google las construye el guardián; las URLs del plan no se usan. Repite siempre todas las operaciones de la
  fase (son idempotentes): nada externo puede hacer que se salte una.
- Escribe la respuesta en el repositorio principal, rama `google/resultados`, archivo `respuestas/<id>.json`: códigos HTTP,
  recuentos y el token META (público). Nunca tokens ni secretos. El registro de Actions solo muestra el id y un resumen sin
  nombres; los errores que no son suyos salen genéricos (sin trozos de archivos).

## Aprobaciones: solo el propietario, solo aquí
Un lote solo se ejecuta si `aprobaciones/*.txt` de **este** repositorio tiene un bloque así (solo el propietario puede
escribir aquí; el repositorio principal no puede aprobar nada):

```
lote <lote>
plan <hash completo del plan, 64 caracteres>
caduca AAAA-MM-DD        (como mucho 7 días)
https://<proyecto>.pages.dev/   (una línea por sitio aprobado)
```

Varios bloques, separados por una línea en blanco, aprueban varios lotes de una vez. Para revocar: borrar el archivo.
El repositorio principal genera el bloque y un enlace que abre aquí el archivo ya relleno: solo hay que pulsar
«Commit changes».

## Registro de respuestas
Tras escribir una respuesta, el trabajo `registrar` (sin secretos) guarda su huella sha-256 en `registro/<id>`. El
repositorio principal solo acepta respuestas con la huella registrada aquí, y el guardián solo da por atendida una solicitud
registrada aquí: una respuesta falsa no vale y se sobrescribe.

## Secretos (Settings → Secrets and variables → Actions)
`GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN` y `OFICIOPRO_TOKEN` (token de grano
fino de GitHub: solo el repositorio principal, permiso «Contents: Read and write»). Opcional: `OFICIOPRO_REPO`.

## Cambiar este código
Solo el propietario: editando aquí, o dando acceso temporal a la app de Claude y quitándolo después.
