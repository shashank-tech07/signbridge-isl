"""Register NVIDIA wheel DLL directories for ONNX Runtime on Windows."""
import os
from pathlib import Path
import sysconfig

_handles = []
_registered = False


def prepare_cuda():
    global _registered
    if _registered or os.name != "nt":
        return
    _registered = True
    root = Path(sysconfig.get_paths()["purelib"]) / "nvidia"
    dirs = sorted(p for p in root.glob("*/bin") if p.is_dir())
    for directory in dirs:
        _handles.append(os.add_dll_directory(str(directory)))
    if dirs:
        os.environ["PATH"] = os.pathsep.join(map(str, dirs)) + os.pathsep + os.environ.get("PATH", "")
