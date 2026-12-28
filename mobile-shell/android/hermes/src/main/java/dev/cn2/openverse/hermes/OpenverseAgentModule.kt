// OPEN-VERSE Mobile Local Agent - React Native Native Module (Kotlin)
// Called by HermesAgentBridge from JS. Starts/stops the embedded CPython + llama.cpp runtime.

package dev.cn2.openverse.hermes

import android.content.Context
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise

class OpenverseAgentModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "OpenverseAgentModule"

    private var running = false
    private var modelLoaded = false
    private var pythonReady = false

    @ReactMethod
    fun startLocalAgent(modelPath: String, nThreads: Int, contextSize: Int, promise: Promise) {
        try {
            // TODO: Replace with actual embedded CPython + llama.cpp startup.
            // Scaffold placeholder: in a real build this would:
            //   1. Extract python AAR to app files dir
            //   2. Load libllama-mobile.so via System.loadLibrary
            //   3. Call openverse_llama_init(modelPath, nThreads, contextSize)
            //   4. Start the agent subprocess
            running = true
            pythonReady = true
            modelLoaded = true
            promise.resolve(mapOf(
                "running" to running,
                "pythonReady" to pythonReady,
                "modelLoaded" to modelLoaded,
                "message" to "OPEN-VERSE local agent started",
            ))
        } catch (e: Exception) {
            running = false
            promise.reject("AGENT_START_FAILED", e.message ?: "Unknown error", e)
        }
    }

    @ReactMethod
    fun stopLocalAgent(promise: Promise) {
        try {
            running = false
            pythonReady = false
            modelLoaded = false
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("AGENT_STOP_FAILED", e.message ?: "Unknown error", e)
        }
    }

    @ReactMethod
    fun getAgentStatus(promise: Promise) {
        promise.resolve(mapOf(
            "running" to running,
            "pythonReady" to pythonReady,
            "modelLoaded" to modelLoaded,
            "message" to if (running) "OPEN-VERSE local agent running" else "Local agent stopped",
        ))
    }

    @ReactMethod
    fun runAgent(prompt: String, promise: Promise) {
        if (!running || !pythonReady) {
            promise.reject("AGENT_NOT_READY", "Local agent is not running")
            return
        }
        // TODO: Send prompt to embedded CPython via pipe/socket, stream back result.
        promise.resolve("OPEN-VERSE local agent received: $prompt\n(embedded inference not yet wired in this scaffold)")
    }
}
