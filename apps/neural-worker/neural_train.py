"""Data preparation, training loop and evaluation shared by both engines."""

import numpy as np
from neural_encoding import MAX_CATEGORIES, Encoder, fit_categories, is_text, text_codes
from neural_techniques import EarlyStopping, append_cluster_features, fit_k_means


def partitions(target, classification, settings, rng):
    """Shuffle within classes, keeping each class represented in every split."""
    groups = (
        [np.flatnonzero(target == label) for label in range(int(target.max()) + 1)]
        if classification else [np.arange(len(target))]
    )
    divisions = [[], [], []]
    for group in groups:
        if len(group) < 3:
            raise ValueError("Each class needs at least three rows." if classification
                             else "At least three usable rows are required.")
        rng.shuffle(group)
        validation = max(1, round(len(group) * settings["validation_percent"] / 100))
        test = max(1, round(len(group) * settings["test_percent"] / 100))
        train_end = len(group) - validation - test
        if train_end < 1:
            raise ValueError("The selected split leaves no training rows.")
        for division, subset in zip(divisions, np.split(group, [train_end, train_end + validation])):
            division.append(subset)
    result = tuple(np.concatenate(division) for division in divisions)
    for indices in result:
        rng.shuffle(indices)
    return result


def prepare(request, rng):
    import pyarrow as pa
    import pyarrow.parquet as pq

    description = request["request"]
    predictors = description["predictors"]
    classification = description["task"] == "classification"
    parquet = pq.ParquetFile("data.parquet")
    rows = parquet.metadata.num_rows
    budget = request["memory_bytes"]
    clusters = (description.get("data_options") or {}).get("k_means")
    extra_features = clusters["clusters"] if clusters else 0
    schema = parquet.schema_arrow
    text = [is_text(schema.field(name).type) for name in predictors]
    if rows < 3:
        raise ValueError("At least three rows are required.")
    # Account for the float64/int32 inputs, the float32 encoded matrix (up to
    # MAX_CATEGORIES columns per text predictor), Arrow buffers, split indices
    # and model/optimizer workspace before materializing.
    per_row = len(predictors) * 32 + sum(text) * (MAX_CATEGORIES * 4 + 8) + extra_features * 5 + 128
    if rows * per_row + 64 * 1024**2 > budget:
        raise ValueError("Training data exceed the memory budget. Use fewer rows or predictors.")
    numeric = [index for index, flag in enumerate(text) if not flag]
    features = np.empty((rows, len(numeric)), dtype=np.float64)
    codes = {index: np.empty(rows, dtype=np.int32) for index, flag in enumerate(text) if flag}
    vocabularies = {index: {} for index in codes}
    target = np.empty(rows, dtype=np.int64 if classification else np.float64)
    labels = {}
    offset = 0
    columns = [*predictors, description["target"]]
    for batch in parquet.iter_batches(batch_size=4096, columns=columns, use_threads=False):
        end = offset + batch.num_rows
        for position, index in enumerate(numeric):
            features[offset:end, position] = batch.column(index).cast(pa.float64()).to_numpy(zero_copy_only=False)
        for index, values in codes.items():
            values[offset:end] = text_codes(batch.column(index), vocabularies[index], predictors[index])
        values = batch.column(len(predictors))
        if classification:
            for row, value in enumerate(values.to_pylist(), start=offset):
                if value is None:
                    target[row] = -1
                    continue
                label = str(value)
                if len(label.encode("utf-8")) > 256:
                    raise ValueError("Class labels must have at most 256 UTF-8 bytes.")
                if label not in labels:
                    if len(labels) == 20:
                        raise ValueError("Classification supports up to 20 classes.")
                    labels[label] = len(labels)
                target[row] = labels[label]
        else:
            target[offset:end] = values.cast(pa.float64()).to_numpy(zero_copy_only=False)
        offset = end
    if classification and len(labels) < 2:
        raise ValueError("Classification requires at least two classes.")
    valid = target != -1 if classification else np.isfinite(target)
    retained = np.flatnonzero(valid)
    target = target[retained]
    train, validation, test = partitions(target, classification, description["training"], rng)
    train_original = retained[train]
    means, scales, categories, inputs = [], [], [], []
    for index, name in enumerate(predictors):
        if text[index]:
            fitted, remap = fit_categories(codes[index], vocabularies[index], train_original, name)
            means.append(0.0)
            scales.append(1.0)
            categories.append(fitted)
            inputs.append(remap[codes[index][retained]])
            continue
        column = features[:, numeric.index(index)]
        fit = column[train_original]
        fit = fit[np.isfinite(fit)]
        if not len(fit):
            raise ValueError(f"Predictor {name} has no finite training values.")
        mean, scale = float(fit.mean()), float(fit.std()) or 1.0
        if not np.isfinite(mean) or not np.isfinite(scale):
            raise ValueError(f"Predictor {name} exceeds the supported numeric range.")
        means.append(mean)
        scales.append(scale)
        categories.append(None)
        inputs.append(column[retained])
    del features, codes
    encoder = Encoder(predictors, means, scales, categories)
    normalized = encoder.encode(inputs, len(retained))
    del inputs
    target_mean, target_scale = 0.0, 1.0
    if not classification:
        target_mean = float(target[train].mean())
        target_scale = float(target[train].std()) or 1.0
        if not np.isfinite(target_mean) or not np.isfinite(target_scale):
            raise ValueError("The target exceeds the supported numeric range.")
    y = target if classification else ((target - target_mean) / target_scale).astype(np.float32)
    if not np.isfinite(y).all():
        raise ValueError("The normalized target exceeds the supported numeric range.")
    details = dict(train_rows=len(train), validation_rows=len(validation), test_rows=len(test),
                   excluded_rows=rows - len(retained), labels=list(labels))
    transform = dict(encoder.preprocessing(), target_mean=target_mean, target_scale=target_scale)
    if clusters:
        cluster_rng = np.random.default_rng(description["training"]["seed"])
        centers = fit_k_means(normalized, train, clusters, cluster_rng)
        normalized = append_cluster_features(normalized, centers, clusters["features"])
        transform["k_means"] = dict(centers=centers.tolist(), features=clusters["features"])
    return normalized, y, target, (train, validation, test), details, transform


def evaluate(model, x, y, indices, batch_size, classification, transform):
    predictions = []
    total_loss = total_score = 0.0
    for offset in range(0, len(indices), batch_size):
        batch = indices[offset:offset + batch_size]
        output = model.predict(x[batch]).astype(np.float64)
        truth = y[batch]
        if classification:
            prediction = output.argmax(axis=1)
            largest = output.max(axis=1)
            log_sum = largest + np.log(np.exp(output - largest[:, None]).sum(axis=1))
            total_loss += (log_sum - output[np.arange(len(batch)), truth]).sum()
            total_score += (prediction == truth).sum()
        else:
            output = output[:, 0]
            residual = output - truth
            total_loss += np.square(residual).sum()
            total_score += np.abs(residual).sum() * transform["target_scale"]
            prediction = output * transform["target_scale"] + transform["target_mean"]
        predictions.append(prediction)
    loss, score = float(total_loss / len(indices)), float(total_score / len(indices))
    prediction = np.concatenate(predictions)
    if not np.isfinite([loss, score]).all() or not np.isfinite(prediction).all():
        raise ValueError("Training produced non-finite values. Try a smaller learning rate.")
    return loss, score, prediction


def train(request, engine, emit):
    description = request["request"]
    config = description["training"]
    rng = np.random.default_rng(config["seed"])
    device = engine.resolve_device(description["device"])
    emit("device", device=device)
    x, y, original_target, (train_rows, validation, test), details, transform = prepare(request, rng)
    emit("prepared", **details)
    classification = description["task"] == "classification"
    classes = len(details["labels"])
    model = engine.model(description, x.shape[1], classes or 1, device["id"])
    batch_size = config["batch_size"]
    prevention = (description.get("data_options") or {}).get("overfitting") or {}
    early_config = prevention.get("early_stopping")
    early = EarlyStopping(early_config) if early_config else None
    for epoch in range(1, config["epochs"] + 1):
        order = rng.permutation(train_rows)
        for offset in range(0, len(order), batch_size):
            batch = order[offset:offset + batch_size]
            model.train_batch(x[batch], y[batch])
        loss, score, _ = evaluate(model, x, y, train_rows, batch_size, classification, transform)
        val_loss, val_score, _ = evaluate(model, x, y, validation, batch_size, classification, transform)
        emit("epoch", epoch=epoch, train_loss=loss, validation_loss=val_loss,
             train_score=score, validation_score=val_score)
        if early and early.observe(epoch, val_loss, model):
            break
    result = {}
    if early:
        early.restore(model)
        result["selection"] = dict(best_epoch=early.best_epoch, stopped_early=epoch < config["epochs"])
    emit("evaluating")
    _, _, predicted = evaluate(model, x, y, test, batch_size, classification, transform)
    actual = original_target[test]
    if classification:
        matrix = np.zeros((classes, classes), dtype=np.int64)
        np.add.at(matrix, (actual, predicted), 1)
        correct = matrix.diagonal()
        totals = matrix.sum(axis=0) + matrix.sum(axis=1)
        evaluation = dict(kind="classification", accuracy=float(correct.sum() / len(test)),
                          macro_f1=float((2 * correct / totals).mean()), matrix=matrix.tolist())
    else:
        residual = predicted - actual
        sample = np.linspace(0, len(test) - 1, min(500, len(test)), dtype=int)
        evaluation = dict(kind="regression", mae=float(np.abs(residual).mean()),
                          rmse=float(np.sqrt(np.square(residual).mean())),
                          points=np.column_stack((actual[sample], predicted[sample])).tolist())
    weights = [matrix[:24, :24].tolist() for matrix in model.weights()]
    model.save()
    emit("result", evaluation=evaluation, weights=weights, preprocessing=transform, **result)
