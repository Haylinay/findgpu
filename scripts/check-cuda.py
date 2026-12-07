#!/usr/bin/env python3
"""Non-mutating CUDA driver smoke test; does not install PyTorch or dependencies."""
import ctypes
import sys

try:
    cuda = ctypes.CDLL('libcuda.so.1')
    cuda.cuInit.argtypes = [ctypes.c_uint]
    cuda.cuInit.restype = ctypes.c_int
    cuda.cuDeviceGetCount.argtypes = [ctypes.POINTER(ctypes.c_int)]
    cuda.cuDeviceGetCount.restype = ctypes.c_int
    rc = cuda.cuInit(0)
    print('cuInit:', rc)
    if rc != 0:
        raise RuntimeError(f'CUDA driver initialization failed: {rc}')
    count = ctypes.c_int()
    rc = cuda.cuDeviceGetCount(ctypes.byref(count))
    print('cuDeviceGetCount:', rc, 'devices:', count.value)
    if rc != 0 or count.value < 1:
        raise RuntimeError('No usable CUDA device')
except (OSError, AttributeError, RuntimeError) as exc:
    print(str(exc), file=sys.stderr)
    sys.exit(1)
