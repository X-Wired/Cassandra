"""Versioned bridge shared by the two neural workers."""

import json
import os
import sys

PROTOCOL = 1
MAX_FRAME = 1024 * 1024

MAX_THREADS = 16


def cpu_threads():
    """Leave one core for the desktop app; CASSANDRA_NEURAL_THREADS overrides."""
    configured = os.environ.get("CASSANDRA_NEURAL_THREADS", "")
    if configured.isdigit() and int(configured) > 0:
        return min(int(configured), MAX_THREADS)
    return max(1, min((os.cpu_count() or 1) - 1, MAX_THREADS))


THREADS = cpu_threads()
for variable in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS",
                 "TF_NUM_INTRAOP_THREADS"):
    os.environ[variable] = str(THREADS)
os.environ["TF_NUM_INTEROP_THREADS"] = "1"
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")

def serve(engine_type):
    # Keep Python/native framework output off the protocol descriptor.
    with os.fdopen(os.dup(sys.stdout.fileno()), "wb") as protocol:
        os.dup2(sys.stderr.fileno(), sys.stdout.fileno())

        def emit(kind, **fields):
            data = json.dumps(dict(kind=kind, **fields), allow_nan=False).encode("utf-8") + b"\n"
            if len(data) > MAX_FRAME:
                raise ValueError("The worker response exceeds the protocol limit.")
            protocol.write(data)
            protocol.flush()

        try:
            engine = engine_type()
            mode = sys.argv[1:]
            if mode not in (["--probe"], ["--train"], ["--predict"]):
                raise ValueError("Expected --probe, --train or --predict.")
            emit("ready", protocol=PROTOCOL, engine=engine.name, version=engine.version,
                 devices=engine.devices() if mode == ["--probe"] else [], data_techniques=True,
                 text_predictors=True, scoring=True)
            if mode != ["--probe"]:
                line = sys.stdin.buffer.readline(MAX_FRAME + 1)
                if not line.endswith(b"\n") or len(line) > MAX_FRAME:
                    raise ValueError("Missing or oversized request.")
                request = json.loads(line)
                section = "request" if mode == ["--train"] else "model"
                if request["protocol"] != PROTOCOL or request[section]["engine"] != engine.name:
                    raise ValueError("Incompatible neural worker protocol.")
                if mode == ["--train"]:
                    from neural_train import train

                    train(request, engine, emit)
                else:
                    from neural_predict import predict

                    predict(request, engine, emit)
        except Exception as error:
            emit("error", message=str(error)[:500] or type(error).__name__)


CPU = dict(id="cpu", label="CPU")
