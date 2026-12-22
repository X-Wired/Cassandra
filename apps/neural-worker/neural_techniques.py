"""Training-only K-means fitting and validation-based model selection."""

import numpy as np

BATCH_ROWS = 4096


def squared_distances(rows, centers):
    rows = rows.astype(np.float64, copy=False)
    distances = (
        np.einsum("ij,ij->i", rows, rows)[:, None]
        + np.einsum("ij,ij->i", centers, centers)
        - 2 * (rows @ centers.T)
    )
    return np.maximum(distances, 0, out=distances)


def fit_k_means(x, training_rows, config, rng):
    clusters = config["clusters"]
    if len(training_rows) < clusters:
        raise ValueError("K-means needs at least as many training rows as clusters.")
    centers = np.empty((clusters, x.shape[1]), dtype=np.float64)
    closest = np.full(len(training_rows), np.inf)
    index = rng.integers(len(training_rows))
    for number in range(clusters):
        centers[number] = x[training_rows[index]]
        if number == clusters - 1:
            break
        for offset in range(0, len(training_rows), BATCH_ROWS):
            indices = training_rows[offset:offset + BATCH_ROWS]
            delta = x[indices].astype(np.float64) - centers[number]
            distances = np.einsum("ij,ij->i", delta, delta)
            current = closest[offset:offset + len(indices)]
            np.minimum(current, distances, out=current)
        distinct = np.flatnonzero(closest)
        if not len(distinct):
            raise ValueError("Choose fewer clusters. K-means needs distinct training rows.")
        if config["initialization"] == "k_means_plus_plus":
            index = rng.choice(len(closest), p=closest / closest.sum())
        else:
            index = rng.choice(distinct)

    for _ in range(config["max_iterations"]):
        sums = np.zeros_like(centers)
        counts = np.zeros(clusters, dtype=np.int64)
        for offset in range(0, len(training_rows), BATCH_ROWS):
            rows = x[training_rows[offset:offset + BATCH_ROWS]]
            assignments = squared_distances(rows, centers).argmin(axis=1)
            np.add.at(sums, assignments, rows)
            counts += np.bincount(assignments, minlength=clusters)
        active = counts > 0
        updated = centers.copy()
        updated[active] = sums[active] / counts[active, None]
        converged = np.allclose(updated, centers, rtol=0, atol=1e-6)
        centers = updated
        if converged:
            break
    return centers


def append_cluster_features(x, centers, features):
    width = x.shape[1]
    result = np.zeros((len(x), width + len(centers)), dtype=np.float32)
    result[:, :width] = x
    for offset in range(0, len(x), BATCH_ROWS):
        end = min(offset + BATCH_ROWS, len(x))
        distances = squared_distances(x[offset:end], centers)
        if features == "distances":
            result[offset:end, width:] = np.sqrt(distances)
        else:
            result[np.arange(offset, end), width + distances.argmin(axis=1)] = 1
    if not np.isfinite(result).all():
        raise ValueError("K-means features exceed the supported numeric range.")
    return result


class EarlyStopping:
    def __init__(self, settings):
        self.patience = settings["patience"]
        self.min_delta = settings["min_delta"]
        self.best_loss = np.inf
        self.best_epoch = 0
        self.checkpoint = None
        self.reference_loss = np.inf
        self.stalled = 0

    def observe(self, epoch, loss, model):
        if loss < self.best_loss:
            self.best_loss = loss
            self.best_epoch = epoch
            self.checkpoint = model.checkpoint()
        if self.reference_loss - loss > self.min_delta:
            self.reference_loss = loss
            self.stalled = 0
        else:
            self.stalled += 1
        return self.stalled >= self.patience

    def restore(self, model):
        model.restore(self.checkpoint)
