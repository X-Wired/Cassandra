from neural_worker import CPU, THREADS, serve


class TensorFlow:
    name = "tensorflow"

    def __init__(self):
        import os

        os.environ["KERAS_BACKEND"] = "tensorflow"
        import tensorflow as tf

        self.tf = tf
        self.version = tf.__version__
        tf.config.set_visible_devices([], "GPU")
        tf.config.threading.set_intra_op_parallelism_threads(THREADS)
        tf.config.threading.set_inter_op_parallelism_threads(1)

    def devices(self):
        with self.tf.device("/CPU:0"):
            self.tf.reduce_sum(self.tf.ones((2, 2))).numpy()
        return [CPU]

    def resolve_device(self, selection):
        if selection in ("cpu", "auto"):
            return CPU
        raise ValueError("TensorFlow uses CPU in the native Windows package.")

    def model(self, request, inputs, outputs, _device):
        return DenseModel(self.tf, request, inputs, outputs)

    def load(self, _description, inputs, outputs):
        """Open the saved Keras model and check its input and output widths."""
        tf = self.tf
        with tf.device("/CPU:0"):
            network = tf.keras.models.load_model("model.keras", compile=False, safe_mode=True)
        if tuple(network.input_shape[1:]) != (inputs,) or tuple(network.output_shape[1:]) != (outputs,):
            raise ValueError("The saved model does not match its preprocessing.")
        return SavedModel(tf, network)


class SavedModel:
    def __init__(self, tf, network):
        self.tf = tf
        self.network = network

    def predict(self, x):
        with self.tf.device("/CPU:0"):
            return self.network(x, training=False).numpy()


class DenseModel:
    def __init__(self, tf, request, inputs, outputs):
        self.tf = tf
        self.classification = request["task"] == "classification"
        settings = request["training"]
        prevention = (request.get("data_options") or {}).get("overfitting") or {}
        dropout = prevention.get("dropout_rate", 0)
        l2 = prevention.get("l2", 0)
        regularizer = tf.keras.regularizers.L2(l2) if l2 else None
        tf.keras.utils.set_random_seed(settings["seed"])
        with tf.device("/CPU:0"):
            layers = [tf.keras.Input(shape=(inputs,))]
            for layer in request["hidden_layers"]:
                layers.append(tf.keras.layers.Dense(
                    layer["units"], activation=layer["activation"], kernel_regularizer=regularizer
                ))
                if dropout:
                    layers.append(tf.keras.layers.Dropout(dropout))
            layers.append(tf.keras.layers.Dense(outputs, kernel_regularizer=regularizer))
            self.network = tf.keras.Sequential(layers)
            optimizer = tf.keras.optimizers.Adam if settings["optimizer"] == "adam" else tf.keras.optimizers.SGD
            self.optimizer = optimizer(learning_rate=settings["learning_rate"])
            self.loss = (tf.keras.losses.SparseCategoricalCrossentropy(from_logits=True)
                         if self.classification else tf.keras.losses.MeanSquaredError())

    def train_batch(self, x, y):
        tf = self.tf
        with tf.device("/CPU:0"), tf.GradientTape() as tape:
            output = self.network(x, training=True)
            loss = self.loss(y if self.classification else y[:, None], output)
            penalties = self.network.losses
            if penalties:
                loss = loss + tf.add_n(penalties)
        variables = self.network.trainable_variables
        self.optimizer.apply_gradients(zip(tape.gradient(loss, variables), variables))

    def predict(self, x):
        return self.network(x, training=False).numpy()

    def weights(self):
        return [layer.kernel.numpy().T for layer in self.network.layers
                if isinstance(layer, self.tf.keras.layers.Dense)]

    def checkpoint(self):
        return self.network.get_weights()

    def restore(self, checkpoint):
        self.network.set_weights(checkpoint)

    def save(self):
        self.network.save("model.keras")


if __name__ == "__main__":
    serve(TensorFlow)
