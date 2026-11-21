# Auditoría E2E — opencode-mcp

**Fecha**: 2026-11-20 · **Scope**: matriz completa (flujo principal, paralelismo, worktree, continue, cancel, errores, persistencia, permisos)
**Entorno**: opencode 1.19.5 · Node 24.22.2 · repo HEAD `6f5b58b` · servidor de prueba: `fcd6b79a-…` (puerto 4096, root = repo)
**Salvedad clave**: el proceso MCP que sirvió esta sesión arrancó a las 16:00 con el build anterior al rebuild de las 16:14 — varios comportamientos observados son del **build viejo (1.5.0 pre-refactor de cuotas)**; cada divergencia se marca y se contrasta contra el código en HEAD.

**Corrida 2 — re-auditoría de regresión (2026-11-20 19:31–19:45)**: misma matriz ejecutada sobre el **build nuevo desde el arranque** (sin la salvedad de version-skew), con proyecto real nuevo (`tmp-mcp-e2e/inventario-app`). Verificadas en vivo las regresiones de los 4 fixes observables (hallazgos 1, 2, 3 y 4) más el 5; dos hallazgos nuevos (11 y 12). Detalle y presupuesto en la sección final.
**Corrida 3 — fixes 11/12 (2026-11-21 12:44–12:55)**: hallazgos 11 y 12 fixeados por tarea delegada + fallout manual; gate global verde (build, 676 tests, coverage 100%, lint) y verificación en vivo con harness stdio (`adapter_version: "1.5.0+6f5b58b.dirty"`, sweep 116→1 filas frozen). Durante la corrida apareció el hallazgo 13 (unix sockets rompen el inventario de evidencia y apagan los checks).
**Corrida 4 — fix 13 (2026-11-21 12:04–12:22)**: hallazgo 13 fixeado por tarea delegada (3 capas: marcadores de tipo en el inventario, checks desacoplados del baseline, root persistido al dispatch); gate global verde (build, 690 tests, coverage 100%, lint) y verificación en vivo con probe del build nuevo: tarea con checks declarados sobre el repo root con el socket real → `passed` + check ejecutado + evidencia completa. Detalle y presupuesto en la sección final.

**Proyecto de prueba**: `tmp-mcp-e2e/vehiculos-app` — app Next.js 16 (App Router) de expedientes de vehículos, construida íntegramente por tareas delegadas. Verificada por el auditor: `pnpm build` exit 0 (rutas `/`, `/nuevo`, `/expedientes/[id]`, `/estadisticas`) + flujo real en navegador (alta → localStorage `expedientes-v1` → listado → estadísticas → botón Exportar CSV).

**Presupuesto consumido**: ≈ **$0.099** reportados (run scaffold $0.0589 + run continue $0.0293 + run worktree $0.0106, todos `opencode-go/deepseek-v4.1-flash`; blanco de cancelación $0 con `opencode/longcat-2.5-free`; sondas rechazadas $0).

---

## Comportamiento verificado conforme al contrato documentado

| Área | Evidencia |
|---|---|
| `start_task` async fire-and-forget | `task_id` inmediato; `workspace.source_directory` anclado al root del servidor (sin doble nesting) |
| `start_server` | `directory` reportado = root correcto; walk de puerto documentado |
| `list_servers` | 16 servidores históricos con `stopped_at`, `reason`, counts — **cross-process re-hidratación SQLite probada en vivo** (mi proceso nunca spawneó esos 16) |
| `list_agents` (código NUEVO, validado con probe directo) | plan `go-plus`, meters 5h/semana/mes reales, 31 modelos con precios reales; `deepseek-v4.1-flash` → `high-volume` ($0.6/1M out), `longcat-2.5-free` → `free`, `glm-5.3` → `scarce` ($4.4) |
| `unknown_model` | `status: "unknown_model"` + `available_models` con 43 ids exactos `provider/id` |
| `invalid_directory` | rechazo limpio con mensaje accionable que explica el ancla del server |
| `workspace_busy` | rechazo correcto en dispatch concurrente sobre el mismo directorio (2 casos), con el workspace en conflicto identificado |
| `wait_for_task` | clamp 55 s verificado (2× `timed_out: true` con payload útil, sin error de transporte); `mode: "any"` despachó al terminar la primera |
| Ejecución de checks | worktree run: check `node scripts/demo.mjs` → `exit_code 0`, `stdout "ok\n"`, `duration_ms 44` |
| `expected_changes` | declarados → confirmados con `evidence: "workspace_delta"` en el worktree run |
| Uso por run vs sesión | continue run: 33 mensajes run vs 82 sesión (scopes separados correctos); modelo free reportó costo $0 |
| Recuperación histórica | `get_task_result` con `run_id` del run 1 devolvió el snapshot de uso original (`captured_at` histórico, no el total actual) |
| Cancelación en vuelo (caso correcto) | task `36eb4240`: `cancelled_at` estampado +24 s, `status: "cancelled"`, `execution_state: "cancelled"`, costo $0 |
| Worktree lifecycle | base_commit = HEAD real; retención post-run; `cleanup_workspace` rechazó dirty → con `discard_changes` removió y el directorio desapareció físicamente |
| `files_touched` multi-turno | continue run: 3 archivos correctos de ediciones en turns previos al resumen final |
| Progreso en vivo | `current_tool`/`current_tool_status` honestos durante runs largos |

---

## Hallazgos

### 1. CRITICA — `start_task` crea la sesión ANTES de reservar el lease del workspace (bug en HEAD)

> **RESUELTO 2026-11-20** — lease reservado antes de `session.create` con release en toda falla post-reserva. Verificado en vivo: rechazo busy sin sesión filtrada (`sessions_total` sin incremento).
> **Re-verificado corrida 2 (2026-11-20)** — rechazo busy con `sessions_total` 0→1 (solo la task real); sondas `unknown_model` e `invalid_directory` tampoco registraron task ni sesión; DB al cierre: 3 tasks / 3 sessions exactas.

`src/modules/tools/start_task.ts`: `client.session.create` (línea 212) ocurre **antes** de `reserveWorkspace` (línea 239). Toda dispatch rechazada por `workspace_busy` deja una **sesión fantasma vacía** en el servidor OpenCode, visible en la UI del usuario.

- **Evidencia en vivo**: la sonda rechazada por busy dejó `ses_e06545626…` (título "noop: respondé DONE sin tocar nada.", 0 tokens, nunca actualizada) en el storage del proyecto.
- **Fix**: reservar el lease antes de crear la sesión; idealmente, si la sesión ya se creó por otra vía, eliminarla (`client.session.delete` si el API lo permite).

Relacionado: durante el dispatch del `continue_task` apareció una tercera sesión vacía `ses_e0655c00…` ("Extend the existing Next.js 16…", 0 tokens, sin parent, título LLM). El código de `continue_task` (viejo y nuevo) no llama a `session.create`, así que el mecanismo exacto queda **sin explicar** — merece investigación propia.

### 2. CRITICA — `cancel_task` estampa `cancelled` sobre un run ya finalizado

> **RESUELTO 2026-11-20** — no-op `already_finalized` (`cancelled: false`) sobre run terminal, sin abort ni stamp; DB `cancelled_at` queda NULL. Verificado en vivo sobre un run real finalizado.
> **Re-verificado corrida 2 (2026-11-20)** — cancel sobre task con ambos runs finalizados → `status: "already_finalized"`, `cancelled: false`, `run_status: "completed"`; DB `tasks.cancelled_at` NULL tras la llamada.

- **Evidencia en DB**: task `527a4b89…`: `task_runs.finalized_at = 17:06:46` (`report_ready=1`, `execution_state=completed`) pero `tasks.cancelled_at = 17:10:31` — mi cancel llegó ~4 min después de finalizado el run y `cancel_task` respondió `status: "cancelled"` sin objeción, estampando ambos registros.
- **Consecuencia con HEAD**: `deriveTaskStatus` revisa `cancelledAt` primero (`opencode-client.ts:314`), así que una tarea completada puede leerse `cancelled` **para siempre** — corrupción de historia y resultado engañoso.
- **Evidencia adicional**: el build viejo que sirvió esta sesión ignoró el stamp (devolvió `completed` con `cancelled_at` poblado) — divergencia viejo/HEAD en el mismo invariant.
- **Fix**: `cancel_task` debe rehusar (o no-op con aviso) cuando el run actual está finalizado/terminal, antes de abortar y estampar.

### 3. CRITICA — El heartbeat de instancias nunca late

> **RESUELTO 2026-11-20** — `startInstanceHeartbeat` (5 s, timer unref) + `markInstanceStopped` en signal/exit handlers. Verificado en vivo: instancia con `heartbeat_at` > `process_started_at` y `stopped_at` estampado al apagar.
> **Re-verificado corrida 2 (2026-11-20)** — instancia de la sesión con `heartbeat_at` avanzando entre dos lecturas separadas 6 s (delta acumulado 660 s); ambos serves spawnneados estamparon `stopped_at` al detenerse. Ver hallazgo 12: las filas legacy pre-fix siguen congeladas.

- **Evidencia**: tabla `mcp_instances` con 87 filas (1.4.0 y 1.5.0, incluidas filas de hoy) donde **todas** tienen `heartbeat_at == process_started_at` y `stopped_at` NULL. `updateInstanceHeartbeat()` existe (`db/index.ts:238`) con **cero callers**.
- **Consecuencia**: `isInstanceAlive` (usado por `leaseOwnerAlive` en task-registry) depende de `heartbeat_at`; con heartbeats congelados, degrada a probing de PID (riesgo de PID reuse, mitigado a medias por `PID_REUSE_STALE_MS`). Además no hay forma de distinguir en DB un proceso vivo de uno muerto (p.ej. un TUI abierto desde el 18 nov con su MCP hijo corriendo 2 días).
- **Fix**: intervalo periódico de heartbeat (p.ej. 30 s en `index.ts`), stamp de `stopped_at` en los exit handlers, y pruning de filas muertas.

### 4. ALTA — Progreso: default invertido y sin tiempo transcurrido por tool call

> **RESUELTO 2026-11-20** — `progress` por defecto en running (`include_progress: false` opt-out) + `current_tool_elapsed_ms` (firstSeen por scope, cleanup al finalizar).
> **Re-verificado corrida 2 (2026-11-20)** — `get_task_status` sin `include_progress` trae `progress` en running con tool en vuelo (`current_tool: "write"` / `"bash"`); growth del elapsed confirmado con probe `sleep 120` en modelo free: el mismo part pasó de `current_tool_elapsed_ms: 0` a **20854 ms** entre dos observaciones separadas 21 s (delta exacto entre llamadas).

- `get_task_status`/`wait_for_task` **sin** `include_progress`: los estados terminales incluyen `progress`, los `running` NO. Es exactamente al revés del uso principal (monitorear una tarea en vuelo).
- `progress.current_tool: "bash"` + `current_tool_status: "running"` **sin `elapsed_ms`**: durante ~15 min fue indistinguible un bash legítimo (el agente hizo su propia prueba de navegador en un único bash) de una tarea wedgeada. Estuve a punto de cancelar una tarea sana — y el "wedge" del build viejo era un falso positivo.
- **Fix**: incluir `progress` por defecto en `running`; exponer `current_tool_elapsed_ms`; considerar un stall-heuristic para tool calls largos (el `PENDING_STALL_MS` existente solo cubre "nunca produjo salida", no "pegado a mitad de run").

### 5. ALTA — El tope de inventario (32 MB) del execution report degrada evidencia y `expected_changes` en workspaces con build outputs

> **RESUELTO 2026-11-20** — skip-list de dirs generadas (`.next`, `dist`, `out`, `build`, `target`, `coverage`, `.turbo`, `.output`); paths declarados siempre chequeados. Verificado en vivo: app con `.next/` real → `evidence.complete: true` y 7 cambios verificados.
> **Re-verificado corrida 2 (2026-11-20)** — `inventario-app` con `.next/` de 53 MB en disco → `evidence.complete: true`, 20 cambios verificados (5 expected confirmados), check `pnpm build` exit 0 (2456 ms) y `inventory_scope: "recursive_except_git_node_modules_and_generated_build_dirs_plus_explicit_paths"` textual.

- **Evidencia**: ambos runs sobre `vehiculos-app` terminaron con `diagnostics: ["file inventory exceeded 33554432 bytes"]`, `evidence.complete: false`, `changes: []` — pese a que declaré 3 `expected_changes` en el continue run (`verification.state: "unavailable"`). Causa: `.next/` del `next build` del propio agente no está excluido (solo `.git` y `node_modules`) y el `.gitignore` del proyecto target no se honra.
- **Consecuencia**: en cualquier workspace con artefactos de build, el contrato de `expected_changes`/evidencia se apaga silenciosamente.
- **Fix**: honrar el `.gitignore` del directorio target (o excluir dirs comunes `.next/`, `dist/`, `out/`, `target/`, `build/`), y/o hacer el tope configurable con el valor documentado en el tool description.

### 6. MEDIA — Una tarea worktree bloquea el directorio FUENTE completo

> **DOCUMENTADO 2026-11-20** — caveat del alcance del lease (fuente + worktree) agregado a las instructions del server.

- **Evidencia**: mientras corrió la tarea worktree (root = repo), un `start_task` al root del repo devolvió `workspace_busy` (fue mi blanco de cancelación por accidente — el rechazo es correcto y bien reportado, pero el alcance del lock no está documentado).
- **Fix**: documentar el alcance del lease (fuente + worktree) en las instrucciones, o acotar el lock del source a las ventanas de `git worktree add/remove`.

### 7. MEDIA — `cleanup_workspace` en tareas que escribieron siempre requiere `discard_changes: true`

> **DOCUMENTADO 2026-11-20** — caveat `discard_changes: true` tras tareas de escritura agregado a las instructions del server.

- **Evidencia**: primer cleanup del worktree → `status: "dirty"` ("uncommitted or untracked changes") porque el propio deliverable (`scripts/demo.mjs`) es untracked. El default seguro solo sirve para worktrees de solo lectura; el flujo normal (task escribe → caller consume el reporte → cleanup) siempre topa con dirty.
- **Fix**: al menos documentarlo en las instrucciones ("esperá dirty tras tareas de escritura; pasá `discard_changes` cuando el reporte ya se consumió"); idealmente un flag `consumed` que autorice el cleanup definitivo.

### 8. MEDIA — Version skew indetectable + el build viejo fabrica cuotas

> **RESUELTO (detección) 2026-11-20** — `list_servers` expone `adapter_version` (= package.json), permitiendo detectar hijos MCP con build viejo. Las cuotas fabricadas eran solo del build viejo, ya fuera de servicio tras el reinicio del host.
> **Corrida 2 (2026-11-20)**: el mecanismo funciona **solo si la versión cambia** — los fixes se aplicaron sin bump y el build pre-fix también reportaba `1.5.0`, así que el skew exacto que motivó el fix (rebuild local de la misma semver) sigue siendo indetectable → hallazgo 11.

- **Evidencia**: mi sesión fue servida por el binario pre-rebuild: `list_agents` devolvió **todos** los modelos con `per_5h: 3000, tier: "scarce"` (incluidos `*-free` y flashes), sin campo `allowance`, `quota_snapshot` sin `plan` — números fabricados por el fallback del build viejo, exactamente la clase de estimaciones inventadas que el commit de hoy eliminó. El código nuevo validado en vivo contra los endpoints reales (status + catálogo) produce datos correctos.
- **Fix**: exponer la versión del binario en ejecución (campo en respuestas o tool `opencode_server_info`) para que un caller pueda detectar el skew; el host no reinicia hijos MCP tras rebuild del build dir.

### 9. MEDIA — Procesos/serves huérfanos y multiplicación

> **PARCIAL 2026-11-20** — heartbeats reales vuelven auditable el zoo de procesos (instancia viva vs muerta en DB); el spawn anidado de serve sin llamada sigue sin explicarse.
> **Corrida 2 (2026-11-20)**: el spawn anidado NO reprodujo (cada `start_server` spawneó exactamente 1 serve; solo 4096 propio y 4097 huérfano del audit 1 escuchando durante toda la corrida). El serve huérfano 4097 sigue vivo ~2 h después del audit 1 y su dueño MCP (pid 79972, old-build) también — la fila DB del dueño tiene heartbeat congelado y `isInstanceAlive` acierta solo por probe de PID → hallazgo 12.

- **Evidencia**: 7 procesos `node build/src/index.js` vivos durante la auditoría (1 de un TUI abierto el 18 nov); y un **segundo `opencode serve` (puerto 4097) spawnneado a los ~25 s del start_server** por el MCP de la sesión default de serve-4096 (proceso 79972) — sin que ningún agente llamara `opencode_start_server`. Ambos serves exponen las mismas sesiones del proyecto. Mecanismo sin explicar; coincide con el gotcha documentado de "nested chains" pero ocurrió sin llamada alguna.
- Cada sesión delegada spawnea su propio hijo MCP (ciclo normal: nacen y mueren con la sesión), pero el serve default-session MCP es un proceso extra por instancia serve.
- **Fix**: investigar el spawn anidado (¿probe de puerto que deja instancia viva?); con heartbeats reales (hallazgo 3) el zoo de procesos se vuelve auditable.

### 10. BAJA — Inconsistencias y deuda de documentación

> **RESUELTO (deuda menor abierta) 2026-11-20** — paridad `base_url`/`baseUrl` en ambos tools, comentario TTL corregido (60 s), payload cancelado sin `error`/`message` duplicados, AGENTS.md documenta la atribución de `files_touched`. Resta: prune/filtro de `list_servers` (710 workspaces retenidos) y GC masivo.
> **Corrida 2 (2026-11-20)**: paridad re-verificada en las 24 entradas de `list_servers` y en las respuestas de `start_server`; el payload cancelado ahora discrimina `error` (cancelada vía tool) de `message` (sin salida). Deuda persiste: 24 servidores listados oldest-first con duplicados por puerto/directorio, sin prune.

- **Naming**: `start_server` devuelve `baseUrl` (camelCase); `list_servers` usa `base_url` (snake_case).
- **Comentario stale**: `list_agents.ts:210` dice "once-a-day snapshot" — el TTL real es 60 s (`DEFAULT_TTL_MS`).
- **AGENTS.md sobrevende `files_touched`**: solo atribuye archivos creados/editados vía tools write/edit; los creados vía bash (heredoc, `cp`) son invisibles (run 1: 14 mutating calls → 1 archivo listado de ~20 creados; run 2 con tools: 3/3 correctos).
- **Payload cancelado**: `error` y `message` duplican el mismo texto.
- **`list_servers`**: 16 servidores stopped listados oldest-first con duplicados por puerto/directorio; timestamps en epoch ms; sin prune ni filtro. 710 workspaces retenidos (11 MB) sin GC ni tool de limpieza masiva.

### 11. MEDIA — `adapter_version` no distingue builds de la misma semver (corrida 2)

> **RESUELTO 2026-11-21** — `resolveAdapterVersion()` compone semver + build-id (`<semver>+<sha-short>[.dirty]`, spawnSync git con timeout 2 s y fallback "nogit"; cache solo para la llamada default). Verificado en vivo con harness stdio: `adapter_version: "1.5.0+6f5b58b.dirty"` y la fila de la instancia nueva persiste esa string mientras las filas pre-fix dicen `1.5.0` plano. La version literal del `McpServer` en `src/index.ts` queda como semver puro (tests/index.test.ts la exige igual a package.json).

- **Dónde**: `src/modules/tools/list_servers.ts:7` (`ADAPTER_VERSION = resolvePackageVersion()`) y `src/modules/shared/db/index.ts:164-179` (lee `version` del primer `package.json` hacia arriba; cacheado).
- **Evidencia (corrida 2, 2026-11-20)**: el fix del hallazgo 8 expone `adapter_version`, pero el valor sale **solo de `package.json`**. Los fixes de esta auditoría se aplicaron sin bump: el build pre-fix y el post-fix reportan ambos `1.5.0` — verificado en DB, donde filas de instancias old-build (p. ej. `e5962fcf…`, arranque 17:24 pre-fix) y las del build nuevo dicen todas `version: "1.5.0"`. El escenario exacto que motivó el detector (host que no reinicia hijos MCP tras un rebuild local) queda **indetectable** mientras la semver no cambie.

### 12. MEDIA — 116 filas legacy de `mcp_instances` con heartbeat congelado y `stopped_at` NULL, sin prune ni migración (corrida 2)

> **RESUELTO 2026-11-21** — `pruneStaleInstanceRows()` corre en `open()` (tras migrate, antes del INSERT propio): estampa `stopped_at` solo en filas frozen cuyo pid está muerto (probe `process.kill(pid, 0)`; UPDATE único atómico). Verificado en vivo contra la DB real: 116 frozen (115 pid muerto, 1 vivo) → tras un proceso con el build nuevo: **1** frozen restante (la del pid vivo, correcto) y 115 estampadas. `isInstanceAlive` sin cambios: su regla pid-probe + ventana de 7 días ya trata bien las filas frozen con pid vivo.

- **Dónde**: `src/modules/shared/db/index.ts:262-278` (`isInstanceAlive` degrada a probe de PID cuando `heartbeat_at` es stale) y `:11` (`PID_REUSE_STALE_MS` = 7 días).
- **Evidencia (corrida 2, 2026-11-20)**: la DB acumula **116** filas con `stopped_at` NULL y `heartbeat_at == process_started_at` (todas de procesos pre-fix, muertos o vivos — indistinguibles en DB) contra **1** fila latiendo (la instancia de esta sesión). Caso concreto: el serve huérfano 4097 tiene dueño MCP vivo (pid 79972, old-build) cuya fila está congelada; `isInstanceAlive` acierta solo porque el PID sigue vivo. Para las filas legacy, la vivacidad de la que dependen los leases (`leaseOwnerAlive`) es un probe de PID con la ventana de PID-reuse de 7 días documentada — el riesgo que el fix del hallazgo 3 venía a cerrar sigue abierto para todo proceso pre-fix.

### 13. ALTA — Un unix socket en el workspace rompe el baseline de evidencia y APAGA los checks completos (corrida 3)

> **RESUELTO 2026-11-21** — Tres capas: (1) `walk`/`captureWorkspace` ya solo leen archivos regulares — sockets/FIFOs/devices se hashean como marcador de tipo (`specialMarker()`: `socket:<mode>`, `fifo:`, `chardev:`, `blockdev:`), igual que los symlinks; (2) `captureReport` acepta `before: undefined` + fallback `{root, baselineError}` y corre los checks contra el workspace vivo aunque el diff sea imposible (estado por reglas: check fallido → `failed`; checks pasan sin expected → `passed`; con expected unverificable → `unavailable`); (3) start/continue_task persisten `baselineRoot` incluso cuando la captura falla. Verificado en vivo con probe del build nuevo (`tmp-mcp-e2e/probe-finding-13.mjs`): tarea sobre el repo root CON `.codegraph/daemon.sock` presente → `verification.state: "passed"`, check declarado ejecutado (exit 0, 38 ms), `evidence.complete: true`, cero errores de socket. Gate: 690 tests, coverage 100% (2392/1896/424/2086).

- **Dónde**: `src/modules/shared/execution-report.ts:212-240` (`walk`): para cada entrada no-directorio y no-symlink hace `readFile(full)` incondicional — un **unix domain socket** (`.codegraph/daemon.sock`) no es ninguno de los dos → throw (`Unknown system error -102`) que propaga por `captureWorkspace`. Degradación: el fallo ocurre en la captura del **baseline al dispatch** → `run.baselineRoot` queda undefined (`run-observer.ts:222-247`) → al finalizar el run toma la rama sin baseline: `verification.state: "unavailable"`, `checks: []` (los checks NUNCA corren), `evidence.complete: false` con el error del socket en `errors`/`diagnostics`.
- **Evidencia (corrida 3, 2026-11-21)**: la tarea delegada de los fixes 11/12 corrió sobre el repo root (primer run con workspace = repo, que contiene `.codegraph/daemon.sock` del daemon de CodeGraph): el run terminó `execution_state: "completed"` pero `verification.state: "unavailable"`, `checks: []`, `diagnostics: ["Unknown system error -102: … open '.codegraph/daemon.sock'"]` — pese a que declarué 2 `checks` (build + vitest) y 4 `expected_changes`. El agente corrió sus verificaciones por su cuenta y el orquestador re-validó el gate manualmente, así que no hubo daño — pero el contrato mecánico del adapter (checks + expected_changes) quedó apagado para todo el run.
- **Alcance**: cualquier workspace con un socket/fifo/device file (CodeGraph pone `daemon.sock` en cada repo que indexa) apaga silenciosamente checks y evidencia de TODAS las tareas sobre ese directorio. Los runs anteriores no lo toparon porque sus workspaces eran subdirectorios (`tmp-mcp-e2e/*`) o worktrees limpios.
- **Fix**: en `walk`, leer solo archivos regulares (`info.isFile()`); para sockets/fifos/devices, hashear un marcador de tipo (p. ej. `socket:<mode>`) o saltarlos, igual que hoy se hace con symlinks. Considerar también que un fallo del baseline de evidencia NO debería apagar los checks (son garantías independientes: el check corre contra el workspace vivo, no contra el baseline).

---

## Sobre la app de prueba (la dejó construir el MCP)

Funciona: `pnpm build` exit 0, flujo completo en navegador verificado por el auditor (alta con validaciones → detalle → listado con búsqueda → estadísticas con conteos/porcentajes correctos → botón Exportar CSV). Nota: el snapshot de accesibilidad concatena "1" + "100%" como "1100%" — **no** es un bug de la app (el cálculo en `app/estadisticas/page.tsx` es correcto); se anota para que nadie "arregle" un falso positivo.

El agente del continue run pasó ~15 min en un único bash haciendo su propia prueba de navegador in-band: los claims de auto-verificación del agente eran correctos acá, pero el caso ilustra por qué los `checks` mecánicos del adapter son la garantía real (el reporte del worktree sí ejecutó y verificó el check en 44 ms).

## Sugerencia de priorización de fixes

1. Hallazgo 2 (cancel sobre run finalizado) — corrupción de historia, fix pequeño y local.
2. Hallazgo 1 (lease antes de sesión) — una línea de reorden + test.
3. Hallazgo 3 (heartbeat real) — habilita detección de vivacidad de la que ya dependen los leases.
4. Hallazgo 4 (progress default + elapsed) — UX de monitoreo.
5. Hallazgo 5 (exclusiones de inventario) — restaura el contrato de evidencia en workspaces con builds.

---

## Estado de resolución (2026-11-20, post-fix)

Fixes aplicados en paralelo por 5 tareas delegadas (`opencode-go/deepseek-v4.1-flash`, ownership disjunto de archivos) + fallout manual. Gate global: `pnpm build` ✅ · 662 tests ✅ · **coverage 100%** (stmts/branches/funcs/lines) ✅ · `pnpm lint` ✅ · +947/−68 en 24 archivos.

| Hallazgo | Estado | Evidencia |
|---|---|---|
| 1. Sesión antes de lease | **FIX** | `reserveWorkspace` precede a `session.create`, con release del lease en todo path de falla post-reserva. Harness: rechazo busy sin sesión filtrada (`sessions_total 2 → 2`). |
| 2. Cancel sobre finalizado | **FIX** | `cancel_task` devuelve no-op (`already_finalized`, `cancelled: false`) sobre run terminal; DB `cancelled_at` queda NULL, sin abort ni nuevo run. |
| 3. Heartbeat congelado | **FIX** | `startInstanceHeartbeat` (intervalo 5 s, timer unref) + `markInstanceStopped` en signal/exit handlers. Harness: `heartbeat_at > process_started_at` en vivo; `stopped_at` estampado al cierre. |
| 4. Progreso invertido sin elapsed | **FIX** | `progress` por defecto en running (`include_progress: false` opt-out) + `current_tool_elapsed_ms` (firstSeen por scope run/task, cleanup al finalizar). |
| 5. Inventario vs build outputs | **FIX** | Skip-list de dirs generadas (`.next`, `dist`, `out`, `build`, `target`, `coverage`, `.turbo`, `.output`); paths declarados siempre chequeados. Harness: `.next/` real presente → `evidence.complete: true`, 7 cambios verificados, check `pnpm build` exit 0. |
| 6. Worktree lockea el source | **DOC** | Caveat agregado a las instructions del server. |
| 7. cleanup dirty | **DOC** | Caveat agregado a las instructions. |
| 8. Version skew | **FIX (detección)** | `list_servers` expone `adapter_version` (= package.json): un caller puede detectar un hijo MCP corriendo build viejo. |
| 9. Serves huérfanos | **PARCIAL** | Heartbeats reales vuelven auditable el zoo de procesos; el spawn anidado sin llamada sigue sin explicarse. |
| 10. Inconsistencias | **FIX** | Paridad `base_url`/`baseUrl` en ambos tools; comentario stale corregido (TTL 60 s); payload cancelado sin `error`/`message` duplicados; AGENTS.md documenta la atribución de `files_touched`. Deuda restante: prune/filtro de `list_servers` y GC de workspaces retenidos. |
| 11. adapter_version sin build-id (corrida 2) | **FIX (corrida 3)** | `resolveAdapterVersion()` = `<semver>+<sha>[.dirty]` en `list_servers` y `mcp_instances.version`. Live: `1.5.0+6f5b58b.dirty` vs filas pre-fix `1.5.0`. |
| 12. Filas mcp_instances legacy (corrida 2) | **FIX (corrida 3)** | `pruneStaleInstanceRows()` en `open()`: estampa `stopped_at` solo en frozen con pid muerto. Live: 116 frozen → 1 (la de pid vivo), 115 estampadas. |
| 13. Socket rompe inventario + apaga checks (corrida 3) | **FIX (corrida 4)** | Inventario solo lee regulares (marcadores de tipo), checks desacoplados del baseline, `baselineRoot` persistido al dispatch. Live: tarea con checks sobre repo root con socket → `passed`, check exit 0, `evidence.complete: true`. |

**Re-test E2E completo contra el build nuevo** — harness stdio (`tmp-mcp-e2e/harness.mjs`, SDK Client + StdioClientTransport) que maneja `build/src/index.js`: **13/13 checks PASS en 121 s**. Nueva app `tmp-mcp-e2e/gastos-app` (Next.js) construida por tarea delegada contra el server spawneado por el harness: `pnpm install` + `pnpm build` reales, check exit 0, `.next/` en disco, `evidence.complete: true`, cero servidores restantes.

Notas del re-test: (a) `cancel_task` sobre una task histórica de otro proceso MCP devuelve `task_not_found` (el registro de servers es in-memory por proceso) — esperable, documentado; (b) una tarea delegada que despacha verified runs al mismo árbol topa con el lease de overlapping-workspace de su propia task contenedora (verified runs piden lease exclusivo); (c) modelos contributor (`muse-spark-*-contributor`) aceptan el prompt y fallan con `APIError` a 0 tokens — dato del catálogo, no del adapter.

---

## Corrida 2 — re-auditoría de regresión sobre el build nuevo (2026-11-20, 19:31–19:45)

**Entorno**: build `1.5.0` post-fix **desde el arranque** (sin la salvedad de version-skew del audit 1; la instancia MCP de la sesión reporta `version: "1.5.0"` y heartbeat vivo). Server de prueba spawnneado por `opencode_start_server` (root = repo, puerto 4096, `read-only`). Proyecto real NUEVO construido íntegramente por tareas delegadas: `tmp-mcp-e2e/inventario-app` — app **Next.js 16.4.6** (App Router, TS) de control de inventario (alta/edición/baja, listado con búsqueda, dashboard con conteos + stats, export CSV, persistencia `localStorage "inventario-v1"`).

### Regresiones de los fixes observables — 4/4 PASS

| # | Regresión (fix del audit 1) | Resultado | Evidencia en vivo |
|---|---|---|---|
| 1 | Busy sin sesión fantasma (hallazgo 1) | **PASS** | Dispatch concurrente al mismo directorio → `workspace_busy` con workspace en conflicto identificado; `sessions_total` 0→1 solo por la task real; sondas rechazadas sin registro (DB final: 3 tasks / 3 sessions exactas) |
| 2 | Cancel no-op sobre finalizada (hallazgo 2) | **PASS** | `status: "already_finalized"`, `cancelled: false`, `run_status: "completed"`; DB `tasks.cancelled_at` NULL tras la llamada |
| 3 | Heartbeat latiendo (hallazgo 3) | **PASS** | `heartbeat_at > process_started_at` (delta 660 s) y **avanzando** entre dos lecturas separadas 6 s; `stopped_at` estampado al detener ambos serves |
| 4 | Progress default + current_tool + elapsed (hallazgo 4) | **PASS** | `get_task_status` sin `include_progress` → `progress` en running; `current_tool: "write"`/`"bash"` en vuelo; probe `sleep 120` (free): mismo part 0 → **20854 ms** en dos observaciones separadas 21 s (delta exacto) |

### Resto del flujo — todo conforme

- `list_servers`: `adapter_version: "1.5.0"` (= package.json) y paridad `base_url`/`baseUrl` en las 24 entradas; `start_server` reporta `directory` correcto (repo root, sin doble nesting) y `existing_active_servers` con el huérfano 4097.
- `list_agents`: `quota_snapshot` real (`source: …/console/api/go/status`, plan `go-plus`), `allowance.meters` 5h/semana/mes reales, tiers por precio de output (`deepseek-v4.1-flash` high-volume $0.6/1M, `glm-5.3` scarce $4.4, frees $0), `local_usage` con breakdown por modelo.
- `start_task` (fire-and-forget): `task_id` inmediato, `workspace.source_directory` anclado al repo root; `expected_changes` (5 declarados) confirmados con `evidence: "workspace_delta"`; check `pnpm build` exit 0 (2456 ms, stdout completo en el reporte).
- `wait_for_task`: clamp 55 s verificado (1× `timed_out: true` con payload útil, sin `-32001`); loop de re-llamada correcto; `until: "report"` esperó el reporte finalizado (el wait por defecto devolvió `completed` con `verification.state: "running"` — behavior documentado execution vs report).
- `continue_task`: mejora (stats + CSV) completada; 3 expected_changes "modified" confirmados; check exit 0; scopes run/session separados (9 vs 26 mensajes, $0.0308 vs $0.0716).
- Cancelación mid-flight (free `opencode/longcat-2.5-free`): `cancelled: true` → `status: "cancelled"`, `execution_state: "cancelled"`, DB `cancelled_at` estampado (+24 s), costo $0.
- Worktree: `base_commit 6f5b58b` = HEAD real (verificado con `git rev-parse` + `git worktree list`); deliverable creado y check `node scripts/demo-inventario.mjs` exit 0 (45 ms, stdout `ok: inventario`); retención post-run; `cleanup_workspace` sin flag → rechazo `dirty` esperado; con `discard_changes: true` removió el worktree (directorio físicamente desaparecido).
- Errores: `unknown_model` (id inventado) → `available_models` con 43 ids exactos; `invalid_directory` → mensaje accionable explicando el ancla del server. Ambos a $0.
- `pnpm build` propio del auditor: exit 0. Flujo real en navegador (Playwright sobre `next start`): alta (2 ítems + validaciones) → listado (3 de 3, búsqueda case-insensitive filtra 1 de 3) → edición inline (cantidad 4→6, valor $759,96→$1.139,94) → baja con confirm() (2 de 2) → dashboard (2 ítems, 8 unidades, $1.230,94, top categorías 50/50, distribución agotado/bajo/normal correcta) → **Exportar CSV** descarga `inventario.csv` con header exacto `id,nombre,categoria,cantidad,precio,createdAt` y precios numéricos.

### Hallazgos nuevos — ver secciones 11 y 12 arriba

- **11. MEDIA**: `adapter_version` no distingue builds de la misma semver — los fixes sin bump hacen indetectable el skew local que motivó el hallazgo 8.
- **12. MEDIA**: 116 filas legacy de `mcp_instances` con heartbeat congelado y `stopped_at` NULL; `isInstanceAlive` degrada a PID-probe para ellas (el riesgo del hallazgo 3 sigue abierto para procesos pre-fix).

### Presupuesto corrida 2 (reported_cost por run, no facturado)

| Run | Modelo | Costo |
|---|---|---|
| Scaffold `inventario-app` (17 msgs) | `opencode-go/deepseek-v4.1-flash` | $0.0408 |
| Continue: stats + CSV (9 msgs) | `opencode-go/deepseek-v4.1-flash` | $0.0308 |
| Worktree demo script (6 msgs) | `opencode-go/deepseek-v4.1-flash` | $0.0111 |
| Cancel mid-flight + probe sleep 120 | `opencode/longcat-2.5-free` | $0 |
| Sondas rechazadas (busy, unknown_model, invalid_directory) | — | $0 |
| **Total** | | **≈ $0.083** |

Consistencia: run1 + run2 de la misma task suman $0.0716 = total de sesión reportado (sin doble conteo). Cero servidores propios restantes (ambos stopped con `stopped_at` estampado); el huérfano 4097 del audit 1 sigue vivo (documentado en hallazgo 9/12), no fue tocado.

---

## Corrida 3 — fixes 11 y 12 (2026-11-21, 12:44–12:55)

**Implementación**: una tarea delegada (`opencode-go/deepseek-v4.1-flash`, $0.0435, 19 msgs) con spec quirúrgico (4 archivos, ownership disjunto) + fallout manual del orquestador (2 sub-ramas defensivas de `computeBuildId` inexistentes en la práctica según el contrato de Node — eliminadas vía `encoding: "utf8"` en spawnSync — + 1 test nuevo para la rama real que faltaba: `git status` fallando tras `rev-parse` OK).

**Cambios**:
- `src/modules/shared/db/index.ts` — `packageDirectory()`, `computeBuildId()`, `resolveBuildId()`, `resolveAdapterVersion()` (cache default-only), `pruneStaleInstanceRows()` llamada en `open()` tras `migrate()` y antes del INSERT propio; el INSERT de `mcp_instances` usa la versión compuesta.
- `src/modules/tools/list_servers.ts` — `ADAPTER_VERSION = resolveAdapterVersion()`.
- Tests: `db.test.ts` (+13: fixtures git limpio/dirty/failing-status, nogit vía `GIT_CEILING_DIRECTORIES` y PATH falso, cache, composición, prune dead/alive/advanced-heartbeat), `list_servers.test.ts` (prefix `semver+` con sufijo no vacío).

**Gate**: `pnpm build` ✅ · **676 tests** ✅ · **coverage 100%** (stmts/branches/funcs/lines) ✅ · `pnpm lint` ✅.

**Verificación en vivo** (harness stdio `tmp-mcp-e2e/probe-build-id.mjs` contra `build/src/index.js`):
- Fix 11: `adapter_version: "1.5.0+6f5b58b.dirty"` (repo dirty por los fixes sin commit — el flag hace exactamente su trabajo); fila de instancia nueva persiste esa string, filas pre-fix siguen `1.5.0` plano → **builds distinguibles**.
- Fix 12: DB real antes → 116 frozen (115 pid muerto, 1 vivo); tras un proceso con el build nuevo → **1** frozen (pid vivo, correcto), 115 `stopped_at` estampados. Sweep conservador verificado: no toca vivos ni filas con heartbeat avanzado.

**Hallazgo 13 nacido en esta corrida**: ver sección 13 — la tarea corrió sobre el repo root y `.codegraph/daemon.sock` rompió el baseline de evidencia al dispatch → `verification.state: "unavailable"`, checks declarados pero nunca ejecutados (el agente los corrió por su cuenta y el orquestador re-validó el gate manualmente, sin daño). Documentado, NO fixeado (fuera del scope pedido).

**Presupuesto corrida 3**: $0.0435 (tarea delegada) + $0 (fallout manual y verificaciones del orquestador). Total acumulado de las 3 corridas: ≈ $0.127.

---

## Corrida 4 — fix 13 (2026-11-21, 12:04–12:22)

**Implementación**: tarea delegada (`opencode-go/deepseek-v4.1-flash`, $0.0730, 49 msgs, 69 tool calls) con spec quirúrgico de 3 capas. Sin fallout manual — el gate del orquestador validó el trabajo del agente tal cual (build + 690 tests + coverage 100% + lint).

**Cambios** (4 src + 5 suites de test):
- `src/modules/shared/execution-report.ts` — `specialMarker()` (@internal: `socket:<mode>` / `fifo:` / `chardev:` / `blockdev:` / fallback `special:`); `walk()` y `captureWorkspace()` leen solo archivos regulares (symlinks y marcadores sin cambios; el guard de seguridad `realpath`+`insideWorkspace` se conserva para archivos regulares); `captureReport()` reescrita: `before: WorkspaceSnapshot | undefined` + `fallback {root, baselineError}`, checks ejecutados contra el workspace vivo aunque el diff sea imposible, y guard de seguridad que NO spawnea checks sin root.
- `src/modules/shared/run-observer.ts` — finalización y `finishConfirmedCancellation()` llaman siempre a `captureReport()` (eliminadas las ~25 líneas duplicadas de la rama sin baseline y el `verificationRequested` muerto).
- `src/modules/tools/start_task.ts` / `continue_task.ts` — persisten `baselineRoot` (columna ya existente) incluso cuando la captura del baseline falla.

**Semántica de `verification.state` (normativa, implementada)**: not_requested → cancelled/aborted → execution≠completed → check fallido (`failed`, decisivo aunque el diff esté roto) → diff usable (`passed`/`failed` por missing) → diff roto: checks pasan sin expected → `passed`, con expected → `unavailable`. Refinamiento del agente sobre la regla 6 del spec: `results.length > 0 && (expected.length === 0 || before !== undefined)` — satisface toda la matriz (diff roto + checks pasando + expected → `unavailable`; sin expected → `passed`). Cambios deliberados vs pre-fix: diff roto + check fallido → `failed` (antes `unavailable`); cancelación sin baseline → `cancelled` (antes `unavailable`).

**Gate**: `pnpm build` ✅ · **690 tests** (35 archivos) ✅ · **coverage 100%** (2392 stmts / 1896 branches / 424 funcs / 2086 lines) ✅ · `pnpm lint` ✅.

**Verificación en vivo** (probe `tmp-mcp-e2e/probe-finding-13.mjs`, MCP del build nuevo por stdio, server propio 4a8521a8 :4097): tarea trivial (free model, $0) sobre el repo root CON `.codegraph/daemon.sock` presente y check declarado `node -e "process.exit(0)"` → `status: "completed"`, `verification.state: "passed"`, `checks[0].exit_code: 0` (38 ms), `evidence.complete: true` con cero errores, sin rastro del socket en diagnostics. La falla exacta de la corrida 3 (baseline roto → `checks: []` → `unavailable`) queda cerrada. Nota: la tarea de fix en sí volvió a correr con `verification: "unavailable"` + error de socket — reprodución en vivo del bug desde el MCP pre-fix que la despachó; el gate la cubrió manualmente.

**Presupuesto corrida 4**: $0.0730 (tarea delegada) + $0 (probe y gate del orquestador). Total acumulado de las 4 corridas: ≈ $0.20.
