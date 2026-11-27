import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"

import numpy as np
import pandas as pd
import skops.io as skops

from worker import feature_frame, split_indices, sample_indices


def request(task, models):
    return {
        "protocol": 1, "task": task, "seed": 42, "models": models,
        "target": None if task == "clustering" else "target",
        "predictors": ["x", "color"], "split": {"kind": "random", "test_percent": 20},
        "memory_bytes": 100 * 1024 * 1024,
    }


def exchange(folder, frame, config):
    frame.to_parquet(folder / "data.parquet", index=False)
    binary = os.environ.get("CASSANDRA_ML_TEST_WORKER")
    command = [binary] if binary else [sys.executable, str(Path(__file__).with_name("worker.py").resolve())]
    environment = os.environ.copy()
    if binary:
        # The frozen worker uses its own Python and dependency tree.
        environment.pop("PYTHONPATH", None)
        environment.pop("PYTHONHOME", None)
        environment["PATH"] = os.environ.get("SystemRoot", "/usr") if os.name == "nt" else "/bin"
    output = subprocess.run(
        [*command, "--train"], input=json.dumps(config) + "\n", cwd=folder,
        capture_output=True, text=True, timeout=30, env=environment,
    )
    if output.returncode:
        raise AssertionError(f"Worker exited with {output.returncode}: {output.stderr}")
    messages = [json.loads(line) for line in output.stdout.splitlines()]
    assert messages[0]["kind"] == "ready"
    return messages


def load_model(path):
    allowed = {"numpy.dtype", "sklearn.tree._tree.Tree",
               "sklearn.cluster._bisect_k_means._BisectingTree",
               "sklearn.cluster._kmeans._kmeans_single_lloyd"}
    unknown = set(skops.get_untrusted_types(file=path))
    if unknown - allowed:
        raise AssertionError(f"Unexpected model types: {unknown}")
    return skops.load(path, trusted=sorted(allowed))


class TrainingTests(unittest.TestCase):
    def test_saved_scatter_points_match_holdout_predictions_without_changing_input(self):
        for task in ("classification", "regression", "clustering"):
            with self.subTest(task=task), tempfile.TemporaryDirectory() as root:
                folder = Path(root)
                frame = pd.DataFrame({"x": np.arange(300) / 7, "z": np.where(np.arange(300) % 5, np.arange(300) ** 2, np.nan),
                                      "color": ["blue", "red", "green"] * 100,
                                      "target": np.arange(300) % 3 if task == "classification" else np.arange(300) / 3})
                model = {"algorithm": "k_means", "clusters": 3} if task == "clustering" else {"algorithm": "random_forest", "trees": 10, "depth": 4}
                config = request(task, [model])
                config["predictors"] = ["x", "z", "color"]
                before = frame.copy(deep=True)
                result = exchange(folder, frame, config)[-1]
                self.assertEqual(result["kind"], "result", result)
                output = result["models"][0]
                self.assertIsNone(output["error"], output)
                plots = output["plots"]
                _, test = split_indices(frame, frame.target if task == "classification" else None, config["split"], 42)
                rows = test[sample_indices(len(test), 150, 42)]
                features, _ = feature_frame(frame, config["predictors"])
                pipeline = load_model(folder / "model-0.skops")
                predictions = pipeline.predict(features.iloc[rows])
                expected = np.searchsorted(np.unique(frame.target), predictions) if task == "classification" else predictions
                np.testing.assert_allclose(plots["predicted"], expected)
                self.assertEqual([feature["name"] for feature in plots["features"]], ["x", "z"])
                for feature in plots["features"]:
                    expected_values = frame[feature["name"]].iloc[rows].to_numpy()
                    np.testing.assert_allclose(np.array(feature["values"], dtype=float), expected_values, equal_nan=True)
                if task == "classification":
                    self.assertEqual(len(plots["projection"]["x"]), len(rows))
                    self.assertEqual(plots["actual"], frame.target.iloc[rows].tolist())
                elif task == "regression":
                    np.testing.assert_allclose(plots["actual"], frame.target.iloc[rows])
                else:
                    self.assertIsNone(plots["actual"])
                pd.testing.assert_frame_equal(pd.read_parquet(folder / "data.parquet"), before)
                pd.testing.assert_frame_equal(frame, before)

    def test_categorical_classification_gets_projection_without_numeric_scatters(self):
        frame = pd.DataFrame({"color": ["blue", "green"] * 30, "target": ["cold", "warm"] * 30})
        config = request("classification", [{"algorithm": "gaussian_naive_bayes", "var_smoothing": 1e-9}])
        config["predictors"] = ["color"]
        with tempfile.TemporaryDirectory() as root:
            result = exchange(Path(root), frame, config)[-1]
            model = result["models"][0]
            self.assertIsNone(model["error"], model)
            self.assertEqual(model["plots"]["features"], [])
            self.assertIsNotNone(model["plots"]["projection"])
            self.assertIsNone(model["plots"]["importance"])

    def test_wide_multi_model_plot_payload_is_bounded(self):
        catalog = json.loads(Path(__file__).with_name("test_models.json").read_text())
        values = np.random.default_rng(42).normal(size=(5000, 8))
        frame = pd.DataFrame(values, columns=[f"x{i}" for i in range(8)])
        frame["target"] = values[:, 0] * 3 + values[:, 1]
        config = request("regression", catalog["regression"])
        config["predictors"] = list(frame.columns[:-1])
        with tempfile.TemporaryDirectory() as root:
            result = exchange(Path(root), frame, config)[-1]
            self.assertEqual(result["kind"], "result", result)
            self.assertLess(len(json.dumps(result)), 1024 * 1024)
            for model in result["models"]:
                self.assertIsNone(model["error"], model)
                self.assertEqual(len(model["diagnostic"]["actual"]), 400)
                self.assertEqual(len(model["plots"]["features"]), 6)
                self.assertEqual(len(model["plots"]["predicted"]), 150)
                if model["plots"]["importance"]:
                    self.assertLessEqual(len(model["plots"]["importance"]["features"]), 20)

    def test_entire_model_catalog_trains_and_roundtrips(self):
        catalog = json.loads(Path(__file__).with_name("test_models.json").read_text())
        frame = pd.DataFrame({
            "x": np.r_[np.arange(30) / 100, 5 + np.arange(30) / 100, 10 + np.arange(30) / 100],
            "color": ["blue"] * 30 + ["green"] * 30 + ["red"] * 30,
        })
        for task, models in catalog.items():
            with self.subTest(task=task), tempfile.TemporaryDirectory() as root:
                folder = Path(root)
                frame["target"] = np.repeat([0, 1, 2], 30) if task == "classification" else frame.x * 2
                config = request(task, models)
                result = exchange(folder, frame, config)[-1]
                self.assertEqual(result["kind"], "result", result)
                self.assertEqual(len(result["models"]), len(models))
                train_rows, test_rows = split_indices(
                    frame, frame.target if task == "classification" else None, config["split"], config["seed"]
                )
                features, _ = feature_frame(frame, config["predictors"])
                for index, (options, model) in enumerate(zip(models, result["models"], strict=True)):
                    with self.subTest(algorithm=options["algorithm"]):
                        self.assertIsNone(model["error"], model)
                        self.assertEqual(model["diagnostic"]["kind"], task)
                        pipeline = load_model(folder / f"model-{index}.skops")
                        predicted = pipeline.predict(features.iloc[test_rows])
                        if task == "regression":
                            np.testing.assert_allclose(predicted, model["diagnostic"]["predicted"])
                        elif task == "clustering":
                            np.testing.assert_array_equal(predicted, model["diagnostic"]["labels"])
                        else:
                            self.assertEqual(sum(map(sum, model["diagnostic"]["matrix"])), len(test_rows))
                        self.assertEqual((result["train_rows"], result["test_rows"]), (len(train_rows), len(test_rows)))

    def test_neighbors_above_training_rows_fail_without_losing_other_models(self):
        frame = pd.DataFrame({"x": range(10), "color": ["blue", "red"] * 5, "target": range(10)})
        config = request("regression", [
            {"algorithm": "k_nearest_neighbors", "neighbors": 100, "weights": "distance", "p": 1},
            {"algorithm": "linear_regression", "fit_intercept": False},
        ])
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            result = exchange(folder, frame, config)[-1]
            self.assertIn("training rows", result["models"][0]["error"])
            self.assertIsNone(result["models"][1]["error"])
            self.assertFalse((folder / "model-0.skops").exists())

    def test_mean_shift_cluster_limit_preserves_other_models(self):
        frame = pd.DataFrame({"x": range(90), "color": ["blue"] * 90})
        config = request("clustering", [
            {"algorithm": "mean_shift", "bandwidth": 0.01, "bin_seeding": False, "max_iter": 10},
            {"algorithm": "k_means", "clusters": 3},
        ])
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            result = exchange(folder, frame, config)[-1]
            self.assertIn("Increase bandwidth", result["models"][0]["error"])
            self.assertIsNone(result["models"][1]["error"])
            self.assertFalse((folder / "model-0.skops").exists())

    def test_group_split_keeps_groups_together(self):
        frame = pd.DataFrame({"group": [1, 1, 1, 2, 2, 3, 3, 3]})
        train, test = split_indices(frame, None, {"kind": "group", "column": "group", "test_percent": 20}, 42)
        self.assertTrue(set(frame.group.iloc[train]).isdisjoint(frame.group.iloc[test]))

    def test_temporal_split_keeps_cutoff_ties_together(self):
        frame = pd.DataFrame({"day": [
            "2025-01-01", "2025-01-02", "2025-01-02", "2025-01-02", "2025-01-03", "2025-01-01",
        ]})
        train, test = split_indices(frame, None, {"kind": "temporal", "column": "day", "test_percent": 40}, 42)
        self.assertEqual(len(test), 4)
        self.assertLess(frame.day.iloc[train].max(), frame.day.iloc[test].min())

    def test_insufficient_class_coverage_is_reported(self):
        frame = pd.DataFrame({"group": [1, 1, 2, 2], "target": ["one", "one", "two", "two"]})
        with self.assertRaisesRegex(ValueError, "Every class"):
            split_indices(frame, frame.target, {"kind": "group", "column": "group", "test_percent": 50}, 42)

    def test_regression_roundtrip_uses_same_holdout_and_fits_preprocessing_only_on_training(self):
        frame = pd.DataFrame({
            "x": range(30), "color": ["blue"] * 24 + ["future"] * 6,
            "target": np.arange(30) * 2, "date": pd.date_range("2025-01-01", periods=30),
        })
        config = request("regression", [{"algorithm": "ridge", "alpha": 1.0},
                                        {"algorithm": "random_forest", "trees": 10, "depth": 4}])
        config["split"] = {"kind": "temporal", "column": "date", "test_percent": 20}
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            messages = exchange(folder, frame, config)
            result = messages[-1]
            self.assertEqual(result["kind"], "result", result)
            self.assertEqual((result["train_rows"], result["test_rows"]), (24, 6))
            self.assertEqual([event["stage"] for event in messages[1:-1]], ["fitting", "evaluating"] * 2)
            for index, model in enumerate(result["models"]):
                self.assertIsNone(model["error"], model)
                pipeline = load_model(folder / f"model-{index}.skops")
                preprocess = pipeline.named_steps["preprocess"].named_transformers_
                self.assertEqual(preprocess["numeric"].named_steps["impute"].statistics_.tolist(), [11.5])
                self.assertEqual(preprocess["categorical"].named_steps["encode"].categories_[0].tolist(), ["blue"])
                features, _ = feature_frame(frame.iloc[24:], config["predictors"])
                np.testing.assert_allclose(pipeline.predict(features), model["diagnostic"]["predicted"])
                self.assertEqual(model["diagnostic"]["actual"], frame.target.iloc[24:].tolist())

    def test_classification_and_clustering_artifacts_and_diagnostics(self):
        frame = pd.DataFrame({
            "x": np.r_[np.arange(20) / 10, 10 + np.arange(20) / 10],
            "color": ["blue"] * 20 + ["red"] * 20,
            "target": ["cold"] * 20 + ["warm"] * 20,
        })
        tasks = [
            ("classification", [{"algorithm": "logistic_regression", "c": 1},
                                {"algorithm": "random_forest", "trees": 10, "depth": 4}]),
            ("clustering", [{"algorithm": "k_means", "clusters": 2},
                            {"algorithm": "gaussian_mixture", "clusters": 2}]),
        ]
        for task, models in tasks:
            with self.subTest(task=task), tempfile.TemporaryDirectory() as root:
                folder = Path(root)
                config = request(task, models)
                result = exchange(folder, frame, config)[-1]
                self.assertEqual(result["kind"], "result", result)
                self.assertEqual((result["train_rows"], result["test_rows"]), (32, 8))
                features, _ = feature_frame(frame, config["predictors"])
                for index, model in enumerate(result["models"]):
                    self.assertIsNone(model["error"], model)
                    self.assertEqual(model["diagnostic"]["kind"], task)
                    pipeline = load_model(folder / f"model-{index}.skops")
                    self.assertEqual(len(pipeline.predict(features)), len(features))
                    if task == "classification":
                        self.assertEqual(sum(map(sum, model["diagnostic"]["matrix"])), 8)
                    else:
                        self.assertEqual(sum(cluster["count"] for cluster in model["diagnostic"]["clusters"]), 8)
                        self.assertGreater(model["metrics"]["silhouette"], 0)

    def test_failed_model_does_not_cancel_remaining_models(self):
        frame = pd.DataFrame({"x": range(10), "color": ["blue", "green"] * 5})
        config = request("clustering", [{"algorithm": "k_means", "clusters": 12},
                                        {"algorithm": "gaussian_mixture", "clusters": 2}])
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            models = exchange(folder, frame, config)[-1]["models"]
            self.assertIsNotNone(models[0]["error"])
            self.assertIsNone(models[1]["error"])
            self.assertFalse((folder / "model-0.skops").exists())
            self.assertTrue((folder / "model-1.skops").exists())


if __name__ == "__main__":
    unittest.main()
