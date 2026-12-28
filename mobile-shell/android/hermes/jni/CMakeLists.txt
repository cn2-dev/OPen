# OPEN-VERSE Mobile llama.cpp CMake build
# Compiles libllama-mobile.so for Android ARM64.
# Packaged in src/main/jniLibs/arm64-v8a/ and loaded by OpenverseAgentModule.

cmake_minimum_required(VERSION 3.22.1)
project("openverse-llama-mobile")

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# llama.cpp source (downloaded or vendored — not committed to git)
set(LLAMA_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../hermes-mobile/llama-cpp" CACHE PATH "Path to llama.cpp source")

include_directories(${LLAMA_DIR})
include_directories(${LLAMA_DIR}/common)

add_library(llama-mobile SHARED
    llama-mobile.cpp
    ${LLAMA_DIR}/llama.cpp
    ${LLAMA_DIR}/common/params.cpp
)

target_compile_definitions(llama-mobile PRIVATE GGML_USE_ACCELERATE=1)
target_link_libraries(llama-mobile android log)

set_target_properties(llama-mobile PROPERTIES
    LIBRARY_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/../../../app/src/main/jniLibs/arm64-v8a"
)
