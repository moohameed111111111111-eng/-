package app.phonecontrol.agent

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** A small pairing UI. All actual input is performed by the accessibility service. */
class MainActivity : Activity() {
    private val preferences by lazy { getSharedPreferences("phone_control", MODE_PRIVATE) }
    private val mainHandler = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        // WebSocket reads are long-lived; OkHttp uses ping/pong for liveness.
        .readTimeout(0, TimeUnit.SECONDS)
        .writeTimeout(10, TimeUnit.SECONDS)
        .build()

    private var webSocket: WebSocket? = null
    private lateinit var serverUrlInput: EditText
    private lateinit var connectionStatus: TextView
    private lateinit var pairingCode: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        serverUrlInput = findViewById(R.id.serverUrl)
        connectionStatus = findViewById(R.id.connectionStatus)
        pairingCode = findViewById(R.id.pairingCode)
        val connectButton = findViewById<Button>(R.id.connectButton)
        val accessibilityButton = findViewById<Button>(R.id.accessibilityButton)
        val revokeButton = findViewById<Button>(R.id.revokeButton)

        serverUrlInput.setText(
            preferences.getString(KEY_SERVER_URL, BuildConfig.DEFAULT_SERVER_URL)
        )
        connectButton.setOnClickListener { connect() }
        accessibilityButton.setOnClickListener {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }
        revokeButton.setOnClickListener { revokePairing() }

        // Reconnect with the saved bearer token when the activity is recreated.
        if (preferences.getString(KEY_RECONNECT_TOKEN, null) != null) connect()
    }

    private fun connect() {
        webSocket?.cancel()
        val baseUrl = serverUrlInput.text.toString().trim().removeSuffix("/")
        if (!baseUrl.startsWith("ws://") && !baseUrl.startsWith("wss://")) {
            connectionStatus.setText(R.string.invalid_server_url)
            return
        }
        preferences.edit().putString(KEY_SERVER_URL, baseUrl).apply()

        val endpoint = if (baseUrl.endsWith("/ws")) baseUrl else "$baseUrl/ws"
        val token = preferences.getString(KEY_RECONNECT_TOKEN, null)
        val query = buildString {
            append("?role=phone")
            if (!token.isNullOrEmpty()) append("&token=").append(Uri.encode(token))
        }
        val request = Request.Builder()
            .url(webSocketHttpUrl("$endpoint$query"))
            .build()
        connectionStatus.setText(R.string.not_connected)
        webSocket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                mainHandler.post { connectionStatus.setText(R.string.connected) }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                mainHandler.post {
                    try {
                        handleServerMessage(JSONObject(text))
                    } catch (_: Exception) {
                        connectionStatus.text = "تعذّر قراءة رسالة الخادم"
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }

            override fun onFailure(webSocket: WebSocket, throwable: Throwable, response: Response?) {
                mainHandler.post { connectionStatus.setText(R.string.disconnected) }
            }
        })
    }

    private fun handleServerMessage(message: JSONObject) {
        when (message.optString("type")) {
            "phone_ready" -> {
                val code = message.optString("pairingCode")
                pairingCode.setText(getString(R.string.pairing_code_format, code))
                connectionStatus.setText(R.string.connected)
            }
            "paired" -> {
                val token = message.optString("reconnectToken")
                val phoneId = message.optString("phoneId")
                if (token.isNotEmpty() && phoneId.isNotEmpty()) {
                    preferences.edit()
                        .putString(KEY_RECONNECT_TOKEN, token)
                        .putString(KEY_PHONE_ID, phoneId)
                        .apply()
                }
                pairingCode.setText(R.string.paired)
                connectionStatus.setText(R.string.connected)
            }
            "command" -> {
                val commandId = message.optString("commandId")
                val command = message.optJSONObject("command")
                val result = if (command == null) {
                    CommandResult(false, "الأمر غير صالح")
                } else {
                    ControlAccessibilityService.execute(command)
                }
                sendCommandResult(commandId, result)
            }
            "unpaired" -> {
                clearLocalPairing()
                pairingCode.setText(R.string.revoked)
            }
            "error" -> connectionStatus.text = message.optString("message")
        }
    }

    private fun sendCommandResult(commandId: String, result: CommandResult) {
        val response = JSONObject()
            .put("type", "command_result")
            .put("commandId", commandId)
            .put("ok", result.ok)
            .put("message", result.message)
        webSocket?.send(response.toString())
    }

    private fun revokePairing() {
        val token = preferences.getString(KEY_RECONNECT_TOKEN, null)
        val phoneId = preferences.getString(KEY_PHONE_ID, null)
        if (token.isNullOrEmpty() || phoneId.isNullOrEmpty()) {
            clearLocalPairing()
            pairingCode.setText(R.string.revoked)
            return
        }

        val baseUrl = serverUrlInput.text.toString().trim().removeSuffix("/")
        val apiBase = if (baseUrl.endsWith("/ws")) {
            baseUrl.removeSuffix("/ws")
        } else {
            baseUrl
        }
        val apiUrl = "$apiBase/api/revoke"
        val body = JSONObject()
            .put("phoneId", phoneId)
            .put("token", token)
            .toString()
            .toRequestBody("application/json; charset=utf-8".toMediaType())
        val request = try {
            Request.Builder().url(webSocketHttpUrl(apiUrl)).post(body).build()
        } catch (_: Exception) {
            connectionStatus.setText(R.string.invalid_server_url)
            return
        }
        client.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: java.io.IOException) {
                mainHandler.post { connectionStatus.setText(R.string.revoke_failed) }
            }

            override fun onResponse(call: Call, response: Response) {
                val successful = response.isSuccessful
                val responseBody = response.body?.string().orEmpty()
                response.close()
                mainHandler.post {
                    if (successful) {
                        clearLocalPairing()
                        val code = try {
                            JSONObject(responseBody).optString("pairingCode")
                        } catch (_: Exception) {
                            ""
                        }
                        if (code.isNotEmpty()) {
                            pairingCode.setText(getString(R.string.pairing_code_format, code))
                        } else {
                            pairingCode.setText(R.string.revoked)
                        }
                    } else {
                        connectionStatus.setText(R.string.revoke_failed)
                    }
                }
            }
        })
    }

    private fun clearLocalPairing() {
        preferences.edit()
            .remove(KEY_RECONNECT_TOKEN)
            .remove(KEY_PHONE_ID)
            .apply()
    }

    private fun webSocketHttpUrl(value: String): String = when {
        value.startsWith("wss://") -> "https://" + value.removePrefix("wss://")
        value.startsWith("ws://") -> "http://" + value.removePrefix("ws://")
        else -> value
    }

    override fun onDestroy() {
        webSocket?.cancel()
        client.dispatcher.executorService.shutdown()
        client.connectionPool.evictAll()
        mainHandler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private companion object {
        const val KEY_SERVER_URL = "server_url"
        const val KEY_RECONNECT_TOKEN = "reconnect_token"
        const val KEY_PHONE_ID = "phone_id"
    }
}
