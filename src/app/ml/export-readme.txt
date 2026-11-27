Cassandra model export

Use the package versions recorded in metadata.json. The model expects a
pandas DataFrame with the feature names listed in metadata.json, in order.
For joins, names use source ID and column name, separated by a colon.

Prepare the input rows using the same source transformations as training,
then convert numeric columns to float64 and replace infinities with NaN.
Convert categorical columns to strings, preserving missing values as NaN.
The saved Pipeline applies the learned imputation, encoding and scaling.

Use only artifacts from sources you trust. Cassandra's models can require
the following standard NumPy and scikit-learn types when loading with skops:

    import skops.io

    allowed = {
        "numpy.dtype", "sklearn.tree._tree.Tree",
        "sklearn.cluster._bisect_k_means._BisectingTree",
        "sklearn.cluster._kmeans._kmeans_single_lloyd",
    }
    extra = set(skops.io.get_untrusted_types(file="model.skops"))
    if extra - allowed:
        raise ValueError("Review unexpected types before loading this model")
    pipeline = skops.io.load("model.skops", trusted=list(allowed))
    predictions = pipeline.predict(frame)
