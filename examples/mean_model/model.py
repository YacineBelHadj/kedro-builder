"""Small dependency-free example; replace these functions with your own code."""


def train(values):
    """Fit a constant prediction from the training values."""
    if not values:
        raise ValueError('Training values must not be empty')
    return {'mean': sum(values) / len(values)}


def predict(model, values):
    """Predict once for each supplied value."""
    return [model['mean'] for _ in values]


def evaluate(predictions, expected):
    """Calculate mean absolute error on held-out values."""
    if not expected or len(predictions) != len(expected):
        raise ValueError('Provide aligned, nonempty predictions and expected values')
    return {'mae': sum(abs(a - b) for a, b in zip(predictions, expected)) / len(expected)}


def adapt(parent, values, weight=0.5):
    """Explicit adaptation behavior; the builder does not infer this function."""
    fresh = train(values)
    return {'mean': (1 - weight) * parent['mean'] + weight * fresh['mean']}
