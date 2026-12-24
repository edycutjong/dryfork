"""Python imports this file before the program starts. It puts the guard in place, then steps aside."""

import importlib.util
import os
import sys
from pathlib import Path

_here = Path(__file__).resolve().parent


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


if os.environ.get("DRYFORK_ALLOW"):
    try:
        _load("_dryfork_guard", _here.parent / "guard.py").install(os.environ["DRYFORK_ALLOW"])
    except BaseException as error:  # noqa: BLE001 - whatever went wrong, the program must not run unguarded
        # Python would print an error raised here and start the program anyway, without the guard.
        os.write(2, f"dryfork: the guard could not start, so the program was not run: {error}\n".encode())
        os._exit(5)

# The user's own sitecustomize, if there is one, still runs. Another copy of dryfork's does not.
for _entry in sys.path:
    _path = Path(_entry or ".").resolve()
    _dryforks = _path.name == "startup" and (_path.parent / "guard.py").is_file()
    if _path != _here and not _dryforks and (_path / "sitecustomize.py").is_file():
        _load("sitecustomize", _path / "sitecustomize.py")
        break
