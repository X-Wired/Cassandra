"""Local, one-request training service for the Cassandra desktop application."""

import json
import math
import os
import platform
import sys
import warnings
from importlib.metadata import version
from pathlib import Path

# The desktop queue owns process-level concurrency.
for variable in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
    os.environ[variable] = "1"

import numpy as np
import pandas as pd
import skops.io as skops
from sklearn.cluster import BisectingKMeans, KMeans, MeanShift, MiniBatchKMeans
from sklearn.compose import ColumnTransformer
from sklearn.decomposition import PCA
from sklearn.ensemble import (
    ExtraTreesClassifier, ExtraTreesRegressor, GradientBoostingClassifier,
    GradientBoostingRegressor, RandomForestClassifier, RandomForestRegressor,
)
from sklearn.impute import SimpleImputer
from sklearn.linear_model import ElasticNet, Lasso, LinearRegression, LogisticRegression, Ridge
from sklearn.metrics import (
    balanced_accuracy_score, confusion_matrix, f1_score, mean_absolute_error,
    r2_score, root_mean_squared_error, silhouette_score,
)
from sklearn.mixture import GaussianMixture
from sklearn.model_selection import GroupShuffleSplit, train_test_split
from sklearn.naive_bayes import GaussianNB
from sklearn.neighbors import KNeighborsClassifier, KNeighborsRegressor
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler
from sklearn.svm import SVC, SVR
from sklearn.tree import DecisionTreeClassifier, DecisionTreeRegressor
from sklearn.utils.multiclass import type_of_target

PROTOCOL = 1
FRAME_LIMIT = 1024 * 1024
PLOT_ROWS = 1000
SILHOUETTE_ROWS = 2000
MAX_CATEGORIES = 128
MAX_CLASSES = 50
SCATTER_ROWS = 150
SCATTER_FEATURES = 6


def additional_plots(task, pipeline, train, test, truth, predicted, seed):
    rows = sample_indices(len(test), SCATTER_ROWS, seed)
    numeric = [name for name in test if pd.api.types.is_numeric_dtype(test[name])][:SCATTER_FEATURES]
    features = [{"name": name, "values": [float(value) if np.isfinite(value) else None
                                          for value in test[name].iloc[rows]]} for name in numeric]
    actual = None
    projection = None
    if task == "classification":
        labels = np.unique(truth)
        actual = np.searchsorted(labels, truth.iloc[rows]).astype(float).tolist()
        outcomes = np.searchsorted(labels, predicted[rows]).astype(float).tolist()
        preprocess = pipeline.named_steps["preprocess"]
        fit_rows = sample_indices(len(train), SILHOUETTE_ROWS, seed)
        transformed_train = preprocess.transform(train.iloc[fit_rows])
        components = min(2, transformed_train.shape[1])
        pca = PCA(n_components=components, svd_solver="randomized", random_state=seed)
        points = pca.fit(transformed_train).transform(preprocess.transform(test.iloc[rows]))
        projection = {"x": points[:, 0].tolist(),
                      "y": points[:, 1].tolist() if components == 2 else [0.] * len(rows),
                      "components": components}
    else:
        outcomes = predicted[rows].astype(float).tolist()
        if task == "regression":
            actual = truth.iloc[rows].astype(float).tolist()

    estimator = pipeline.named_steps["model"]
    importance = None
    if hasattr(estimator, "feature_importances_"):
        weights, method = estimator.feature_importances_, "impurity"
    elif hasattr(estimator, "coef_"):
        coefficients = np.asarray(estimator.coef_)
        weights = np.abs(coefficients) if coefficients.ndim == 1 else np.abs(coefficients).mean(axis=0)
        method = "absolute_coefficient"
    else:
        weights = None
    if weights is not None and np.isfinite(weights).all():
        names = pipeline.named_steps["preprocess"].get_feature_names_out()
        order = np.argsort(-weights, kind="stable")[:20]
        importance = {"method": method, "features": [
            {"name": str(names[index])[:160], "value": float(weights[index])} for index in order
        ]}
    return {"features": features, "actual": actual, "predicted": outcomes,
            "projection": projection, "importance": importance}


def emit(kind, **fields):
    line = json.dumps({"kind": kind, **fields}, allow_nan=False, ensure_ascii=True)
    if len(line) > FRAME_LIMIT:
        raise ValueError("Training report exceeds the protocol limit.")
    print(line, flush=True)


def split_indices(frame, target, split, seed):
    indices = np.arange(len(frame))
    fraction = split["test_percent"] / 100
    if len(indices) < 4:
        raise ValueError("At least four usable rows are required.")
    if split["kind"] == "random":
        train, test = train_test_split(indices, test_size=fraction, random_state=seed,
                                       stratify=target)
    elif split["kind"] == "group":
        groups = frame[split["column"]]
        if groups.isna().any() or groups.nunique() < 2:
            raise ValueError("The group column must contain at least two groups and no missing values.")
        splitter = GroupShuffleSplit(n_splits=1, test_size=fraction, random_state=seed)
        train, test = next(splitter.split(indices, groups=groups))
    else:
        values = frame[split["column"]]
        if pd.api.types.is_numeric_dtype(values):
            raise ValueError("Choose a date, datetime or ISO-8601 text column for a temporal split.")
        dates = pd.to_datetime(values, format="ISO8601", utc=True, errors="coerce")
        if dates.isna().any():
            raise ValueError("The time column contains missing or invalid dates.")
        order = np.argsort(dates.to_numpy(), kind="stable")
        cutoff = dates.iloc[order[len(order) - math.ceil(len(order) * fraction)]]
        test_mask = (dates.iloc[order] >= cutoff).to_numpy()
        train, test = order[~test_mask], order[test_mask]
    if len(train) < 2 or len(test) < 2:
        raise ValueError("The split must leave at least two rows in each partition.")
    if target is not None:
        classes = set(target)
        if set(target.iloc[train]) != classes or set(target.iloc[test]) != classes:
            raise ValueError("Every class must appear in both partitions. Change the split or prepare the target.")
    return train, test


def preprocessor(frame, train, test, task, algorithm, budget):
    numeric, categorical = [], []
    for name in frame:
        column = frame[name]
        if pd.api.types.is_bool_dtype(column):
            categorical.append(name)
        elif pd.api.types.is_numeric_dtype(column):
            numeric.append(name)
        else:
            categorical.append(name)
    width = len(numeric) + sum(
        min(MAX_CATEGORIES, frame[name].iloc[train].nunique()) for name in categorical
    )
    if not width or len(frame) * width * 8 * 4 > budget:
        raise ValueError("The encoded features exceed the ML memory budget. Select fewer predictors or reduce cardinality.")
    if frame.iloc[train].isna().all().any():
        raise ValueError("A predictor has no usable values in the training partition.")

    scale = task == "clustering" or algorithm in (
        "logistic_regression", "ridge", "linear_regression", "lasso", "elastic_net",
        "k_nearest_neighbors", "svm_classifier", "svm_regressor",
    )
    transformers = []
    if numeric:
        steps = [("impute", SimpleImputer(strategy="median"))]
        if scale:
            steps.append(("scale", StandardScaler()))
        transformers.append(("numeric", Pipeline(steps), numeric))
    if categorical:
        steps = [
            ("impute", SimpleImputer(strategy="most_frequent")),
            ("encode", OneHotEncoder(handle_unknown="infrequent_if_exist",
                                      max_categories=MAX_CATEGORIES, sparse_output=False)),
        ]
        transformers.append(("categorical", Pipeline(steps), categorical))
    return ColumnTransformer(transformers), frame.iloc[train], frame.iloc[test]


def estimator(task, model, seed):
    algorithm = model["algorithm"]
    if algorithm == "logistic_regression":
        return LogisticRegression(C=model["c"], max_iter=500, random_state=seed)
    if algorithm == "ridge":
        return Ridge(alpha=model["alpha"])
    if algorithm == "linear_regression":
        return LinearRegression(fit_intercept=model["fit_intercept"], n_jobs=1)
    if algorithm == "lasso":
        return Lasso(alpha=model["alpha"], max_iter=model["max_iter"])
    if algorithm == "elastic_net":
        return ElasticNet(alpha=model["alpha"], l1_ratio=model["l1_ratio"], max_iter=model["max_iter"])
    if algorithm == "random_forest":
        forest = RandomForestClassifier if task == "classification" else RandomForestRegressor
        return forest(n_estimators=model["trees"], max_depth=model["depth"],
                      max_leaf_nodes=256, random_state=seed, n_jobs=1)
    if algorithm == "decision_tree":
        tree = DecisionTreeClassifier if task == "classification" else DecisionTreeRegressor
        return tree(max_depth=model["depth"], min_samples_leaf=model["min_samples_leaf"],
                    max_leaf_nodes=256, random_state=seed)
    if algorithm == "extra_trees":
        forest = ExtraTreesClassifier if task == "classification" else ExtraTreesRegressor
        return forest(n_estimators=model["trees"], max_depth=model["depth"],
                      min_samples_leaf=model["min_samples_leaf"], max_leaf_nodes=256,
                      random_state=seed, n_jobs=1)
    if algorithm == "gradient_boosting":
        boosting = GradientBoostingClassifier if task == "classification" else GradientBoostingRegressor
        return boosting(n_estimators=model["estimators"], max_depth=model["depth"],
                        learning_rate=model["learning_rate"], subsample=model["subsample"],
                        max_leaf_nodes=256, random_state=seed)
    if algorithm == "k_nearest_neighbors":
        neighbors = KNeighborsClassifier if task == "classification" else KNeighborsRegressor
        # Brute force avoids retaining a second tree representation of the feature matrix.
        return neighbors(n_neighbors=model["neighbors"], weights=model["weights"],
                         p=model["p"], algorithm="brute", n_jobs=1)
    if algorithm in ("svm_classifier", "svm_regressor"):
        options = {"C": model["c"], "kernel": model["kernel"], "gamma": model["gamma"],
                   "degree": model["degree"], "cache_size": 64}
        return SVC(**options, random_state=seed) if algorithm == "svm_classifier" else SVR(
            **options, epsilon=model["epsilon"]
        )
    if algorithm == "gaussian_naive_bayes":
        return GaussianNB(var_smoothing=model["var_smoothing"])
    if algorithm == "k_means":
        return KMeans(n_clusters=model["clusters"], n_init=10, random_state=seed)
    if algorithm == "gaussian_mixture":
        return GaussianMixture(n_components=model["clusters"], covariance_type="diag",
                               random_state=seed)
    if algorithm == "mini_batch_k_means":
        return MiniBatchKMeans(n_clusters=model["clusters"], batch_size=model["batch_size"],
                              max_iter=model["max_iter"], n_init=10, random_state=seed)
    if algorithm == "bisecting_k_means":
        return BisectingKMeans(n_clusters=model["clusters"], bisecting_strategy=model["strategy"],
                              max_iter=model["max_iter"], random_state=seed)
    if algorithm == "mean_shift":
        return MeanShift(bandwidth=model["bandwidth"], bin_seeding=model["bin_seeding"],
                         max_iter=model["max_iter"], n_jobs=1)
    raise ValueError("Unknown model.")


def sample_indices(rows, maximum, seed):
    return np.sort(np.random.default_rng(seed).choice(rows, min(rows, maximum), replace=False))


def evaluate(task, pipeline, train, test, truth, seed, plot_limit=PLOT_ROWS):
    predicted = pipeline.predict(test)
    plots = additional_plots(task, pipeline, train, test, truth, predicted, seed)
    if task == "classification":
        labels = np.unique(truth)
        return (
            {"balanced_accuracy": balanced_accuracy_score(truth, predicted),
             "f1_macro": f1_score(truth, predicted, labels=labels, average="macro", zero_division=0)},
            {"kind": task, "labels": [str(label)[:120] for label in labels],
             "matrix": confusion_matrix(truth, predicted, labels=labels).tolist()}, plots,
        )

    plot_rows = sample_indices(len(test), plot_limit, seed)
    if task == "regression":
        if not np.isfinite(predicted).all():
            raise ValueError("Model predictions contain non-finite values.")
        actual = truth.to_numpy()
        residual = actual[plot_rows] - predicted[plot_rows]
        metrics = {
            "mae": mean_absolute_error(actual, predicted),
            "rmse": root_mean_squared_error(actual, predicted),
            "r2": r2_score(actual, predicted) if np.ptp(actual) > 0 else None,
        }
        return metrics, {
            "kind": task, "actual": actual[plot_rows].tolist(),
            "predicted": predicted[plot_rows].tolist(), "residual": residual.tolist(),
        }, plots

    preprocess = pipeline.named_steps["preprocess"]
    transformed = preprocess.transform(test)
    sample = sample_indices(len(test), SILHOUETTE_ROWS, seed)
    sample_labels = predicted[sample]
    silhouette = (
        silhouette_score(transformed[sample], sample_labels)
        if 1 < np.unique(sample_labels).size < len(sample) else None
    )
    components = min(2, transformed.shape[1])
    projection = PCA(n_components=components, svd_solver="randomized", random_state=seed)
    projection.fit(preprocess.transform(train))
    points = projection.transform(transformed[plot_rows])
    if components == 1:
        points = np.column_stack((points, np.zeros(len(points))))
    groups, counts = np.unique(predicted, return_counts=True)
    return {"silhouette": silhouette}, {
        "kind": task, "x": points[:, 0].tolist(), "y": points[:, 1].tolist(),
        "labels": predicted[plot_rows].tolist(), "components": components,
        "clusters": [{"label": int(label), "count": int(count)}
                     for label, count in zip(groups, counts, strict=True)],
        "silhouette_rows": len(sample) if silhouette is not None else 0,
    }, plots


def feature_frame(frame, names):
    predictors = frame.loc[:, names].copy()
    schema = []
    for name in names:
        values = predictors[name]
        numeric = pd.api.types.is_numeric_dtype(values) and not pd.api.types.is_bool_dtype(values)
        if numeric:
            converted = values.astype("float64")
            predictors[name] = converted.where(np.isfinite(converted), np.nan)
        else:
            predictors[name] = values.astype("string").astype(object).where(values.notna(), np.nan)
        schema.append({"name": name, "kind": "numeric" if numeric else "categorical"})
    return predictors, schema


def train(request):
    if request.get("protocol") != PROTOCOL:
        raise ValueError("Incompatible training protocol.")
    task = request["task"]
    seed = request["seed"]
    frame = pd.read_parquet("data.parquet", engine="pyarrow")
    budget = request["memory_bytes"]
    if int(frame.memory_usage(deep=True).sum()) * 2 > budget:
        raise ValueError("The prepared dataset exceeds the ML memory budget.")
    usable = frame
    target = None
    if task != "clustering":
        values = frame[request["target"]]
        if task == "regression":
            if not pd.api.types.is_numeric_dtype(values) or pd.api.types.is_bool_dtype(values):
                raise ValueError("Regression requires a numeric target.")
            values = values.astype("float64")
            values = values.where(np.isfinite(values), np.nan)
        usable = frame.loc[values.notna()].reset_index(drop=True)
        target = values.loc[values.notna()].reset_index(drop=True)
        if task == "classification" and (
            not 2 <= target.nunique() <= MAX_CLASSES
            or type_of_target(target) not in ("binary", "multiclass")
        ):
            raise ValueError("Classification requires a discrete target with 2–50 classes.")
    train_rows, test_rows = split_indices(
        usable, target if task == "classification" else None, request["split"], seed
    )
    predictors, schema = feature_frame(usable, request["predictors"])
    models = []
    for index, model in enumerate(request["models"]):
        output = Path(f"model-{index}.skops")
        emit("progress", stage="fitting", model_index=index)
        try:
            preprocess, x_train, x_test = preprocessor(
                predictors, train_rows, test_rows, task, model["algorithm"], budget
            )
            pipeline = Pipeline([("preprocess", preprocess), ("model", estimator(task, model, seed))])
            if model["algorithm"] == "k_nearest_neighbors" and model["neighbors"] > len(x_train):
                raise ValueError("Neighbors must not exceed the number of training rows.")
            with warnings.catch_warnings(record=True) as notes:
                warnings.simplefilter("always")
                if target is None:
                    pipeline.fit(x_train)
                else:
                    pipeline.fit(x_train, target.iloc[train_rows])
                if model["algorithm"] == "mean_shift" and len(pipeline.named_steps["model"].cluster_centers_) > 20:
                    raise ValueError("Mean Shift found more than 20 clusters. Increase bandwidth.")
                emit("progress", stage="evaluating", model_index=index)
                metrics, diagnostic, plots = evaluate(
                    task, pipeline, x_train, x_test, None if target is None else target.iloc[test_rows], seed,
                    400 if len(request["models"]) > 4 else PLOT_ROWS,
                )
            if any(value is not None and not math.isfinite(value) for value in metrics.values()):
                raise ValueError("Evaluation produced a non-finite metric.")
            skops.dump(pipeline, output)
            models.append({"metrics": metrics, "diagnostic": diagnostic, "plots": plots, "error": None,
                           "warnings": list(dict.fromkeys(note.category.__name__ for note in notes))[:10]})
        except (ValueError, TypeError, ArithmeticError) as error:
            output.unlink(missing_ok=True)
            models.append({"metrics": {}, "diagnostic": None, "plots": None, "error": str(error)[:500], "warnings": []})
    return {
        "train_rows": len(train_rows), "test_rows": len(test_rows),
        "excluded_rows": len(frame) - len(usable), "features": schema, "models": models,
    }


def main():
    versions = {"python": platform.python_version(), "scikit_learn": version("scikit-learn"),
                "pandas": version("pandas"), "numpy": version("numpy"), "scipy": version("scipy"),
                "pyarrow": version("pyarrow"), "skops": version("skops")}
    emit("ready", protocol=PROTOCOL, versions=versions)
    if sys.argv[1:] == ["--probe"]:
        return
    if sys.argv[1:] != ["--train"]:
        raise ValueError("Expected --probe or --train.")
    try:
        line = sys.stdin.buffer.readline(FRAME_LIMIT + 1)
        if not line or len(line) > FRAME_LIMIT:
            raise ValueError("Missing or oversized training request.")
        emit("result", **train(json.loads(line)))
    except (ValueError, TypeError, KeyError, OSError) as error:
        emit("error", message=str(error)[:500])


if __name__ == "__main__":
    main()
