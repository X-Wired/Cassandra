Cassandra Neural Network Lab

metadata.json lists the engine version, layer configuration and ordered input
columns. Encode the predictors in that order, then convert the result to float32.

For a numeric predictor, convert booleans to 0 and 1, replace missing or
non-finite values with the saved predictor mean, then subtract the mean and
divide by the scale. This produces one input column.

When preprocessing.categories is present, it is aligned with the predictors.
A null entry marks a numeric predictor. A list marks a text predictor, which
produces one input column per listed category: 1 for the column matching the
value and 0 elsewhere. Missing values and values not in the list produce all
zeros. The mean and scale of a text predictor are unused.

When preprocessing.k_means is present, its centers use the encoded input
space. In center order, append one Euclidean distance per center for "distances",
or a one-hot vector marking the nearest center for "membership". Resolve ties
by taking the first center. The network input width is the number of
encoded predictor columns plus the number of centers.

For PyTorch, reconstruct a torch.nn.Sequential network with nn.Linear and the
indicated activations (ReLU, Tanh or Sigmoid). After each hidden activation,
include nn.Dropout with data_options.overfitting.dropout_rate if it is positive.
End with a Linear layer using one output per label for classification or one
output for regression. Load model.pt
with torch.load("model.pt", map_location="cpu", weights_only=True), pass the
result to model.load_state_dict(), then call model.eval().

For TensorFlow, open model.keras with tf.keras.models.load_model("model.keras",
compile=False, safe_mode=True).

For classification, take the argmax of the output logits and look up that
index in the label list. For regression, multiply by preprocessing.target_scale
and add preprocessing.target_mean to recover the original units.
