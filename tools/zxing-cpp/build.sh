#!/bin/sh
# Rebuilds js/vendor/zxing-cpp.wasm: zxing-cpp's readers compiled to WebAssembly with
# clang 18 (wasm32-wasip1), a hand-built wasi-libc and libc++ with WebAssembly exceptions.
# No emscripten needed. Run from an empty folder; needs clang, lld, llvm-ar, cmake, git.
# Last built with: zxing-cpp v3.2.1, LLVM 18.1.3 (libc++, libc++abi, libunwind, compiler-rt
# builtins), wasi-libc 0cdcf60.
set -e
QRED=$(cd "$(dirname "$0")/../.." && pwd); W=$(pwd)

# 1. sources
git clone --depth 1 --branch v3.2.1 https://github.com/zxing-cpp/zxing-cpp
git clone --depth 1 https://github.com/WebAssembly/wasi-libc
git clone --depth 1 --branch llvmorg-18.1.3 --filter=blob:none --sparse https://github.com/llvm/llvm-project
git -C llvm-project sparse-checkout set --no-cone /libcxx/ /libcxxabi/ /libunwind/ /runtimes/ /cmake/ /llvm/cmake/ /llvm/utils/llvm-lit/ /compiler-rt/lib/builtins/ /compiler-rt/cmake/ /compiler-rt/CMakeLists.txt /compiler-rt/include/ /libc/

# 2. compiler-rt builtins (the generic C files; the x87 and half-float ones don't build and aren't needed)
mkdir -p rt && for f in llvm-project/compiler-rt/lib/builtins/*.c; do
  clang --target=wasm32-wasip1 -O2 -ffreestanding -fno-builtin -fvisibility=hidden -Illvm-project/compiler-rt/lib/builtins -c "$f" -o "rt/$(basename "$f" .c).o" 2>/dev/null || true
done
llvm-ar rcs rt/libclang_rt.builtins-wasm32.a rt/*.o
mkdir -p resdir/lib/wasi resdir/lib/wasip1 && cp -r "$(clang -print-resource-dir)/include" resdir/
cp rt/libclang_rt.builtins-wasm32.a resdir/lib/wasi/ && cp rt/libclang_rt.builtins-wasm32.a resdir/lib/wasip1/

# 3. wasi-libc
cmake -S wasi-libc -B libc-build -DCMAKE_C_COMPILER=clang -DCMAKE_AR=$(which llvm-ar) -DCMAKE_INSTALL_PREFIX=$W/sysroot \
  -DTARGET_TRIPLE=wasm32-wasip1 -DBUILTINS_LIB=$W/rt/libclang_rt.builtins-wasm32.a -DBUILD_SHARED=OFF -DBUILD_TESTS=OFF -DSETJMP=OFF
cmake --build libc-build -j && cmake --install libc-build

# 4. the unwinder: only its WebAssembly part
F="-fwasm-exceptions -D__USING_WASM_EXCEPTIONS__"
clang --target=wasm32-wasip1 --sysroot=sysroot -resource-dir resdir $F -D_LIBUNWIND_HIDE_SYMBOLS -DNDEBUG -O2 \
  -Illvm-project/libunwind/include -Illvm-project/libunwind/src -c llvm-project/libunwind/src/Unwind-wasm.c -o Unwind-wasm.o
llvm-ar rcs sysroot/lib/wasm32-wasip1/libunwind.a Unwind-wasm.o

# 5. libc++ and libc++abi with WebAssembly exceptions. LLVM 18.1.3 needs one fix: with wasm
#    exceptions a destructor returns its argument, so __cxa_init_primary_exception's dest
#    parameter is void*(*)(void*) there (cxxabi.h, cxa_exception.cpp, and the lambda in
#    libcxx/include/__exception/exception_ptr.h returns __p) - patch as in later LLVM releases.
cat > toolchain.cmake <<EOT
set(CMAKE_SYSTEM_NAME Generic)
set(CMAKE_SYSTEM_PROCESSOR wasm32)
set(CMAKE_C_COMPILER clang)
set(CMAKE_CXX_COMPILER clang++)
set(CMAKE_AR $(which llvm-ar) CACHE FILEPATH "")
set(CMAKE_RANLIB $(which llvm-ranlib || which llvm-ranlib-18) CACHE FILEPATH "")
set(CMAKE_C_COMPILER_TARGET wasm32-wasip1)
set(CMAKE_CXX_COMPILER_TARGET wasm32-wasip1)
set(CMAKE_SYSROOT $W/sysroot)
set(CMAKE_C_FLAGS_INIT "-resource-dir $W/resdir $F")
set(CMAKE_CXX_FLAGS_INIT "-resource-dir $W/resdir $F")
set(CMAKE_TRY_COMPILE_TARGET_TYPE STATIC_LIBRARY)
set(UNIX 1)
EOT
cmake -S llvm-project/runtimes -B cxx-build -DCMAKE_TOOLCHAIN_FILE=$W/toolchain.cmake -DCMAKE_BUILD_TYPE=MinSizeRel -DCMAKE_INSTALL_PREFIX=$W/sysroot \
  -DLLVM_ENABLE_RUNTIMES="libcxx;libcxxabi" -DLLVM_ENABLE_PER_TARGET_RUNTIME_DIR=OFF -DLLVM_COMPILER_CHECKED=ON -DLLVM_INCLUDE_TESTS=OFF -DLLVM_INCLUDE_DOCS=OFF \
  -DLIBCXX_ENABLE_THREADS=OFF -DLIBCXX_HAS_PTHREAD_API=OFF -DLIBCXX_HAS_EXTERNAL_THREAD_API=OFF -DLIBCXX_ENABLE_SHARED=OFF -DLIBCXX_ENABLE_EXPERIMENTAL_LIBRARY=OFF \
  -DLIBCXX_ENABLE_EXCEPTIONS=ON -DLIBCXX_ENABLE_FILESYSTEM=OFF -DLIBCXX_ENABLE_ABI_LINKER_SCRIPT=OFF -DLIBCXX_CXX_ABI=libcxxabi -DLIBCXX_HAS_MUSL_LIBC=ON \
  -DLIBCXX_ENABLE_TIME_ZONE_DATABASE=OFF -DLIBCXX_INCLUDE_BENCHMARKS=OFF -DLIBCXX_INCLUDE_TESTS=OFF -DLIBCXX_INSTALL_LIBRARY_DIR=lib/wasm32-wasip1 -DLIBCXX_ENABLE_STATIC_ABI_LIBRARY=ON \
  -DLIBCXXABI_ENABLE_EXCEPTIONS=ON -DLIBCXXABI_ENABLE_SHARED=OFF -DLIBCXXABI_ENABLE_THREADS=OFF -DLIBCXXABI_HAS_PTHREAD_API=OFF -DLIBCXXABI_HAS_EXTERNAL_THREAD_API=OFF \
  -DLIBCXXABI_USE_LLVM_UNWINDER=OFF -DLIBCXXABI_LIBUNWIND_INCLUDES=$W/llvm-project/libunwind/include -DLIBCXXABI_INSTALL_LIBRARY_DIR=lib/wasm32-wasip1 -DLIBCXXABI_INCLUDE_TESTS=OFF
cmake --build cxx-build -j && cmake --install cxx-build

# 6. zxing-cpp's readers (BitMatrixIO.cpp's SaveAsPBM wrapped in #ifndef __wasm__: no files here).
#    No link-time optimisation: with it, exceptions thrown inside zxing-cpp escape the catch.
cmake -S zxing-cpp/core -B zx-build -DCMAKE_TOOLCHAIN_FILE=$W/toolchain.cmake -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CXX_FLAGS="-resource-dir $W/resdir $F -O2 -ffunction-sections -fdata-sections" -DCMAKE_CXX_FLAGS_RELEASE=-DNDEBUG \
  -DBUILD_SHARED_LIBS=OFF -DZXING_READERS=ON -DZXING_WRITERS=OFF -DZXING_C_API=OFF -DZXING_EXPERIMENTAL_API=OFF
cmake --build zx-build -j

# 7. QRed's bridge (qred_zx.cpp) and the module
clang++ --target=wasm32-wasip1 --sysroot=sysroot -resource-dir resdir $F -std=c++20 -O2 -DNDEBUG -Izxing-cpp/core/src -Izx-build \
  -mexec-model=reactor -Wl,--strip-all -Wl,--gc-sections -o "$QRED/js/vendor/zxing-cpp.wasm" "$QRED/tools/zxing-cpp/qred_zx.cpp" zx-build/libZXing.a -lunwind
