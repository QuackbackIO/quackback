"""Schemathesis hooks for the API fuzz run (loaded through SCHEMATHESIS_HOOKS)."""

from urllib.parse import unquote

import schemathesis


@schemathesis.hook
def filter_path_parameters(context, path_parameters):
    """Skip a path segment the router reads as another route.

    A segment that is empty, only whitespace or only dots is trimmed or
    resolved away before routing, so the request reaches a different
    operation from the one it was generated for. Values arrive percent-encoded.
    """
    for value in (path_parameters or {}).values():
        if isinstance(value, str) and not unquote(value).strip().strip("."):
            return False
    return True
