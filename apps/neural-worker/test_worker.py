"""Exercises source and packaged workers with the same small data fixtures."""

import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

import neural_worker
from neural_encoding import (MAX_CATEGORIES, MAX_INPUT_WIDTH, Encoder, category_positions,
                             fit_categories, text_codes)
from neural_train import partitions
from neural_techniques import EarlyStopping, append_cluster_features, fit_k_means

SOURCE = Path(__file__).resolve().parent
ENGINES = {"pytorch": "torch", "tensorflow": "tensorflow"}


def command(engine):
    binary = os.environ.get(f"CASSANDRA_TEST_NEURAL_{engine.upper()}")
    if not binary:
        return [sys.executable, str(SOURCE / f"{engine}_worker.py")]
    worker = Path(binary).resolve()
    if worker.name.lower() == "python.exe":
        return [str(worker), "-I", "-B", str(worker.parent / "worker" / f"{engine}_worker.py")]
    return [str(worker)]


def score(engine, root, settings, result, data):
    """Train settings plus a result become a scoring request over data."""
    request = settings["request"]
    pq.write_table(data, root / "data.parquet")
    model = dict(engine=engine, task=request["task"], predictors=request["predictors"],
                 hidden_layers=request["hidden_layers"], data_options=request.get("data_options"),
                 preprocessing=result["preprocessing"], labels=result.get("labels", []))
    columns = dict(prediction="predicted_target",
                   probability="predicted_target_probability" if request["task"] == "classification" else None)
    events = exchange(engine, root, dict(protocol=1, model=model, columns=columns), "--predict")
    return events, pq.read_table(root / "predictions.parquet")


def config(engine, task, device="cpu"):
    return dict(protocol=1, memory_bytes=256 * 1024**2, request=dict(
        engine=engine, device=device, task=task, predictors=["feature"], target="target",
        hidden_layers=[dict(units=12, activation="tanh")],
        training=dict(optimizer="adam", learning_rate=0.025, epochs=20, batch_size=16,
                      seed=42, validation_percent=15, test_percent=15),
    ))


def exchange(engine, root, settings, mode="--train"):
    result = subprocess.run(
        [*command(engine), mode], cwd=root,
        input=json.dumps(settings) + "\n", text=True, encoding="utf-8",
        capture_output=True, timeout=120,
    )
    if result.returncode:
        raise RuntimeError(
            f"{engine} worker exited with status {result.returncode}. "
            f"Protocol output: {result.stdout[-1000:]} Diagnostic output: {result.stderr[-1000:]}"
        )
    return [json.loads(line) for line in result.stdout.splitlines()]


class TrainingTests(unittest.TestCase):
    def setUp(self):
        self.engines = [
            name for name, package in ENGINES.items()
            if importlib.util.find_spec(package) is not None
        ]
        if not self.engines:
            self.skipTest("Install a neural engine to run training tests.")

    def test_cpu_classification_and_regression_roundtrip(self):
        for engine in self.engines:
            for task in ("classification", "regression"):
                with self.subTest(engine=engine, task=task), tempfile.TemporaryDirectory() as folder:
                    root = Path(folder)
                    x = np.linspace(-2, 2, 192)
                    y = ["cold" if value < 0 else "warm" for value in x] if task == "classification" else 2 * x + 3
                    pq.write_table(pa.table(dict(feature=x, target=y)), root / "data.parquet")
                    events = exchange(engine, root, config(engine, task))
                    self.assertEqual(events[0]["kind"], "ready", events[0])
                    self.assertEqual(events[0]["engine"], engine)
                    self.assertEqual(events[1]["device"]["id"], "cpu")
                    self.assertEqual(events[2]["kind"], "prepared")
                    self.assertEqual([e["epoch"] for e in events if e["kind"] == "epoch"], list(range(1, 21)))
                    result = events[-1]
                    self.assertEqual(result["kind"], "result", events[-2:])
                    self.assertEqual(len(result["weights"]), 2)
                    labels = (x >= 0).astype(np.int64) if task == "classification" else np.asarray(y)
                    training = config(engine, task)["request"]["training"]
                    train, _, _ = partitions(labels, task == "classification", training, np.random.default_rng(42))
                    self.assertAlmostEqual(result["preprocessing"]["mean"][0], x[train].mean())
                    evaluation = result["evaluation"]
                    if task == "classification":
                        self.assertGreater(evaluation["accuracy"], 0.9)
                        self.assertEqual(sum(map(sum, evaluation["matrix"])), events[2]["test_rows"])
                    else:
                        self.assertLess(evaluation["mae"], 0.4)
                        self.check_regression_reload(engine, root, result)

    def check_regression_reload(self, engine, root, result, dropout=0):
        points = np.asarray(result["evaluation"]["points"])
        prep = result["preprocessing"]
        x = ((points[:, 0] - 3) / 2 - prep["mean"][0]) / prep["scale"][0]
        x = x.astype(np.float32)[:, None]
        if clusters := prep.get("k_means"):
            x = append_cluster_features(x, np.array(clusters["centers"]), clusters["features"])
        if engine == "pytorch":
            import torch

            layers = [torch.nn.Linear(x.shape[1], 12), torch.nn.Tanh()]
            if dropout:
                layers.append(torch.nn.Dropout(dropout))
            model = torch.nn.Sequential(*layers, torch.nn.Linear(12, 1))
            model.load_state_dict(torch.load(root / "model.pt", weights_only=True, map_location="cpu"))
            model.eval()
            with torch.inference_mode():
                predicted = model(torch.as_tensor(x)).numpy()[:, 0]
        else:
            import tensorflow as tf

            model = tf.keras.models.load_model(root / "model.keras", compile=False, safe_mode=True)
            predicted = model(x, training=False).numpy()[:, 0]
        predicted = predicted * prep["target_scale"] + prep["target_mean"]
        np.testing.assert_allclose(predicted, points[:, 1], rtol=1e-5, atol=1e-5)

    def test_train_only_k_means_and_regularization_roundtrip(self):
        for engine in self.engines:
            with self.subTest(engine=engine), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                x = np.linspace(-2, 2, 160)
                pq.write_table(pa.table(dict(feature=x, target=2 * x + 3)), root / "data.parquet")
                settings = config(engine, "regression")
                settings["request"]["data_options"] = dict(
                    k_means=dict(clusters=3, initialization="k_means_plus_plus", features="distances",
                                 max_iterations=30),
                    overfitting=dict(dropout_rate=0.2, l2=0.01,
                                     early_stopping=dict(patience=2, min_delta=100)),
                )
                events = exchange(engine, root, settings)
                self.assertTrue(events[0]["data_techniques"])
                epochs = [event for event in events if event["kind"] == "epoch"]
                self.assertEqual(len(epochs), 3)
                result = events[-1]
                self.assertEqual(result["kind"], "result", result)
                self.assertTrue(result["selection"]["stopped_early"])
                self.assertEqual(result["selection"]["best_epoch"],
                                 min(epochs, key=lambda event: event["validation_loss"])["epoch"])
                self.assertEqual(len(result["weights"][0][0]), 4)
                self.check_regression_reload(engine, root, result, dropout=0.2)
                points = np.asarray(result["evaluation"]["points"])
                events, predictions = score(engine, root, settings, result,
                                            pa.table(dict(feature=(points[:, 0] - 3) / 2)))
                self.assertEqual(events[-1], dict(kind="scored", rows=len(points)), events)
                self.assertTrue(events[0]["scoring"] and events[0]["text_predictors"])
                np.testing.assert_allclose(predictions["predicted_target"].to_numpy(), points[:, 1],
                                           rtol=1e-5, atol=1e-5)

    def test_text_predictors_train_and_score(self):
        rng = np.random.default_rng(3)
        colors = rng.choice(["red", "blue", "green"], size=240, p=[0.5, 0.3, 0.2]).tolist()
        colors[:4] = [None, None, None, None]
        x = rng.normal(size=240)
        target = ["hot" if color == "red" else "cool" for color in colors]
        for engine in self.engines:
            with self.subTest(engine=engine), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                table = pa.table(dict(feature=x, color=pa.array(colors).dictionary_encode(), target=target))
                pq.write_table(table, root / "data.parquet")
                settings = config(engine, "classification")
                settings["request"]["predictors"] = ["feature", "color"]
                settings["request"]["training"]["epochs"] = 30
                events = exchange(engine, root, settings)
                result = events[-1]
                self.assertEqual(result["kind"], "result", events[-2:])
                categories = result["preprocessing"]["categories"]
                self.assertIsNone(categories[0])
                self.assertEqual(categories[1], ["red", "blue", "green"])
                self.assertEqual(result["preprocessing"]["mean"][1], 0.0)
                self.assertEqual(len(result["weights"][0][0]), 1 + 3)
                self.assertGreater(result["evaluation"]["accuracy"], 0.95)

                result["labels"] = events[2]["labels"]
                scoring = pa.table(dict(
                    id=pa.array(range(6), pa.int64()), feature=[0.0, 0.1, -0.2, 0.3, None, 0.0],
                    color=["red", "blue", "green", "purple", None, "red"]))
                events, predictions = score(engine, root, settings, result, scoring)
                self.assertEqual(events[-1], dict(kind="scored", rows=6), events)
                self.assertEqual(predictions.column_names,
                                 ["id", "feature", "color", "predicted_target",
                                  "predicted_target_probability"])
                self.assertEqual(predictions["id"].to_pylist(), list(range(6)))
                predicted = predictions["predicted_target"].to_pylist()
                self.assertEqual([predicted[0], predicted[1], predicted[2], predicted[5]],
                                 ["hot", "cool", "cool", "hot"])
                probability = predictions["predicted_target_probability"].to_numpy()
                self.assertTrue(((probability >= 0.5) & (probability <= 1)).all())

                numeric_color = scoring.set_column(2, "color", pa.array([1.0] * 6))
                events, _ = score(engine, root, settings, result, numeric_color)
                self.assertEqual(events[-1]["kind"], "error", events)
                self.assertIn("must be text", events[-1]["message"])

    def test_device_selection(self):
        for engine in self.engines:
            with self.subTest(engine=engine), tempfile.TemporaryDirectory() as folder:
                root = Path(folder)
                ready = json.loads(subprocess.check_output([*command(engine), "--probe"], timeout=90))
                self.assertEqual(ready["kind"], "ready", ready)
                self.assertEqual(ready["devices"][0]["id"], "cpu")
                if engine == "tensorflow":
                    self.assertEqual(len(ready["devices"]), 1)
                elif os.environ.get("CASSANDRA_NEURAL_REQUIRE_CUDA") == "1":
                    self.assertGreater(len(ready["devices"]), 1)
                x = np.linspace(-2, 2, 96)
                pq.write_table(pa.table(dict(feature=x, target=2 * x + 3)), root / "data.parquet")
                settings = config(engine, "regression", "auto")
                settings["request"]["training"]["epochs"] = 2
                auto = exchange(engine, root, settings)
                self.assertEqual(auto[1]["device"], ready["devices"][min(1, len(ready["devices"]) - 1)])
                self.assertEqual(auto[-1]["kind"], "result", auto)
                settings["request"]["device"] = "cuda:255"
                invalid = exchange(engine, root, settings)
                self.assertEqual(invalid[-1]["kind"], "error", invalid)
                self.assertIn("CUDA" if engine == "pytorch" else "CPU", invalid[-1]["message"])


class DataTests(unittest.TestCase):
    def test_k_means_ignores_holdout_rows_during_fit(self):
        x = np.array([[-8], [-6], [5], [9], [1000], [-1000]], dtype=np.float32)
        for initialization in ("k_means_plus_plus", "random"):
            with self.subTest(initialization=initialization):
                config = dict(clusters=2, initialization=initialization, max_iterations=20)
                centers = fit_k_means(x, np.arange(4), config, np.random.default_rng(42))
                np.testing.assert_allclose(np.sort(centers[:, 0]), [-7, 7])
                membership = append_cluster_features(x, centers, "membership")
                np.testing.assert_array_equal(membership[:, 1:].sum(axis=1), np.ones(len(x)))
                distances = append_cluster_features(x, centers, "distances")
                np.testing.assert_allclose(distances[:, 1:], np.abs(x - centers.T))
        with self.assertRaisesRegex(ValueError, "distinct training rows"):
            fit_k_means(np.zeros((6, 1), dtype=np.float32), np.arange(4), config, np.random.default_rng(42))

    def test_early_stop_restores_lowest_validation_loss(self):
        class Model:
            weights = 0

            def checkpoint(self):
                return self.weights

            def restore(self, checkpoint):
                self.weights = checkpoint

        model = Model()
        early = EarlyStopping(dict(patience=2, min_delta=0.1))
        for epoch, loss in enumerate([0.9, 0.85, 0.86], start=1):
            model.weights = epoch
            self.assertEqual(early.observe(epoch, loss, model), epoch == 3)
        early.restore(model)
        self.assertEqual(early.best_epoch, 2)
        self.assertEqual(model.weights, 2)

    def test_stratified_partitions_are_disjoint_and_reproducible(self):
        targets = np.repeat([0, 1, 2], [40, 25, 7])
        config = dict(validation_percent=15, test_percent=15)
        first = partitions(targets, True, config, np.random.default_rng(42))
        second = partitions(targets, True, config, np.random.default_rng(42))
        for a, b in zip(first, second):
            np.testing.assert_array_equal(a, b)
            self.assertEqual(set(targets[a]), {0, 1, 2})
        np.testing.assert_array_equal(np.sort(np.concatenate(first)), np.arange(len(targets)))


class EncodingTests(unittest.TestCase):
    def test_keeps_frequent_training_categories_in_a_stable_order(self):
        vocabulary = {}
        column = pa.array(["b", "a", "b", None, "c", "a", "d", "d"]).dictionary_encode()
        codes = text_codes(column, vocabulary, "letter")
        self.assertEqual(codes.tolist(), [0, 1, 0, -1, 2, 1, 3, 3])
        # Row 4 ("c") is held out, so "c" is never a category.
        categories, remap = fit_categories(codes, vocabulary, np.array([0, 1, 2, 3, 5, 6, 7]), "letter")
        self.assertEqual(categories, ["b", "a", "d"])
        self.assertEqual(remap[codes].tolist(), [0, 1, 0, -1, -1, 1, 2, 2])

    def test_caps_categories_and_rejects_identifier_columns(self):
        values = [f"v{index:03d}" for index in range(MAX_CATEGORIES + 8)]
        vocabulary = {}
        codes = text_codes(pa.array(values), vocabulary, "code")
        categories, _ = fit_categories(codes, vocabulary, np.arange(len(values)), "code")
        self.assertEqual(categories, values[:MAX_CATEGORIES])
        with mock.patch("neural_encoding.MAX_DISTINCT", 4), \
                self.assertRaisesRegex(ValueError, "more than 4 distinct"):
            text_codes(pa.array(values), {}, "code")
        with self.assertRaisesRegex(ValueError, "no usable training values"):
            fit_categories(np.array([-1, -1], dtype=np.int32), {}, np.arange(2), "empty")

    def test_scoring_encodes_unseen_and_missing_values_as_zeros(self):
        encoder = Encoder(["x", "color"], [1.0, 0.0], [2.0, 1.0], [None, ["red", "blue"]])
        batch = pa.record_batch(dict(x=[3.0, None, float("nan")],
                                     color=["blue", "purple", None]))
        np.testing.assert_array_equal(encoder.encode_batch(batch), np.array(
            [[1, 0, 1], [0, 0, 0], [0, 0, 0]], dtype=np.float32))
        self.assertEqual(category_positions(pa.array(["red", None]), ["red"]).tolist(), [0, -1])
        with self.assertRaisesRegex(ValueError, "must be numeric"):
            encoder.encode_batch(pa.record_batch(dict(x=["1"], color=["red"])))

    def test_rejects_inputs_wider_than_the_network_limit(self):
        many = [str(index) for index in range(MAX_CATEGORIES)]
        count = MAX_INPUT_WIDTH // MAX_CATEGORIES + 1
        with self.assertRaisesRegex(ValueError, "fewer text predictors"):
            Encoder([f"p{i}" for i in range(count)], [0.0] * count, [1.0] * count, [many] * count)


class ThreadTests(unittest.TestCase):
    def threads(self, cpus, configured=None):
        environment = {} if configured is None else {"CASSANDRA_NEURAL_THREADS": configured}
        with mock.patch.dict(os.environ, environment, clear=False), \
                mock.patch("os.cpu_count", return_value=cpus):
            if configured is None:
                os.environ.pop("CASSANDRA_NEURAL_THREADS", None)
            return neural_worker.cpu_threads()

    def test_leaves_one_core_and_caps_threads(self):
        self.assertEqual(self.threads(None), 1)
        self.assertEqual(self.threads(1), 1)
        self.assertEqual(self.threads(8), 7)
        self.assertEqual(self.threads(64), neural_worker.MAX_THREADS)

    def test_override_is_validated(self):
        self.assertEqual(self.threads(8, "3"), 3)
        self.assertEqual(self.threads(8, "999"), neural_worker.MAX_THREADS)
        for invalid in ("0", "-2", "two", ""):
            self.assertEqual(self.threads(8, invalid), 7)


if __name__ == "__main__":
    unittest.main()
