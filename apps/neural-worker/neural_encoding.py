"""Predictor encoding shared by training and scoring.

Numeric and boolean predictors are standardized with training statistics and
missing or non-finite values become the training mean. Text predictors are
one-hot encoded over their most frequent training values. Missing, rare and
unseen values encode as all zeros. Training and scoring both call
Encoder.encode, so the two paths cannot drift apart.
"""

import numpy as np

MAX_CATEGORIES = 32
MAX_DISTINCT = 10_000
MAX_CATEGORY_BYTES = 256
MAX_INPUT_WIDTH = 512


def is_text(arrow_type):
    import pyarrow as pa

    if pa.types.is_dictionary(arrow_type):
        arrow_type = arrow_type.value_type
    return (pa.types.is_string(arrow_type) or pa.types.is_large_string(arrow_type)
            or pa.types.is_string_view(arrow_type))


def _dictionary(column):
    """Return (distinct values, int64 indices with -1 for missing values)."""
    import pyarrow as pa
    import pyarrow.compute as pc

    if pa.types.is_dictionary(column.type):
        column = column.dictionary_decode()
    if not pa.types.is_string(column.type):
        column = column.cast(pa.string())
    encoded = pc.dictionary_encode(column)
    indices = pc.fill_null(encoded.indices, -1).to_numpy(zero_copy_only=False).astype(np.int64)
    return encoded.dictionary.to_pylist(), indices


def text_codes(column, vocabulary, name):
    """Map values to codes in a growing vocabulary; -1 marks missing values."""
    values, indices = _dictionary(column)
    mapping = np.empty(len(values) + 1, dtype=np.int32)
    for position, value in enumerate(values):
        code = vocabulary.get(value)
        if code is None:
            if len(vocabulary) >= MAX_DISTINCT:
                raise ValueError(
                    f"Text predictor {name} has more than {MAX_DISTINCT:,} distinct values. "
                    "Use text predictors for categories with few distinct values."
                )
            code = vocabulary[value] = len(vocabulary)
        mapping[position] = code
    mapping[-1] = -1
    return mapping[indices]


def category_positions(column, categories):
    """Map values to positions in a fitted category list; -1 when absent."""
    lookup = {value: position for position, value in enumerate(categories)}
    values, indices = _dictionary(column)
    mapping = np.array([lookup.get(value, -1) for value in values] + [-1], dtype=np.int32)
    return mapping[indices]


def fit_categories(codes, vocabulary, training_rows, name):
    """Keep the most frequent training values, ties broken by first appearance."""
    values = [None] * len(vocabulary)
    for value, code in vocabulary.items():
        values[code] = value
    fit = codes[training_rows]
    counts = np.bincount(fit[fit >= 0], minlength=len(values))
    order = np.argsort(-counts, kind="stable")
    categories = [values[code] for code in order
                  if counts[code] > 0 and len(values[code].encode("utf-8")) <= MAX_CATEGORY_BYTES]
    if not categories:
        raise ValueError(f"Text predictor {name} has no usable training values.")
    categories = categories[:MAX_CATEGORIES]
    remap = np.full(len(values) + 1, -1, dtype=np.int32)
    for position, value in enumerate(categories):
        remap[vocabulary[value]] = position
    return categories, remap


class Encoder:
    def __init__(self, predictors, means, scales, categories=None):
        self.predictors = predictors
        self.means = means
        self.scales = scales
        self.categories = categories or [None] * len(predictors)
        self.width = sum(len(values) if values else 1 for values in self.categories)
        if self.width > MAX_INPUT_WIDTH:
            raise ValueError(
                f"Text predictors expand the network input to {self.width} columns. "
                f"Use at most {MAX_INPUT_WIDTH}; choose fewer text predictors."
            )

    @classmethod
    def from_preprocessing(cls, predictors, preprocessing):
        return cls(predictors, preprocessing["mean"], preprocessing["scale"],
                   preprocessing.get("categories"))

    def preprocessing(self):
        result = dict(mean=self.means, scale=self.scales)
        if any(values is not None for values in self.categories):
            result["categories"] = self.categories
        return result

    def encode(self, columns, rows):
        """columns[i] holds float64 values for numeric predictors and int32
        category positions (-1 for none) for text predictors."""
        result = np.zeros((rows, self.width), dtype=np.float32)
        offset = 0
        for index, values in enumerate(columns):
            categories = self.categories[index]
            if categories:
                present = np.flatnonzero(values >= 0)
                result[present, offset + values[present]] = 1
                offset += len(categories)
            else:
                values = np.array(values, dtype=np.float64)
                values[~np.isfinite(values)] = self.means[index]
                result[:, offset] = (values - self.means[index]) / self.scales[index]
                offset += 1
        if not np.isfinite(result).all():
            raise ValueError("Normalized predictors exceed the supported numeric range.")
        return result

    def encode_batch(self, batch):
        """Encode an Arrow record batch that contains every predictor."""
        import pyarrow as pa

        columns = []
        for index, name in enumerate(self.predictors):
            column = batch.column(name)
            if self.categories[index]:
                if not is_text(column.type):
                    raise ValueError(f"Predictor {name} must be text like the training data.")
                columns.append(category_positions(column, self.categories[index]))
            else:
                if is_text(column.type):
                    raise ValueError(f"Predictor {name} must be numeric like the training data.")
                columns.append(column.cast(pa.float64()).to_numpy(zero_copy_only=False))
        return self.encode(columns, batch.num_rows)
