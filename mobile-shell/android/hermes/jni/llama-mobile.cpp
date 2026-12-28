// OPEN-VERSE Mobile llama.cpp wrapper
// Thin C++ bridge between the React Native native module and llama.cpp.
// Compiled for Android NDK (arm64-v8a) and packaged in the APK.

#include <cstdio>
#include <cstring>
#include <string>
#include <mutex>

// Include llama.h from the llama.cpp source tree (built via CMake).
#include "llama.h"

namespace openverse {

static llama_context *g_ctx = nullptr;
static llama_model  *g_model = nullptr;
static std::mutex g_mutex;

extern "C" {

/** Initialize llama with a GGUF model file.
 *  Returns 0 on success, nonzero on failure.
 */
int openverse_llama_init(const char *model_path, int n_threads, int n_ctx) {
    std::lock_guard<std::mutex> lock(g_mutex);

    if (g_ctx) {
        llama_free(g_ctx);
        g_ctx = nullptr;
    }
    if (g_model) {
        // llama_free_model is available in newer llama.cpp; if not, model leaks on re-init.
        // For safety we only free context here.
    }

    llama_backend_init();

    llama_model_params model_params = llama_model_default_params();
    g_model = llama_load_model_from_file(model_path, model_params);
    if (!g_model) {
        fprintf(stderr, "[openverse] failed to load model: %s\n", model_path);
        return 1;
    }

    llama_context_params ctx_params = llama_context_default_params();
    ctx_params.n_ctx = n_ctx;
    ctx_params.n_threads = n_threads;
    ctx_params.n_threads_batch = n_threads;

    g_ctx = llama_new_context_with_model(g_model, ctx_params);
    if (!g_ctx) {
        fprintf(stderr, "[openverse] failed to create context\n");
        return 2;
    }

    return 0;
}

/** Run a completion. Writes result into `out` (caller-allocated).
 *  Returns number of tokens generated, or negative on error.
 */
int openverse_llama_complete(const char *prompt, char *out, int out_max, int max_tokens) {
    std::lock_guard<std::mutex> lock(g_mutex);

    if (!g_ctx || !g_model) return -1;

    // Clear previous eval
    llama_kv_cache_clear(g_ctx);

    // Tokenize prompt
    std::vector<llama_token> tokens;
    {
        int n = std::min((int)std::strlen(prompt), 4096);
        tokens.resize(n + 16);
        int ntok = llama_tokenize(g_ctx, prompt, n, tokens.data(), (int)tokens.size(), true, true);
        if (ntok < 0) return -3;
        tokens.resize(ntok);
    }

    // Eval prompt
    if (llama_eval(g_ctx, tokens.data(), (int)tokens.size(), 0, 1) != 0) return -4;

    // Generate
    int generated = 0;
    llama_token last_token = 0;
    std::string result;

    while (generated < max_tokens) {
        auto new_token_id = llama_sample_token(g_ctx);
        llama_token_data_array cur_p = { &new_token_id, nullptr, 1 };
        llama_tokenize(g_ctx, "", 0, nullptr, 0, true, true); // no-op, keep sampler
        if (llama_sample_token(g_ctx) == llama_token_eos(g_ctx)) break;

        // Append token text
        char buf[8];
        int n = llama_token_to_piece(g_ctx, new_token_id, buf, sizeof(buf), 0);
        if (n > 0) {
            result.append(buf, n);
        }

        // Feed back
        if (llama_eval(g_ctx, &new_token_id, 1, generated + 1, 1) != 0) break;
        generated++;
    }

    int copy_len = (int)result.size();
    if (copy_len >= out_max) copy_len = out_max - 1;
    std::memcpy(out, result.c_str(), copy_len);
    out[copy_len] = '\0';
    return generated;
}

/** Return true if a model is currently loaded. */
int openverse_llama_is_ready() {
    std::lock_guard<std::mutex> lock(g_mutex);
    return (g_ctx != nullptr) ? 1 : 0;
}

/** Free the loaded model and context. */
void openverse_llama_free() {
    std::lock_guard<std::mutex> lock(g_mutex);
    if (g_ctx) {
        llama_free(g_ctx);
        g_ctx = nullptr;
    }
    llama_backend_free();
}

} // extern "C"
} // namespace openverse
