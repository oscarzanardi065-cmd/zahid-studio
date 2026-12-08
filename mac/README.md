# Zahid Studio para Mac

La misma app de Windows (arrastras un video, la IA lo edita sola con Claude Code + HyperFrames,
porcentaje en vivo, chat para pedir cambios, lista de videos), hecha con Electron para macOS.

## Para la persona que la usa (instalar en su Mac)

1. Descarga **ZahidStudio-Mac.dmg** desde
   https://github.com/oscarzanardi065-cmd/zahid-studio/releases/latest
2. Ábrelo y arrastra **Zahid Studio** a **Aplicaciones**.
3. **La primera vez la Mac la bloquea** (la app no está firmada por Apple; eso cuesta 99 USD al año). Es normal:
   - **macOS 14 o más viejo:** en Aplicaciones, clic derecho (o Control + clic) en Zahid Studio → **Abrir** → **Abrir**.
   - **macOS 15 (Sequoia) o más nuevo:** ábrela una vez (dice que no se puede), toca **Listo**, ve a
     **Ajustes del Sistema → Privacidad y seguridad**, baja hasta «Zahid Studio se bloqueó» y toca **Abrir igualmente**.
   - Solo se hace una vez.
4. La app instala sola lo que necesita (Node.js, FFmpeg, Claude Code, HyperFrames y el «oído» de la IA, ~1 GB).
   Si sale una ventana de Apple para instalar «herramientas de línea de comandos», toca **Instalar**.
   No pide la clave de la Mac para nada de esto.
5. Al final toca **Conectar mi cuenta de Claude**: se abre la Terminal y el navegador, inicias sesión
   (cuenta Pro o Max) y vuelves a la app.

Los videos quedan en **Películas → Zahid Studio**. Se actualiza sola cada vez que se abre.

## Qué tiene (igual que Windows)

- Arrastrar o elegir un video/audio; cuadro opcional «¿Algo especial?».
- Claude Code sin ventana (`claude -p --output-format stream-json`) con HyperFrames.
- Porcentaje en vivo con la Cybertruck, etapas y lo que va haciendo la IA (líneas «» …»).
- Nunca dice «listo» si `final.mp4` no existe, no es nuevo o no es un video válido (ffprobe).
  Un final roto se renombra a `final-roto.mp4`.
- Chat al 100 % para pedir cambios; si el video nuevo sale roto, vuelve al anterior.
- Menú lateral: buscar (sin importar tildes), ordenar, cambiar nombre, eliminar a la Papelera.
- Varios videos a la vez; el que termina sin mirarlo queda «¡Listo! Toca para verlo».
- Errores claros: cuenta, límite de Claude (con la hora en que se libera), sin internet, IA pegada, Reintentar sigue donde quedó.
- Soltar un video sobre el icono del Dock o «Abrir con → Zahid Studio».

## Cómo está armado

```
shell/      arranque (va dentro del .dmg, casi nunca cambia). Elige qué versión de core abrir y vuelve
            a la anterior si una actualización no llega a abrir.
core/       la app de verdad (se actualiza sola): main.js (ventana), runs.js (la IA), setup.js
            (primer arranque), update.js (actualizaciones), ui/ (pantallas)
test/       pruebas con un claude FALSO (nunca se usa la IA real en pruebas)
scripts/    empaquetar-mac.js (.app + .dmg, solo en Mac), crear-actualizacion.js (paquete de actualización)
ci/         workflow de GitHub Actions y script para copiarlo al repo
```

## Actualizaciones (no tocan a Windows)

- La Mac lee **`version-mac.json`** (archivo aparte). Las apps de Windows siguen leyendo `version.json`.
- `core/canal.txt` = links a `version-mac.json` (GitHub; Drive si se llenan los ids en `publicacion-mac.json`).
- Se baja el paquete, se revisa el sha256, que los `.js` lean bien y que sea la versión anunciada; se
  instala en `~/Library/Application Support/Zahid Studio/core/v<versión>` y la app se reabre sola
  (espera a que no haya videos editándose ni nada escrito).
- Si la versión nueva no llega a abrir, el siguiente arranque vuelve a la anterior y no la reintenta.
- Si una versión necesita un arranque nuevo (`minShell`), el aviso verde manda a bajar el `.dmg` nuevo.

### Sacar una versión nueva

1. Cambiar `version` en `core/core.json` (por ejemplo `1.0` → `1.1`).
2. `node scripts/crear-actualizacion.js "Qué cambió"` → queda en `entrega-mac/actualizacion/`.
3. En el repo: copiar el zip a `paquetes-mac/v1.1/ZahidStudio-mac-core.zip`, subirlo, y **después**
   `version-mac.json` a la raíz. Las Mac instaladas se actualizan solas al abrir.

### Sacar un .dmg nuevo (para gente nueva o si cambia `shell/`)

1. `powershell -ExecutionPolicy Bypass -File ci\preparar-repo.ps1` (copia `mac/` y el workflow al repo local).
2. Revisar, hacer commit y push. En GitHub: **Actions → «Zahid Studio para Mac (.dmg)» → Run workflow**
   (el .dmg queda en *Artifacts*), o una etiqueta `mac-v1.0` para publicarlo en *Releases*.

## Pruebas

```
node test/run-tests.js
```

38 pruebas con el claude falso (`test/fake-claude.js`): edición completa, sin final, final roto, límite,
cuenta, sin internet, IA colgada, Reintentar con `--resume`, conversación perdida, chat (cambio, video roto,
pregunta), varios videos a la vez, lista, eliminar, cerrar en medio, actualizaciones (servidor local) y
vuelta atrás. `test/ui-shots.js` abre la ventana real de Electron y saca capturas de cada pantalla.

**No probado en una Mac de verdad** (no había una): la instalación real de Node/FFmpeg/Claude/HyperFrames,
la ventana de Apple de Git, conectar la cuenta por la Terminal, Gatekeeper, el .dmg, «Abrir con» y la
reapertura después de actualizar. El workflow corre las pruebas también en la Mac de GitHub.
