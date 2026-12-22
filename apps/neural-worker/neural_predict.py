"""Apply a saved model to data.parquet and write predictions.parquet.

Every input column is kept. Rows are processed in bounded batches, so scoring
memory does not grow with the number of rows.
"""

import time

import numpy as np
from neural_encoding import Encoder
from neural_techniques import append_cluster_features

BATCH_ROWS = 4096
PROGRESS_SECONDS = 1.0


def softmax(output):
    shifted = np.exp(output - output.max(axis=1, keepdims=True))
    return shifted / shifted.sum(axis=1, keepdims=True)


def predict(request, engine, emit):
    import pyarrow as pa
    import pyarrow.parquet as pq

    model = request["model"]
    names = request["columns"]
    preprocessing = model["preprocessing"]
    classification = model["task"] == "classification"
    labels = model["labels"]
    if classification and len(labels) < 2:
        raise ValueError("The saved run has no class labels.")
    encoder = Encoder.from_preprocessing(model["predictors"], preprocessing)
    k_means = preprocessing.get("k_means")
    centers = np.array(k_means["centers"], dtype=np.float64) if k_means else None
    inputs = encoder.width + (len(centers) if centers is not None else 0)
    network = engine.load(model, inputs, len(labels) if classification else 1)

    parquet = pq.ParquetFile("data.parquet")
    added = [pa.field(names["prediction"], pa.string() if classification else pa.float64())]
    if classification:
        added.append(pa.field(names["probability"], pa.float64()))
    schema = parquet.schema_arrow
    for field in added:
        schema = schema.append(field)
    label_values = np.array(labels, dtype=object)
    rows = 0
    reported = time.monotonic()
    with pq.ParquetWriter("predictions.parquet", schema) as writer:
        for batch in parquet.iter_batches(batch_size=BATCH_ROWS, use_threads=False):
            x = encoder.encode_batch(batch)
            if centers is not None:
                x = append_cluster_features(x, centers, k_means["features"])
            output = network.predict(x).astype(np.float64)
            if output.shape != (batch.num_rows, len(labels) if classification else 1):
                raise ValueError("The saved model returned an unexpected output shape.")
            if not np.isfinite(output).all():
                raise ValueError("The saved model produced non-finite predictions.")
            if classification:
                probabilities = softmax(output)
                chosen = probabilities.argmax(axis=1)
                columns = [pa.array(label_values[chosen].tolist(), pa.string()),
                           pa.array(probabilities.max(axis=1), pa.float64())]
            else:
                values = output[:, 0] * preprocessing["target_scale"] + preprocessing["target_mean"]
                if not np.isfinite(values).all():
                    raise ValueError("Predictions exceed the supported numeric range.")
                columns = [pa.array(values, pa.float64())]
            writer.write_batch(pa.RecordBatch.from_arrays([*batch.columns, *columns], schema=schema))
            rows += batch.num_rows
            if time.monotonic() - reported >= PROGRESS_SECONDS:
                emit("progress", rows=rows)
                reported = time.monotonic()
    emit("scored", rows=rows)
