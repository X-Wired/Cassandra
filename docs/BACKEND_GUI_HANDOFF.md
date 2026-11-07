# Cassandra backend v2 — entrega para la futura GUI

Fecha: 15 de octubre de 2026. Alcance: biblioteca Rust, CLI y adaptador nativo
Tauri. La GUI ya consume estas capacidades. La integración y las ampliaciones posteriores se describen en [WORKBENCH_GUIDE.md](WORKBENCH_GUIDE.md).

## Capacidades implementadas

El backend conserva los contratos v1 y añade un workflow v2 serializable. CLI
elige automáticamente bloques cuando una fuente o la suma de fuentes supera
**1 000 000 000 bytes**. También considera el tamaño expandido del contenedor
Excel y los grupos de filas Parquet. Un archivo exactamente de 1 GB queda en
memoria en modo `auto`; `chunked` permite forzar bloques con archivos pequeños.

`ExecutionOptions` separa `batch_rows` (65 536 por defecto) de `row_limit`.
`--chunksize` sigue siendo el límite histórico de primeras N filas. No se ha
reinterpretado como procesamiento completo. El tamaño del lote limita filas,
no garantiza una cantidad fija de RAM para filas muy anchas.

| Entrada | Ruta por bloques | Consideraciones |
| --- | --- | --- |
| CSV / TSV | Inferencia completa y normalización Parquet en ventanas acotadas | Usa el parser de Polars con un esquema único; conserva tipos tardíos, orden y registros entrecomillados multilínea |
| NDJSON / JSONL | Inferencia completa con BufReader y scan lazy con esquema fijado | No limita inferencia a las primeras filas ni mapea toda la fuente al inferir |
| Parquet | Scan y procesamiento streaming | Tamaño expandido obtenido de metadatos |
| IPC / Arrow / Feather | Scan streaming | No hay estimación adicional del tamaño expandido |
| JSON, array de objetos | Visitante Serde incremental y normalización temporal | Unión de columnas tardías, números Float64 y tipos del lector anterior |
| JSON, objeto de arrays | Spool por columna y combinación posterior | Arrays de igual longitud; conserva valores como texto según v1 |
| XLSX / XLSM / XLSB | Celdas incrementales de la primera hoja | Encabezados, huecos y valores almacenados; no recalcula fórmulas |
| XLS | Lector histórico para archivos pequeños | Mayor de 1 GB: error explicativo de conversión |

Excel revisa primero tamaños expandidos de textos compartidos y estilos.
La ruta CSV hace dos pasadas y utiliza ventanas de hasta 8 MiB como objetivo,
con un límite mayor para registros individuales. Así evita tanto retener toda
la inferencia como mapear el CSV crudo completo durante el cálculo posterior.
El scan lazy se realiza sobre el snapshot Parquet normalizado; no hay pushdown
que omita esta primera normalización de CSV.
Las rutas incrementales de texto esperan CSV/TSV/JSON/NDJSON sin compresión de
transporte. Los contenedores comprimidos admitidos en esta entrega son Excel y
Parquet; no se añade soporte para archivos `.gz`/`.zst` de texto.

Una estimación conservadora que exceda el presupuesto produce `resource_limit`;
no existe un fallback oculto que cargue el libro grande completo. JSON/Excel
necesitan pasadas y disco adicionales para fijar el esquema antes de emitir
Parquet. Objetos JSON que no sean registros y estructuras de columnas inválidas
se rechazan.

### Operaciones exactas y SQL

Los pipelines mantienen un plan global para filtros, casts, expresiones,
eliminación de nulos y límites. No concatenan respuestas independientes de cada
bloque. Las operaciones con estado se implementan así:

| Operación | Implementación |
| --- | --- |
| Join inner / left / full | Plan lazy único; engine streaming y descarga a disco de Polars |
| Unicidad / deduplicación | Claves completas, tramos ordenados en disco y fusión; primera aparición por ordinal |
| Imputación media | Agregación de todo el conjunto y segunda pasada |
| Mediana / winsorización | Ordenamiento externo exacto y posiciones con interpolación lineal |
| Moda | Conteo global por claves; desempate por primera aparición |
| Exportación particionada | Archivos únicos por lote/grupo; conjunto completo publicado desde staging |

Las claves externas distinguen nulo de texto `null`, normalizan ceros con signo
y NaN para agrupación y verifican igualdad sin depender de hashes. Las claves
no soportadas producen un error explícito, nunca una comparación textual ambigua.

SQL conserva Polars. En bloques se inspecciona el árbol tipado del plan: filtros,
proyecciones, joins, ordenamiento, agrupaciones y agregados admitidos pasan;
ventanas, UDF y expresiones globales sin implementación acotada se rechazan con
`unsupported_execution`. La mediana exacta se ofrece mediante el pipeline, no
mediante un fallback eager de SQL. `in_memory` permite la semántica de SQL v1.
Los joins admitidos en esta ruta son inner/left/full por igualdad. Se rechazan
joins cruzados y funciones booleanas globales fuera del subconjunto comprobado,
como `is_sorted`; las funciones booleanas por fila admitidas se enumeran en
`src/execution/preflight.rs`.
La lista es conservadora: algunas funciones escalares de Polars SQL todavía
se rechazan en `chunked`. Esa comprobación también se aplica a `derive`; el
error explícito sustituye cualquier fallback que materialice toda la entrada.

### Calidad y publicación

Se añaden reglas compatibles con JSON/YAML existentes:

```yaml
rules:
  - type: row_count
    min: 1
    max: 50000000
  - type: null_ratio_max
    column: amount
    value: 0.05
  - type: unique
    column: id
```

`null_ratio_max.value` debe ser finito y estar entre 0 y 1; el cociente para un
dataset vacío es 0. Las reglas de valores siguen ignorando nulos salvo `not_null`.
La unicidad cuenta duplicados adicionales, incluidos nulos repetidos, igual que
el motor anterior. Los límites de conteo son inclusivos y opcionales.

```yaml
sources:
  - {name: orders, path: orders.csv}
transformations:
  - {action: impute, column: amount, strategy: median}
  - {action: drop_duplicates, columns: [id]}
sink:
  path: output/orders.parquet
  compression: zstd
quality:
  contract: contracts/orders.yaml
  mode: enforce
```

`quality` es opcional. `enforce`, su modo predeterminado, retiene el reporte y
perfil del resultado fallido sin publicar el sink. `report` publica y conserva
los incumplimientos como información. Fuentes, contrato y sink relativos se
resuelven respecto del archivo del pipeline al cargarlo. Un request con config
en memoria necesita rutas ya resueltas; no tiene una carpeta de importación
implícita.

La publicación escribe junto al destino, mueve el destino anterior a backup y
renombra staging. Si falla el segundo rename, restaura el anterior. Funciona con
archivos y directorios completos de particiones. No ofrece transacciones ante
apagado abrupto; una restauración que falle informa la ubicación del backup.
Una copia anterior que no pueda eliminarse después de publicar se conserva y
se registra en el log. Se rechazan directorios de conversión solapados y
colisiones de nombres de salida; la búsqueda recursiva omite enlaces simbólicos.
La salida debe coincidir en tipo con el destino existente: un archivo no puede
reemplazar un directorio ni viceversa. También se rechazan destinos que sean
enlaces simbólicos y archivos de solo lectura.
Un directorio publicado sustituye el conjunto anterior completo, incluidos los
archivos ajenos que tuviera; elegir una carpeta dedicada de salida. Se impide
que dicho directorio contenga una fuente del workflow.

## Contratos para la integración gráfica

### Comandos nuevos

| Comando | Argumentos JS | Resultado |
| --- | --- | --- |
| `get_backend_capabilities` | Ninguno | Versiones, formatos, umbral, modos y límites |
| `inspect_workflow_v2` | `{ request }` | `ExecutionPlan`, sin ejecutar el workflow |
| `start_workflow_v2` | `{ request }` | ID de job inmediato |
| `get_run_report` | `{ runId }` | Reporte local retenido de una ejecución |

Se reutilizan `get_preview({datasetId, offset, limit})`,
`close_dataset({datasetId})`, `get_job({jobId})`, `cancel_job({jobId})` y el evento
`cassandra://job`. Los argumentos superiores siguen camelCase de Tauri. Los DTO
anidados v2 usan los nombres snake_case de Serde. No aplicar una transformación
global de casing. `JobUpdate` conserva camelCase (`jobId`); su campo `result`
contiene la respuesta v2 con snake_case.

```json
{
  "request": {
    "options": {
      "mode": "auto",
      "batch_rows": 65536,
      "temp_dir": null,
      "row_limit": null
    },
    "kind": "open_dataset",
    "path": "D:/data/orders.csv"
  }
}
```

El campo `kind` selecciona `open_dataset`, `eda`, `query`, `validation`,
`pipeline` o `conversion`. `options` es opcional. Los campos específicos son:

| kind | Campos |
| --- | --- |
| `open_dataset` | `path` |
| `eda` | `path`, `report_path`, `interactive_report_path`, `plots_directory` |
| `query` | `request: {query, tables: [{name, path}], output_path}` |
| `validation` | `dataset_path`, `rules_path`, `strict` |
| `pipeline` | `config`, con el formato del pipeline existente y `quality` opcional |
| `conversion` | `request: {input, output, target, compression, partition_by}` |

`inspect_workflow_v2` ejecuta metadatos en un worker del runtime. El inicio valida
opciones baratas; lectura, cálculo y escritura suceden dentro del job.
`additional_passes` es una estimación por operación, no un contador real de
lecturas. La inspección de SQL no ejecuta ni desglosa su plan; la comprobación
del árbol tipado se realiza dentro del job antes de exportar.

### Respuestas y fallos

El resultado terminal v2 tiene `schema_version: 2`, `run_id`, `failed`, `result`
y `run`. El payload `result` está discriminado por `kind`: `profile`, `query`,
`validation`, `pipeline` o `conversion`. No confundirlo con `kind: workflow_v2`
del propio evento de job. `run.workflow` identifica la operación original.

```json
{
  "schema_version": 2,
  "run_id": "process-time-counter",
  "failed": false,
  "result": {
    "kind": "conversion",
    "files_converted": 1,
    "output_path": "D:/data/orders.parquet",
    "rows_written": 1000000
  },
  "run": {"schema_version": 1, "status": "succeeded"}
}
```

El último ejemplo abrevia el reporte `run`; los demás campos no se omiten en
la respuesta real. Los errores operativos conservan `run.error` y producen un
job fallido. Códigos v2: `invalid_options`, `resource_limit`, `source_changed`,
`unsupported_execution`, `cancelled`, `operation_failed` y `contract_failed`.
El inicio también puede devolver `queue_full` o `worker_start_failed`.

Ejemplo de error inmediato al iniciar con `batch_rows: 0`:

```json
{
  "code": "invalid_options",
  "message": "Invalid execution options: batch_rows must be positive and fit a Polars row index",
  "recoverable": true
}
```

Los fallos anteriores a crear el contexto (por ejemplo, metadatos inaccesibles
o un directorio de temporales inválido) pueden devolver `result: null` sin un
`RunReport`; mostrar entonces `JobUpdate.error`. Una ejecución ya iniciada
conserva el reporte aunque su payload sea nulo.

Un contrato estricto fallido es un resultado útil: conservar el payload y el
reporte aunque `JobUpdate.status` sea `failed`. La validación sin `strict`
conserva su éxito operativo aunque haya reglas fallidas. Eventos pueden llegar
antes de resolverse el promise de inicio; reconciliar por ID con `get_job`.

Los comandos anteriores mantienen las formas de respuesta. Las APIs v1 que
necesariamente devuelven perfiles/frames materializados rechazan entradas
grandes indicando utilizar v2. Consulta y validación v1 pueden delegar a la
ruta grande sin cambiar sus DTO; los nuevos controles deben consumir v2.

### Perfil híbrido: presentación obligatoria

`DatasetProfileV2` separa explícitamente:

- `row_count` y `exact_columns`: conteos completos de nulos/no nulos y
  acumuladores numéricos para min/max/media/desviación muestral.
- `sample_profile`: **todos** sus campos describen solo la muestra, incluidos
  `row_count`, `duplicate_rows`, cuantiles, correlaciones y frecuencias.
- `sampling`: semilla 42, filas retenidas, filas totales, máximo 50 000 filas
  y 64 MiB estimados. La muestra es reproducible al cambiar tamaño de lote.
- `preview`: página del dataset completo, independiente de la muestra.

Mostrar cobertura junto a los gráficos y estadísticas de muestra. No mostrar
cardinalidad o duplicados de la muestra como estimaciones del total: no se
extrapolan. El límite por bytes puede impedir incorporar filas muy anchas;
no hay intervalos de confianza ni garantía de muestra uniforme bajo ese límite.
Los reportes HTML EDA indican expresamente el alcance de muestra.
La reproducibilidad requiere el mismo orden de entrada; un resultado SQL/join
sin orden explícito puede producir otra secuencia. `sample_profile.preview`
es solo una vista estática de la muestra; para paginar usar el `preview` superior
y `get_preview` con el ID de la sesión completa.

Por ejemplo, `get_preview({datasetId: "dataset-1", offset: 0, limit: 2})`
devuelve esta forma; las celdas son textos de presentación:

```json
{
  "dataset_id": "dataset-1",
  "row_count": 2,
  "column_names": ["id", "amount"],
  "rows": [["1", "10.5"], ["2", "20.0"]],
  "offset": 0,
  "total_rows": 1000000,
  "total_columns": 2
}
```

Los acumuladores usan Float64: «exacto» significa calculado sobre todas las
filas, con la precisión numérica de ese tipo. No implica aritmética decimal
exacta ni representación íntegra de enteros superiores a 2^53.

Una sesión v2 retiene snapshot Parquet y muestra en disco. Cerrar la sesión
libera su propiedad; una previsualización ya iniciada conserva una referencia
hasta terminar. Los límites siguen siendo 100 filas por defecto, 1–1000 por
página, 100 columnas y 256 caracteres por celda más elipsis. El resultado de
pipeline queda disponible aunque el control `enforce` haya impedido publicarlo.

### Jobs y recursos

| Configuración de inicio | Valor predeterminado |
| --- | --- |
| `CASSANDRA_MEMORY_MB` | 1024 MiB |
| `CASSANDRA_TEMP_MB` | 20480 MiB |
| `CASSANDRA_MAX_JOBS` | 1 job pesado activo |
| `CASSANDRA_MAX_QUEUED_JOBS` | 32 en espera FIFO |

Los límites son positivos y se fijan al inicio. Ambos ejecutables instalan el
allocator de Polars OOC y configuran sus presupuestos antes de iniciar threads;
valores `POLARS_OOC_*` explícitos del launcher tienen precedencia. Una aplicación
que embeba la biblioteca debe instalar ese allocator y configurar su launcher
antes de crear threads. No cambiar variables de entorno desde un worker.

`temp_dir` controla snapshots y ordenamientos de Cassandra. El spill del motor
es global al proceso y utiliza `POLARS_OOC_SPILL_DIR` o el directorio propio de
Polars. Los presupuestos Cassandra/motor se comprueban por separado; no son una
cuota unificada ni un límite duro del sistema operativo.
La cuota Cassandra se comprueba por workspace; no suma automáticamente todos
los snapshots de sesiones distintas. La GUI debe cerrar las sesiones que ya
no usa para liberar esos archivos.
Staging se escribe junto al destino; su tamaño necesita espacio adicional y no
forma parte de la cuota de la carpeta temporal de Cassandra.

La cola limita cálculo activo; hay como máximo un thread de espera por job
admitido. La cancelación despierta los jobs en cola y se comprueba entre lotes,
fases y antes de publicar. No interrumpe instantáneamente una llamada activa del
motor ni revierte publicaciones ya terminadas. Un estado terminal no retrocede.
Se retienen los últimos 100 jobs terminados y los últimos 100 reportes; las
sesiones se cierran explícitamente y no se invalidan por esa retención.

`RunReport` v1 incluye configuración, versiones, fuentes y sus fingerprints,
salidas, duración, etapas, calidad, modo, muestreo, esquema del resultado cuando
hay perfil y resultado terminal. `peak_workspace_bytes`, `external_sort_runs`
y `external_sort_bytes` describen temporales de Cassandra; no incluyen el spill
interno de Polars ni constituyen una medición de RSS. Fingerprints de tamaño y
mtime detectan cambios ordinarios entre pasadas; no son hashes de contenido.
Las etapas instrumentadas son `workflow_total` y `transform` para pipelines;
no hay todavía tiempos por nodo interno de Polars.
No hay catálogo persistente, caché reutilizable, OpenLineage remoto ni telemetría.

## Uso desde CLI

```powershell
cargo run -- convert data.csv output.parquet --compression zstd --run-json run.json
cargo run -- eda data.csv --execution-mode chunked --batch-rows 32768 --run-json eda-run.json
cargo run -- pipeline pipeline.yaml --inspect-execution
cargo run -- validate data.parquet --rules contract.yaml --strict --execution-mode chunked
cargo run -- eda data.csv --chunksize 1000 --batch-rows 128
```

La última orden procesa deliberadamente solo 1000 filas, en lotes de hasta 128.
Las rutas pequeñas sin opciones nuevas mantienen la presentación CLI anterior;
la ruta v2 imprime su respuesta JSON y devuelve error de proceso en caso de
fallo estricto u operativo. `--run-json` guarda el reporte incluso si el workflow
terminó con un contrato fallido. `--inspect-execution` no crea sesiones/sinks.

## Mapeo de la futura GUI

| Pantalla | Integración pendiente |
| --- | --- |
| Overview | Capacidades + inspección + `open_dataset`; exactos y muestra separados |
| EDA | Workflow `eda`, rutas de reportes, cobertura visible en cada gráfico |
| SQL Lab | Workflow `query`, preview paginado y exportación desde backend |
| Data Quality | Workflow `validation`, retener reportes fallidos, reglas nuevas |
| Pipelines | Conservar campo `quality`, rutas importadas y controles report/enforce |
| Convert | Workflow `conversion`, opciones de ejecución e inspección de tamaños |
| Panel de jobs | IDs, reconciliación, cola, cancelación cooperativa y `run_id` |

La GUI actual no debe usarse para editar y volver a guardar pipelines con campos
v2 que todavía no conoce: el futuro adaptador debe preservar esos campos.
Liberar sesiones sustituidas o abandonadas, incluidas las creadas por resultados
que no se llegaron a mostrar. Eliminar un listener no cierra una sesión.

## Verificación y límites de esta entrega

Comprobaciones realizadas en Windows x64 con Rust 1.96.1 y Polars 0.55.2:

| Comprobación | Resultado |
| --- | --- |
| `cargo test --offline -j 1` | 39 pruebas: 32 biblioteca, 3 CLI internas y 4 integración de proceso; todas pasan |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --offline -j 1` | 1 prueba de cola FIFO, capacidad y cancelación; pasa |
| `cargo clippy --offline --all-targets -j 1` | Sin errores; permanecen avisos de estilo |
| Clippy del manifiesto Tauri con `--all-targets -j 1` | Sin errores |
| `cargo fmt --all -- --check`, raíz y manifiesto Tauri | Pasan |
| `npm run build`, en `apps/desktop` | TypeScript y Vite pasan; 1741 módulos |
| `cargo build --release --offline -j 1` | Pasa; binario optimizado usado en los benchmarks |

Se desactivó el caché incremental de Rust para la pasada final tras un fallo de
artefactos de enlace. Los tests usaron TEMP/TMP bajo `target`: el directorio
temporal del sandbox no permitía renombrar archivos, operación necesaria para
comprobar publicación y restauración.

La suite incluye equivalencia eager/bloques, claves repetidas entre lotes,
joins muchos-a-muchos inner/left/full, mediana, winsorización, media y moda,
calidad global, JSON con columnas tardías, XLSX disperso con fechas, XLSB sintético,
textos compartidos y valores de fórmulas almacenados, paging, cancelación,
restauración de directorios y limpieza de temporales propios.
La falta de espacio se comprueba mediante agotamiento de la cuota temporal y
errores de publicación; no se llenó físicamente el volumen de trabajo.
El cálculo del presupuesto de la muestra incluye los datos de listas, arrays
y structs; sigue siendo una estimación del payload, no una medición de RAM de
buffers compartidos o del cálculo estadístico posterior.

Los benchmarks reales son opt-in y están separados de `cargo test`:

```powershell
cargo build --release
python tools/benchmark_backend.py --executable target/release/cassandra.exe --profile release
```

El harness genera archivos CSV de 1,2 GB y 5 GB, valida que la conversión escriba
todas las filas y ejecuta mediana/winsorización/deduplicación/calidad exactas.
Vuelve a contar las filas de los Parquet escritos y comprueba las cotas de
winsorización mediante un histograma independiente del patrón de entrada.
Registra tiempo, peak working set del proceso en Windows, temporales y tramos
externos. Usa cuatro threads de Polars, 1024 MiB para Cassandra y 1024 MB para el motor. Los resultados
incluyen el perfil del binario usado; no son una comparación universal de rendimiento. Genera
datos repetitivos de 1024 bytes por fila y elimina únicamente su carpeta propia.
Conserva el resumen `results.json` y los `*.run.json` completos en el directorio
de resultados; los CSV/Parquet de prueba se eliminan salvo `--keep-data`.

### Resultados medidos: 1,2 GB y 5 GB

Pasadas completas en modo `auto → chunked`, con binario release. El
[resumen reproducible](backend-benchmarks.json) incluye el SHA-256 del ejecutable,
los tamaños exactos, los conteos comprobados y las referencias a los reportes.

| Entrada en bytes | Operación y RunReport | Filas escritas verificadas | Tiempo (s) | Pico RAM (MiB) | Pico workspace (MiB) | Tramos externos |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 200 000 025 | [Conversión](backend-benchmark-reports/1200000025.conversion.run.json) | 1 171 875 | 24,563 | 184,5 | 18,6 | 0 |
| 1 200 000 025 | [Pipeline](backend-benchmark-reports/1200000025.pipeline.run.json) | 10 007 | 48,495 | 188,4 | 105,6 | 56 |
| 5 000 000 537 | [Conversión](backend-benchmark-reports/5000000537.conversion.run.json) | 4 882 813 | 99,120 | 685,9 | 77,3 | 0 |
| 5 000 000 537 | [Pipeline](backend-benchmark-reports/5000000537.pipeline.run.json) | 10 007 | 188,087 | 688,8 | 439,2 | 227 |

Las conversiones conservan todas las filas de entrada. Los pipelines reducen
deliberadamente los datos a sus 10 007 claves distintas; ambos pasan el contrato
de unicidad/conteo y producen cotas exactas de winsorización 249 y 749. Los picos
de RAM son el peak working set del proceso; workspace excluye staging y spill
interno de Polars. Los tramos y sus bytes prueban el ordenamiento externo.

Además, `external_sort_exceeds_its_memory_budget_using_disk` limita el presupuesto
a 256 KiB y clasifica 8000 claves cuyo volumen total lo supera; verifica todas
las filas, 997 claves distintas y más de 32 tramos. Los benchmarks grandes son
de CSV monofuente: los joins se comparan con el motor eager en la suite pequeña,
sin presentar esas pruebas como un benchmark de joins de varios GB.

La comprobación del build React verifica compatibilidad de compilación, no la
integración de controles nuevos. Siguen pendientes pruebas manuales de diálogos,
interacción con eventos en una ventana Tauri y empaquetado en macOS/Linux. Las
pruebas Excel pequeñas no demuestran rendimiento de libros de varios GB.

### Fundamentos consultados

- [Polars: streaming y fallbacks](https://docs.pola.rs/user-guide/concepts/streaming/).
- [Polars: optimizaciones lazy](https://docs.pola.rs/user-guide/lazy/optimizations/).
- [ODCS: calidad de datos](https://bitol-io.github.io/open-data-contract-standard/v3.1.0/data-quality/).
- [OpenLineage: métricas de datasets](https://openlineage.io/docs/spec/facets/dataset-facets/data_quality_metrics/).

Estas referencias motivan las mejoras; no implican conformidad completa con
ODCS/OpenLineage ni incorporación de servicios externos.
