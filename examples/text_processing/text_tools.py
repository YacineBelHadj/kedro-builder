"""A second, non-model example to demonstrate project-independent import."""


def normalize(text):
    return ' '.join(text.lower().split())


def count_words(text):
    return {'words': len(text.split())}
