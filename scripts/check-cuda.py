#!/usr/bin/env python3
"""CUDA driver inventory and optional tiny arithmetic smoke test.

No packages are installed. The arithmetic check allocates 12 device bytes,
launches one thread, verifies its result, and releases its context.
"""

import argparse
import ctypes as C
import os
import sys


PTX = b"""
.version 6.0
.target sm_50
.address_size 64

.visible .entry add_two(
    .param .u64 inputs,
    .param .u64 output
)
{
    .reg .b64 %rd1, %rd2;
    .reg .b32 %r1, %r2, %r3;
    ld.param.u64 %rd1, [inputs];
    ld.param.u64 %rd2, [output];
    ld.global.u32 %r1, [%rd1];
    ld.global.u32 %r2, [%rd1+4];
    add.u32 %r3, %r1, %r2;
    st.global.u32 [%rd2], %r3;
    ret;
}
"""


def bind(cuda, name, argtypes):
    function = getattr(cuda, name)
    function.argtypes = argtypes
    function.restype = C.c_int
    return function


def checked(function, *args):
    result = function(*args)
    if result != 0:
        raise RuntimeError(f"{function.__name__} failed: CUDA error {result}")


def inventory(cuda):
    init = bind(cuda, "cuInit", [C.c_uint])
    get_count = bind(cuda, "cuDeviceGetCount", [C.POINTER(C.c_int)])
    checked(init, 0)
    print("cuInit: 0")
    count = C.c_int()
    checked(get_count, C.byref(count))
    print(f"cuDeviceGetCount: 0 devices: {count.value}")
    if count.value < 1:
        raise RuntimeError("No usable CUDA device")
    return count.value


def arithmetic(cuda, index):
    ptr_t = C.c_uint64
    handle_t = C.c_void_p
    get_device = bind(cuda, "cuDeviceGet", [C.POINTER(C.c_int), C.c_int])
    create_context = bind(cuda, "cuCtxCreate_v2",
                          [C.POINTER(handle_t), C.c_uint, C.c_int])
    destroy_context = bind(cuda, "cuCtxDestroy_v2", [handle_t])
    alloc = bind(cuda, "cuMemAlloc_v2", [C.POINTER(ptr_t), C.c_size_t])
    free = bind(cuda, "cuMemFree_v2", [ptr_t])
    to_device = bind(cuda, "cuMemcpyHtoD_v2", [ptr_t, C.c_void_p, C.c_size_t])
    to_host = bind(cuda, "cuMemcpyDtoH_v2", [C.c_void_p, ptr_t, C.c_size_t])
    load = bind(cuda, "cuModuleLoadData", [C.POINTER(handle_t), C.c_void_p])
    unload = bind(cuda, "cuModuleUnload", [handle_t])
    get_function = bind(cuda, "cuModuleGetFunction",
                        [C.POINTER(handle_t), handle_t, C.c_char_p])
    launch = bind(cuda, "cuLaunchKernel",
                  [handle_t, C.c_uint, C.c_uint, C.c_uint, C.c_uint, C.c_uint,
                   C.c_uint, C.c_uint, handle_t, C.POINTER(C.c_void_p),
                   C.POINTER(C.c_void_p)])
    synchronize = bind(cuda, "cuCtxSynchronize", [])

    device = C.c_int()
    context = handle_t()
    module = handle_t()
    memory = ptr_t()
    checked(get_device, C.byref(device), index)
    try:
        checked(create_context, C.byref(context), 0, device)
        values = (C.c_uint32 * 2)(19, 23)
        answer = C.c_uint32()
        checked(alloc, C.byref(memory), C.sizeof(values) + C.sizeof(answer))
        checked(to_device, memory, C.cast(values, C.c_void_p), C.sizeof(values))
        ptx = C.create_string_buffer(PTX)
        checked(load, C.byref(module), C.cast(ptx, C.c_void_p))
        kernel = handle_t()
        checked(get_function, C.byref(kernel), module, b"add_two")
        input_ptr = ptr_t(memory.value)
        output_ptr = ptr_t(memory.value + C.sizeof(values))
        args = (C.c_void_p * 2)(
            C.cast(C.byref(input_ptr), C.c_void_p),
            C.cast(C.byref(output_ptr), C.c_void_p),
        )
        checked(launch, kernel, 1, 1, 1, 1, 1, 1, 0, None, args, None)
        checked(synchronize)
        checked(to_host, C.cast(C.byref(answer), C.c_void_p), output_ptr,
                C.sizeof(answer))
        if answer.value != 42:
            raise RuntimeError(f"GPU arithmetic mismatch: {answer.value} != 42")
    finally:
        cleanup = ((free, memory), (unload, module), (destroy_context, context))
        errors = []
        for function, handle in cleanup:
            if handle.value:
                result = function(handle)
                if result != 0:
                    errors.append(f"{function.__name__} cleanup failed: {result}")
        if errors:
            message = "; ".join(errors)
            if sys.exc_info()[0] is None:
                raise RuntimeError(message)
            print(message, file=sys.stderr)
    print(f"CUDA device {index}: 19 + 23 = {answer.value}; arithmetic OK")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--compute", action="store_true",
                        help="also verify one tiny CUDA arithmetic kernel")
    parser.add_argument("--device", type=int, default=0,
                        help="visible CUDA device index for --compute (default 0)")
    args = parser.parse_args()
    try:
        # Keep PTX JIT from writing a persistent cache during this diagnostic.
        if args.compute:
            os.environ["CUDA_CACHE_DISABLE"] = "1"
        cuda = C.CDLL("libcuda.so.1")
        count = inventory(cuda)
        if args.compute:
            if not 0 <= args.device < count:
                raise RuntimeError("Requested CUDA device index is not available")
            arithmetic(cuda, args.device)
    except (OSError, AttributeError, RuntimeError) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
