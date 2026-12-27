package app.phonecontrol.agent

import android.graphics.Rect
import android.media.AudioManager
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.accessibilityservice.AccessibilityService
import org.json.JSONObject

data class CommandResult(val ok: Boolean, val message: String)

/**
 * Executes only the explicit command allowlist exposed by the bridge server.
 * No window content is logged, persisted, or sent to the controller.
 */
class ControlAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile
        private var instance: ControlAccessibilityService? = null

        fun execute(command: JSONObject): CommandResult {
            val service = instance
                ?: return CommandResult(false, "فعّل إمكانية الوصول أولًا")
            return service.executeCommand(command)
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Events are deliberately ignored: this app does not collect screen data.
    }

    override fun onInterrupt() {
        // No ongoing gesture or input stream is owned by this service.
    }

    private fun executeCommand(command: JSONObject): CommandResult = try {
        val type = command.getString("type")
        val params = command.optJSONObject("params") ?: JSONObject()
        when (type) {
            "back" -> globalAction(GLOBAL_ACTION_BACK, "تم إرسال الأمر رجوع")
            "home" -> globalAction(GLOBAL_ACTION_HOME, "تم إرسال الأمر الرئيسية")
            "recents" -> globalAction(GLOBAL_ACTION_RECENTS, "تم إرسال الأمر التطبيقات الأخيرة")
            "notifications" -> globalAction(GLOBAL_ACTION_NOTIFICATIONS, "تم فتح التنبيهات")
            "quick_settings" -> globalAction(GLOBAL_ACTION_QUICK_SETTINGS, "تم فتح الإعدادات السريعة")
            "volume_up" -> changeVolume(AudioManager.ADJUST_RAISE)
            "volume_down" -> changeVolume(AudioManager.ADJUST_LOWER)
            "click" -> clickByTarget(params)
            "click_at" -> clickAt(params.getDouble("x").toInt(), params.getDouble("y").toInt())
            "type_text" -> typeText(params.getString("text"))
            else -> CommandResult(false, "الأمر غير مسموح به")
        }
    } catch (_: Exception) {
        CommandResult(false, "تعذّر تنفيذ الأمر")
    }

    private fun globalAction(action: Int, successMessage: String): CommandResult {
        val performed = performGlobalAction(action)
        return CommandResult(
            performed,
            if (performed) successMessage else "تعذّر تنفيذ الأمر؛ قد تكون الشاشة مقفلة"
        )
    }

    private fun changeVolume(direction: Int): CommandResult = try {
        val audio = getSystemService(AUDIO_SERVICE) as AudioManager
        audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, 0)
        CommandResult(true, "تم تغيير الصوت")
    } catch (_: SecurityException) {
        CommandResult(false, "صلاحية الصوت غير ممنوحة")
    }

    private fun clickByTarget(params: JSONObject): CommandResult {
        val root = rootInActiveWindow
            ?: return CommandResult(false, "لا توجد نافذة نشطة")
        val text = if (params.has("text")) params.getString("text") else null
        val description = if (params.has("contentDescription")) params.getString("contentDescription") else null
        val target = findByTarget(root, text, description)
            ?: return CommandResult(false, "لم يتم العثور على العنصر")
        val clickable = clickableAncestor(target) ?: target
        val performed = clickable.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        return CommandResult(performed, if (performed) "تم الضغط على العنصر" else "العنصر غير قابل للضغط")
    }

    private fun clickAt(x: Int, y: Int): CommandResult {
        val root = rootInActiveWindow
            ?: return CommandResult(false, "لا توجد نافذة نشطة")
        val target = findNodeAt(root, x, y)
            ?: return CommandResult(false, "لا يوجد عنصر عند هذه الإحداثيات")
        val clickable = clickableAncestor(target) ?: target
        val performed = clickable.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        return CommandResult(performed, if (performed) "تم الضغط بالإحداثيات" else "تعذّر الضغط")
    }

    private fun typeText(text: String): CommandResult {
        val root = rootInActiveWindow
            ?: return CommandResult(false, "لا توجد نافذة نشطة")
        val focused = findFocused(root)
            ?: return CommandResult(false, "افتح حقل نص نشط أولًا")
        if (!focused.isEditable) return CommandResult(false, "الحقل النشط غير قابل للإدخال")
        // Never type into a password field, even if the controller requests it.
        if (focused.isPassword) return CommandResult(false, "كتابة كلمات المرور ممنوعة")
        val arguments = Bundle().apply {
            putCharSequence(
                AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                text
            )
        }
        val performed = focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)
        return CommandResult(performed, if (performed) "تم إدخال النص" else "تعذّر إدخال النص")
    }

    private fun findByTarget(
        node: AccessibilityNodeInfo,
        text: String?,
        description: String?,
    ): AccessibilityNodeInfo? {
        val nodeText = node.text?.toString()
        val nodeDescription = node.contentDescription?.toString()
        val matches = (!text.isNullOrEmpty() && nodeText == text)
            || (!description.isNullOrEmpty() && nodeDescription == description)
        if (matches) return node
        for (index in 0 until node.childCount) {
            val child = node.getChild(index) ?: continue
            val match = findByTarget(child, text, description)
            if (match != null) return match
        }
        return null
    }

    private fun findNodeAt(node: AccessibilityNodeInfo, x: Int, y: Int): AccessibilityNodeInfo? {
        val bounds = Rect()
        node.getBoundsInScreen(bounds)
        if (!bounds.contains(x, y)) return null
        var deepest: AccessibilityNodeInfo? = null
        for (index in 0 until node.childCount) {
            val child = node.getChild(index) ?: continue
            val match = findNodeAt(child, x, y)
            if (match != null) deepest = match
        }
        return deepest ?: node
    }

    private fun findFocused(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (node.isFocused) return node
        for (index in 0 until node.childCount) {
            val child = node.getChild(index) ?: continue
            val focused = findFocused(child)
            if (focused != null) return focused
        }
        return null
    }

    private fun clickableAncestor(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        var current: AccessibilityNodeInfo? = node
        while (current != null) {
            val currentNode = current
            if (currentNode.isClickable) return currentNode
            current = currentNode.parent
        }
        return null
    }
}
