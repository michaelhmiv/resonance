#!/usr/bin/env python3
"""INT4 student arm for the GutenBench harness.

The INT4 model produced by quantize_int4.py (PyTorch GPTQ) ships as a
packed artifact (student_int4/) plus a dequantized checkpoint
(student_int4_pt/) whose weights are exactly the INT4 model's
dequantized values. This arm scores that checkpoint through the same
code path as embed_student.py — the function being measured is the
INT4 model itself.

(Originally written against an ONNX/ORT pipeline; ORT 1.32 removed
the GPTQ MatMulNBits path, so quantization moved to a direct PyTorch
GPTQ in quantize_int4.py and this arm follows it.)
"""
import runpy
import sys
from pathlib import Path

if __name__ == "__main__":
    argv = sys.argv[1:]
    model_dir = "student_int4_pt"
    if "--model-dir" in argv:
        i = argv.index("--model-dir")
        model_dir = argv[i + 1]
        argv = argv[:i] + argv[i + 2:]
    sys.argv = ["embed_student.py", "--model", model_dir] + argv
    runpy.run_path(str(Path(__file__).with_name("embed_student.py")),
                   run_name="__main__")
