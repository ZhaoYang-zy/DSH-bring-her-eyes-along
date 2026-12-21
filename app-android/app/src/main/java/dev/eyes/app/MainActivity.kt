package dev.eyes.app

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.SurfaceTexture
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.MotionEvent
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import android.widget.Toast
import android.widget.ArrayAdapter
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs

private data class NamedOption(val id: String, val label: String)

/**
 * 一个界面装下 M0 的全部动作：配对、连接、说话、听她说。
 * 故意不用 XML 布局和 AndroidX：第一次编译越少变量越好。
 */
class MainActivity : Activity() {

    private val colorBg = Color.parseColor("#070A12")
    private val colorCard = Color.parseColor("#D0121826")
    private val colorCardStroke = Color.parseColor("#33A9C7FF")
    private val colorField = Color.parseColor("#CC0B101A")
    private val colorFieldStroke = Color.parseColor("#33FFFFFF")
    private val colorText = Color.parseColor("#E8EAF0")
    private val colorMuted = Color.parseColor("#A8B2C8")
    private val colorAccent = Color.parseColor("#7CC4FF")
    private val colorButton = Color.parseColor("#2E7CC4FF")
    private val colorButtonPressed = Color.parseColor("#667CC4FF")
    private val colorButtonStroke = Color.parseColor("#667CC4FF")

    private lateinit var prefs: Prefs
    private lateinit var client: EyesClient
    private val capture = AudioCapture { pcm, length ->
        client.sendAudio(pcm, length)
        watchBargeIn(pcm, length)
    }
    private val player = AudioPlayer()
    private var camera: CameraCapture? = null
    private var framesSent = 0
    private var micHits = 0

    /** 只有她这段语音正在播时才允许本地打断，避免播完后一直误触发。 */
    @Volatile
    private var bargeInArmed = false

    // 从服务端同步下来的设置
    private var voiceEnabled = true
    private var videoEnabled = true
    private var frameIntervalMs = 1500
    private var ttsVoice = ""
    private var proactive = true
    private var proactiveIntervalSec = 44
    private var personas: List<NamedOption> = emptyList()
    private var voices: List<NamedOption> = emptyList()
    private var activePersonaId = ""

    private lateinit var statusView: TextView
    private lateinit var hostInput: EditText
    private lateinit var portInput: EditText
    private lateinit var codeInput: EditText
    private lateinit var textInput: EditText
    private lateinit var logView: TextView
    private lateinit var micButton: Button
    private lateinit var connectButton: Button
    private lateinit var cameraButton: Button
    private lateinit var preview: TextureView
    private lateinit var previewPlaceholder: TextView
    private lateinit var frameStatus: TextView
    private lateinit var voiceSettingButton: Button
    private lateinit var videoSettingButton: Button
    private lateinit var rateButton: Button
    private lateinit var personaButton: Button
    private lateinit var soundButton: Button
    private lateinit var character: CharacterAvatar

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = colorBg
        window.navigationBarColor = colorBg
        prefs = Prefs(this)
        client = EyesClient(object : EyesClient.Listener {
            override fun onState(state: String) = ui { statusView.text = state }

            override fun onReady(sessionId: Int) = ui { append("已连上，会话 $sessionId") }

            override fun onReply(text: String, latencyMs: Long) = ui { append("她：$text  ($latencyMs ms)") }

            override fun onHeard(text: String) = ui {
                if (text.isNotBlank()) append("我（语音）：$text")
            }

            override fun onSpeechStart() {
                bargeInArmed = true
            }

            override fun onSpeechEnd() {
                bargeInArmed = false
                micHits = 0
            }

            override fun onAudio(pcm: ByteArray) {
                if (!player.isStarted) player.start()
                player.write(pcm)
            }

            override fun onInterrupted() = ui {
                player.flush()
                append("（被打断）")
            }

            override fun onProactive(text: String) = ui { append("她先开口：$text") }

            override fun onSettings(settings: org.json.JSONObject) = ui {
                voiceEnabled = settings.optBoolean("voiceEnabled", voiceEnabled)
                videoEnabled = settings.optBoolean("videoEnabled", videoEnabled)
                frameIntervalMs = settings.optInt("frameIntervalMs", frameIntervalMs)
                ttsVoice = settings.optString("ttsVoice", ttsVoice)
                proactive = settings.optBoolean("proactive", proactive)
                val direct = if (settings.has("proactiveIntervalSec") && !settings.isNull("proactiveIntervalSec")) {
                    settings.optDouble("proactiveIntervalSec", Double.NaN)
                } else {
                    Double.NaN
                }
                val initiative = settings.optDouble("initiative", 0.35)
                proactiveIntervalSec = if (!direct.isNaN() && direct > 0) {
                    Math.round(direct).toInt()
                } else {
                    Math.max(3, Math.round(60 - 45 * initiative).toInt())
                }
                applySettings(fromRemote = true)
            }

            override fun onCatalog(personas: JSONArray, voices: JSONArray, activePersonaId: String) = ui {
                applyCatalog(personas, voices, activePersonaId)
            }

            override fun onCharacter(action: String) {
                ui { character.play(action) }
            }

            override fun onLog(line: String) = ui { append(line) }
        })

        setContentView(buildUi())
        camera = CameraCapture(this) { jpeg ->
            client.sendFrame(jpeg)
            framesSent += 1
            ui { frameStatus.text = "已发送 $framesSent 帧" }
        }.also { it.onError = { msg -> ui { append("相机：$msg") } } }
        restore()
    }

    private fun ui(block: () -> Unit) = runOnUiThread(block)

    private fun append(line: String) {
        logView.append(line + "\n")
        val scroll = logView.parent as? ScrollView
        scroll?.post { scroll.fullScroll(View.FOCUS_DOWN) }
    }

    private fun applyCatalog(personasJson: JSONArray, voicesJson: JSONArray, activeId: String) {
        val nextPersonas = ArrayList<NamedOption>()
        for (i in 0 until personasJson.length()) {
            val item = personasJson.optJSONObject(i) ?: continue
            val id = item.optString("id").trim()
            if (id.isEmpty()) continue
            nextPersonas.add(NamedOption(id, item.optString("name", id).ifBlank { id }))
        }
        val nextVoices = ArrayList<NamedOption>()
        for (i in 0 until voicesJson.length()) {
            val item = voicesJson.optJSONObject(i) ?: continue
            val id = item.optString("id").trim()
            if (id.isEmpty()) continue
            nextVoices.add(NamedOption(id, item.optString("label", id).ifBlank { id }))
        }
        val previousActive = activePersonaId
        personas = nextPersonas
        voices = nextVoices
        val requested = activeId.trim()
        activePersonaId = when {
            requested.isNotEmpty() && personas.any { it.id == requested } -> requested
            else -> personas.firstOrNull()?.id ?: requested
        }
        if (previousActive.isNotEmpty() && previousActive != activePersonaId) {
            val label = personas.firstOrNull { it.id == activePersonaId }?.label ?: activePersonaId
            append("当前人设：$label")
        }
        updateProfileButtons()
    }

    private fun updateProfileButtons() {
        if (::personaButton.isInitialized) {
            val activeName = personas.firstOrNull { it.id == activePersonaId }?.label
                ?: activePersonaId.ifBlank { "—" }
            personaButton.text = "人设：$activeName"
        }
    }

    private fun buildUi(): View {
        val root = FrameLayout(this).apply {
            setBackgroundColor(colorBg)
            fitsSystemWindows = true
        }

        val backgroundImage = ImageView(this).apply {
            setImageResource(R.drawable.plugin_icon)
            scaleType = ImageView.ScaleType.CENTER_CROP
            alpha = 0.90f
        }
        root.addView(backgroundImage, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        val scrim = View(this).apply {
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(
                    Color.parseColor("#A6070A12"),
                    Color.parseColor("#73070A12"),
                    Color.parseColor("#D9070A12"),
                ),
            )
        }
        root.addView(scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))

        // 固定舞台：人物和视频预览始终留在屏幕里，下面的控制区单独滚动。
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        root.addView(column, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        ))

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(10), dp(18), dp(6))
        }
        statusView = TextView(this).apply {
            text = "未连接"
            textSize = 12f
            setTextColor(colorAccent)
            typeface = Typeface.DEFAULT_BOLD
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            gravity = Gravity.END
        }
        header.addView(statusView, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ))
        column.addView(header)

        val screenHeightDp = (resources.displayMetrics.heightPixels / resources.displayMetrics.density).toInt()
        val maxStageDp = (screenHeightDp - 240).coerceAtLeast(210)
        val initialStageDp = prefs.stageHeightDp.coerceIn(210, maxStageDp)
        val initialVideoDp = prefs.videoWidthDp.coerceIn(72, 180)

        val stage = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(8), dp(8), dp(8))
            background = roundedDrawable(colorCard, colorCardStroke, 18)
        }
        character = CharacterAvatar(this)
        character.contentDescription = "人物形象，左右滑动切换表情"
        var swipeStartX = 0f
        var swipeStartY = 0f
        character.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    swipeStartX = event.rawX
                    swipeStartY = event.rawY
                    true
                }
                MotionEvent.ACTION_UP -> {
                    val dx = event.rawX - swipeStartX
                    val dy = event.rawY - swipeStartY
                    if (abs(dx) > dp(36) && abs(dx) > abs(dy)) {
                        cycleCharacterAction(if (dx < 0) 1 else -1)
                    }
                    true
                }
                else -> true
            }
        }
        stage.addView(character, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))

        val videoSide = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
        }
        val videoPanel = FrameLayout(this).apply {
            background = roundedDrawable(Color.parseColor("#B3000000"), colorCardStroke, 14)
            setPadding(dp(2), dp(2), dp(2), dp(2))
        }
        preview = TextureView(this).apply { visibility = View.GONE }
        videoPanel.addView(preview, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        ))
        previewPlaceholder = TextView(this).apply {
            text = "镜头关闭"
            textSize = 12f
            setTextColor(colorMuted)
            gravity = Gravity.CENTER
        }
        videoPanel.addView(previewPlaceholder, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        ))
        videoSide.addView(videoPanel, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1f,
        ))
        frameStatus = TextView(this).apply {
            text = "已发送 0 帧"
            textSize = 10f
            setTextColor(colorMuted)
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, 0)
        }
        videoSide.addView(frameStatus)

        val divider = FrameLayout(this).apply { isClickable = true }
        val dividerLine = View(this).apply {
            background = roundedDrawable(Color.parseColor("#667CC4FF"), Color.TRANSPARENT, 2)
        }
        divider.addView(dividerLine, FrameLayout.LayoutParams(dp(2), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER).apply {
            topMargin = dp(14)
            bottomMargin = dp(14)
        })
        var dragStartX = 0f
        var dragStartWidth = 0
        divider.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    dragStartX = event.rawX
                    dragStartWidth = videoSide.layoutParams.width
                    divider.alpha = 0.65f
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val innerWidth = (stage.width - stage.paddingLeft - stage.paddingRight).coerceAtLeast(dp(180))
                    val maxVideo = (innerWidth - dp(16) - dp(96)).coerceAtLeast(dp(72))
                    val newWidth = (dragStartWidth - (event.rawX - dragStartX).toInt()).coerceIn(dp(72), maxVideo)
                    val lp = videoSide.layoutParams
                    if (lp.width != newWidth) {
                        lp.width = newWidth
                        videoSide.layoutParams = lp
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    divider.alpha = 1f
                    prefs.videoWidthDp = pxToDp(videoSide.layoutParams.width)
                    true
                }
                else -> false
            }
        }
        stage.addView(divider, LinearLayout.LayoutParams(dp(16), ViewGroup.LayoutParams.MATCH_PARENT))
        stage.addView(videoSide, LinearLayout.LayoutParams(dp(initialVideoDp), ViewGroup.LayoutParams.MATCH_PARENT))

        column.addView(stage, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(initialStageDp),
        ).apply {
            leftMargin = dp(16)
            rightMargin = dp(16)
        })

        val resizeBar = FrameLayout(this).apply { isClickable = true }
        val resizeKnob = View(this).apply {
            background = roundedDrawable(Color.parseColor("#667CC4FF"), Color.TRANSPARENT, 2)
        }
        resizeBar.addView(resizeKnob, FrameLayout.LayoutParams(dp(52), dp(4), Gravity.CENTER))
        var resizeStartY = 0f
        var resizeStartHeight = 0
        resizeBar.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    resizeStartY = event.rawY
                    resizeStartHeight = stage.layoutParams.height
                    resizeBar.alpha = 0.65f
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val maxStage = (resources.displayMetrics.heightPixels - dp(240)).coerceAtLeast(dp(210))
                    val newHeight = (resizeStartHeight + (event.rawY - resizeStartY).toInt())
                        .coerceIn(dp(210), maxStage)
                    val lp = stage.layoutParams
                    if (lp.height != newHeight) {
                        lp.height = newHeight
                        stage.layoutParams = lp
                    }
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    resizeBar.alpha = 1f
                    prefs.stageHeightDp = pxToDp(stage.layoutParams.height)
                    true
                }
                else -> false
            }
        }
        column.addView(resizeBar, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(18),
        ).apply {
            leftMargin = dp(16)
            rightMargin = dp(16)
            bottomMargin = dp(4)
        })

        val scroll = ScrollView(this).apply {
            isFillViewport = true
            clipToPadding = false
        }
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(4), dp(16), dp(28))
        }
        scroll.addView(content, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ))
        column.addView(scroll, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            0,
            1f,
        ))

        val actionRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        for (action in CharacterAvatar.ACTIONS) {
            actionRow.addView(button(action.label) {
                character.play(action.id)
            }, LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply {
                rightMargin = dp(6)
            })
        }
        val actionScroll = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            addView(
                actionRow,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                ),
            )
        }
        // 连接
        val connectCard = card()
        connectCard.addView(sectionTitle("连接电脑"))
        hostInput = field("电脑地址，可填 https://xxx.ts.net", InputType.TYPE_CLASS_TEXT)
        portInput = field("端口（留空自动）", InputType.TYPE_CLASS_NUMBER)
        codeInput = field("6 位配对码", InputType.TYPE_CLASS_NUMBER)
        val addressWatcher = object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) {
                saveAddressDraft()
            }
        }
        hostInput.addTextChangedListener(addressWatcher)
        portInput.addTextChangedListener(addressWatcher)
        codeInput.gravity = Gravity.CENTER_HORIZONTAL
        codeInput.letterSpacing = 0.18f
        val hostRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        hostRow.addView(hostInput, weight(3f))
        hostRow.addView(portInput, weight(1f))
        connectCard.addView(hostRow, matchWidthWithTop(0))
        connectCard.addView(codeInput, matchWidthWithTop(dp(8)))
        val buttons = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        buttons.addView(button("配对") { pair() }, weight(1f))
        connectButton = button("连接") { toggleConnect() }
        buttons.addView(connectButton, weight(1f))
        connectCard.addView(buttons, matchWidthWithTop(dp(8)))
        content.addView(connectCard, cardParams())

        // 对话
        val talkCard = card()
        talkCard.addView(sectionTitle("对话"))
        textInput = field("说点什么…", InputType.TYPE_CLASS_TEXT)
        talkCard.addView(textInput, matchWidthWithTop(0))
        val talk = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        talk.addView(button("发送") {
            val text = textInput.text.toString().trim()
            if (text.isNotEmpty()) {
                append("我：$text")
                client.sendText(text)
                textInput.setText("")
            }
        }, weight(1f))
        micButton = button("开麦克风") { toggleMic() }
        talk.addView(micButton, weight(1f))
        talkCard.addView(talk, matchWidthWithTop(dp(8)))
        logView = TextView(this).apply {
            setTextColor(Color.parseColor("#D5E2F7"))
            textSize = 12.5f
            setPadding(dp(12), dp(12), dp(12), dp(12))
            setLineSpacing(dp(2).toFloat(), 1f)
        }
        val logScroll = ScrollView(this).apply {
            addView(logView)
            background = roundedDrawable(Color.parseColor("#CC090D17"), Color.parseColor("#26FFFFFF"), 14)
        }
        talkCard.addView(logScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(190)).apply {
            topMargin = dp(10)
        })
        content.addView(talkCard, cardParams())

        // 镜头
        val cameraCard = card()
        cameraCard.addView(sectionTitle("镜头"))
        val camRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        cameraButton = button("开镜头") { toggleCamera() }
        camRow.addView(cameraButton, weight(1f))
        camRow.addView(button("翻转镜头") { flipCamera() }, weight(1f))
        camRow.addView(button("单拍一张") {
            val cam = camera
            if (cam != null && cam.isRunning) {
                cam.grabNow()
                append("抓了一张，马上发给她")
            } else {
                append("先开镜头")
            }
        }, weight(1f))
        cameraCard.addView(camRow, matchWidthWithTop(0))
        content.addView(cameraCard, cardParams())

        // 人设与声音
        val controlCard = card()
        controlCard.addView(sectionTitle("人设与声音"))
        val profileRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        personaButton = button("人设：—") { choosePersona() }
        profileRow.addView(personaButton, weight(1f))
        soundButton = button("声音设置") { openSoundSettings() }
        profileRow.addView(soundButton, weight(1f))
        controlCard.addView(profileRow, matchWidthWithTop(0))
        val settingsRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        voiceSettingButton = button("语音 开") { toggleVoiceSetting() }
        videoSettingButton = button("画面 开") { toggleVideoSetting() }
        rateButton = button("帧率 1.5s") { editFrameRate() }
        settingsRow.addView(voiceSettingButton, weight(1f))
        settingsRow.addView(videoSettingButton, weight(1f))
        settingsRow.addView(rateButton, weight(1f))
        controlCard.addView(settingsRow, matchWidthWithTop(dp(8)))
        controlCard.addView(sectionTitle("她的表情"), matchWidthWithTop(dp(10)))
        controlCard.addView(actionScroll, matchWidthWithTop(dp(2)))
        controlCard.addView(TextView(this).apply {
            text = "左右滑动人物预览表情；拖动分隔条或底部横条可调整大小"
            textSize = 11f
            setTextColor(colorMuted)
            setPadding(0, dp(4), 0, 0)
        }, matchWidthWithTop(0))
        content.addView(controlCard, cardParams())

        return root
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun pxToDp(value: Int): Int = (value / resources.displayMetrics.density).toInt()

    private fun roundedDrawable(fill: Int, stroke: Int, radiusDp: Int): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(radiusDp).toFloat()
            setColor(fill)
            setStroke(dp(1), stroke)
        }

    private fun statefulDrawable(normalFill: Int, pressedFill: Int, stroke: Int, radiusDp: Int): StateListDrawable =
        StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_pressed), roundedDrawable(pressedFill, stroke, radiusDp))
            addState(intArrayOf(), roundedDrawable(normalFill, stroke, radiusDp))
        }

    private fun card(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(14), dp(14), dp(14), dp(14))
        background = roundedDrawable(colorCard, colorCardStroke, 18)
    }

    private fun cardParams() = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
    ).apply {
        bottomMargin = dp(12)
    }

    private fun sectionTitle(text: String): TextView = TextView(this).apply {
        this.text = text
        textSize = 12f
        setTextColor(Color.parseColor("#9DB9E8"))
        letterSpacing = 0.08f
        setPadding(0, 0, 0, dp(6))
    }

    private fun field(hint: String, inputType: Int): EditText = EditText(this).apply {
        this.hint = hint
        this.inputType = inputType
        setTextColor(colorText)
        setHintTextColor(Color.parseColor("#7E8AA3"))
        textSize = 15f
        setPadding(dp(14), dp(12), dp(14), dp(12))
        background = statefulDrawable(colorField, Color.parseColor("#332B3B55"), colorFieldStroke, 12)
    }

    private fun button(label: String, action: () -> Unit): Button = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 13.5f
        setTextColor(colorText)
        gravity = Gravity.CENTER
        minimumWidth = 0
        minimumHeight = 0
        setPadding(dp(8), dp(10), dp(8), dp(10))
        background = statefulDrawable(colorButton, colorButtonPressed, colorButtonStroke, 12)
        setOnClickListener { action() }
    }

    private fun matchWidthWithTop(top: Int) = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
    ).apply {
        topMargin = top
    }

    private fun weight(value: Float) = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, value).apply {
        rightMargin = dp(6)
    }

    private fun choosePersona() {
        if (!client.isConnected) {
            toast("先连接")
            return
        }
        if (personas.isEmpty()) {
            toast("先连接，读取人设列表")
            return
        }
        val labels = personas.map { persona ->
            if (persona.id == activePersonaId) "✓ ${persona.label}" else persona.label
        }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle("切换人设")
            .setItems(labels) { _, which ->
                val chosen = personas[which]
                if (chosen.id != activePersonaId) {
                    client.selectPersona(chosen.id)
                    append("正在切换到人设：${chosen.label}")
                }
            }
            .setNegativeButton("取消", null)
            .show()
    }

    private fun openSoundSettings() {
        if (!client.isConnected) {
            toast("先连接")
            return
        }
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), 0)
        }
        val voiceCheck = CheckBox(this).apply {
            text = "她说话"
            isChecked = voiceEnabled
        }
        box.addView(voiceCheck)
        box.addView(TextView(this).apply {
            text = "音色"
            textSize = 12f
            setTextColor(Color.parseColor("#8A90A0"))
            setPadding(0, dp(10), 0, dp(2))
        })
        val voiceOptions = if (voices.isNotEmpty()) {
            voices
        } else {
            listOf(NamedOption(ttsVoice, ttsVoice.ifBlank { "默认" }))
        }
        val voiceAdapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, voiceOptions.map { it.label })
        voiceAdapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        val voiceSpinner = Spinner(this).apply {
            adapter = voiceAdapter
            setSelection(voiceOptions.indexOfFirst { it.id == ttsVoice }.coerceAtLeast(0), false)
        }
        box.addView(voiceSpinner)
        val proactiveCheck = CheckBox(this).apply {
            text = "看画面时会主动开口"
            isChecked = proactive
        }
        box.addView(proactiveCheck)
        box.addView(TextView(this).apply {
            text = "主动开口间隔（秒，3–3600）"
            textSize = 12f
            setTextColor(Color.parseColor("#8A90A0"))
            setPadding(0, dp(10), 0, dp(2))
        })
        val intervalInput = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            setText(proactiveIntervalSec.toString())
            setTextColor(Color.parseColor("#E8EAF0"))
            setHintTextColor(Color.parseColor("#5C6274"))
        }
        box.addView(intervalInput)

        val dialog = AlertDialog.Builder(this)
            .setTitle("声音设置")
            .setView(box)
            .setPositiveButton("保存", null)
            .setNegativeButton("取消", null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val seconds = intervalInput.text.toString().trim().toIntOrNull()
                if (seconds == null || seconds < 3 || seconds > 3600) {
                    toast("主动开口间隔要填 3–3600 秒")
                    return@setOnClickListener
                }
                val selected = voiceOptions.getOrNull(voiceSpinner.selectedItemPosition)
                val patch = JSONObject()
                    .put("voiceEnabled", voiceCheck.isChecked)
                    .put("proactive", proactiveCheck.isChecked)
                    .put("proactiveIntervalSec", seconds)
                if (selected != null && selected.id.isNotEmpty()) patch.put("ttsVoice", selected.id)
                client.sendSettings(patch)
                voiceEnabled = voiceCheck.isChecked
                proactive = proactiveCheck.isChecked
                proactiveIntervalSec = seconds
                if (selected != null && selected.id.isNotEmpty()) ttsVoice = selected.id
                applySettings(fromRemote = false)
                append("声音设置已发送")
                dialog.dismiss()
            }
        }
        dialog.show()
    }

    private fun restore() {
        hostInput.setText(prefs.host)
        portInput.setText(prefs.port.toString())
        if (prefs.token.isNotEmpty() && prefs.host.isNotEmpty()) {
            append("已保存配对，正在重连…")
            connect()
        }
    }

    override fun onPause() {
        super.onPause()
        if (::prefs.isInitialized && ::hostInput.isInitialized && ::portInput.isInitialized) {
            saveAddressDraft()
        }
    }

    private fun saveAddressDraft() {
        if (!::prefs.isInitialized || !::hostInput.isInitialized || !::portInput.isInitialized) return
        val host = hostInput.text.toString().trim()
        if (host.isNotEmpty()) prefs.host = host
        val typedPort = portInput.text.toString().trim().toIntOrNull()
        prefs.port = if (typedPort != null && typedPort > 0) typedPort else 8787
    }

    private data class Target(val host: String, val port: Int, val secure: Boolean)

    /**
     * 支持三种写法：
     *   192.168.1.5            → http，8787
     *   https://xxx.ts.net     → https/wss，443（Tailscale serve 的地址）
     *   wss://host:8443        → 显式端口
     */
    private fun parseTarget(): Target {
        var raw = hostInput.text.toString().trim()
        var secure = false
        val scheme = Regex("^(wss?|https?)://", RegexOption.IGNORE_CASE).find(raw)
        if (scheme != null) {
            val name = scheme.groupValues[1].lowercase()
            secure = name == "wss" || name == "https"
            raw = raw.substring(scheme.range.last + 1)
        }
        raw = raw.trimEnd('/')
        val slash = raw.indexOf('/')
        if (slash >= 0) raw = raw.substring(0, slash)

        var host = raw
        var portFromHost: Int? = null
        val colon = raw.lastIndexOf(':')
        if (colon > 0 && raw.indexOf(':') == colon) {
            host = raw.substring(0, colon)
            portFromHost = raw.substring(colon + 1).toIntOrNull()
        }

        val typed = portInput.text.toString().trim().toIntOrNull()
        val isTsNet = host.trim().endsWith(".ts.net", ignoreCase = true)
        // 只填 xxx.ts.net（不带 scheme）时默认走 Tailscale Serve 的 HTTPS/443
        if (scheme == null && isTsNet) secure = true
        val port = when {
            // 显式写了 :8787 的 https/wss 地址也纠正到 443，否则会拿 TLS 去敲明文端口
            portFromHost != null && !(secure && isTsNet && portFromHost == 8787) -> portFromHost
            secure && typed == 8787 -> 443   // 端口框还是默认值，走 https 就用 443
            typed == null || typed <= 0 -> if (secure) 443 else 8787
            else -> typed
        }
        return Target(host.trim(), port, secure)
    }

    private fun pair() {
        val code = codeInput.text.toString().trim()
        val target = parseTarget()
        if (target.host.isEmpty() || code.length != 6) {
            toast("先填地址和 6 位配对码")
            return
        }
        append("配对目标：${if (target.secure) "https" else "http"}://${target.host}:${target.port}")
        prefs.host = hostInput.text.toString().trim()
        prefs.port = target.port
        Pairing.pair(target.host, target.port, code, android.os.Build.MODEL, target.secure) { result ->
            ui {
                if (result.ok && result.token != null) {
                    prefs.token = result.token
                    append("配对成功")
                    connect()
                } else {
                    append("配对失败：" + (result.message ?: "未知错误"))
                }
            }
        }
    }

    private fun toggleConnect() {
        if (client.isConnected) {
            client.disconnect()
            statusView.text = "未连接"
            connectButton.text = "连接"
        } else {
            connect()
        }
    }

    private fun connect() {
        if (prefs.token.isEmpty()) {
            toast("先配对")
            return
        }
        val target = parseTarget()
        if (target.host.isEmpty()) {
            toast("先填地址")
            return
        }
        prefs.host = hostInput.text.toString().trim()
        prefs.port = target.port
        client.connect(target.host, target.port, prefs.token, target.secure)
        connectButton.text = "断开"
    }

    private fun toggleMic() {
        if (capture.isRunning) {
            capture.stop()
            micButton.text = "开麦克风"
            return
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_MIC)
            return
        }
        if (capture.start()) {
            micButton.text = "关麦克风"
            append("麦克风已开，说话会发给她")
        } else {
            append("麦克风打不开")
        }
    }

    private fun toggleCamera() {
        val cam = camera ?: return
        if (cam.isRunning) {
            cam.stop()
            cameraButton.text = "开镜头"
            setPreviewVisible(false)
            return
        }
        if (!videoEnabled) {
            append("画面在设置里关着，先打开")
            return
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.CAMERA), REQUEST_CAMERA)
            return
        }
        cam.intervalMs = frameIntervalMs.toLong()
        setPreviewVisible(true)
        startCameraWhenPreviewReady(cam)
    }

    private fun setPreviewVisible(visible: Boolean) {
        preview.visibility = if (visible) View.VISIBLE else View.GONE
        if (::previewPlaceholder.isInitialized) {
            previewPlaceholder.visibility = if (visible) View.GONE else View.VISIBLE
        }
    }

    private fun cycleCharacterAction(step: Int) {
        val actions = CharacterAvatar.ACTIONS
        val current = actions.indexOfFirst { it.id == character.currentActionId() }
            .let { if (it < 0) 0 else it }
        val next = (current + step + actions.size) % actions.size
        character.play(actions[next].id)
    }

    /** 前后摄像头切换：开着镜头就立刻重启到另一颗，关着时就只改变下次开镜头使用的摄像头。 */
    private fun flipCamera() {
        val cam = camera ?: return
        if (!cam.switchLens()) {
            append("没有找到另一个摄像头，无法翻转")
            return
        }
        val label = if (cam.lens == CameraCapture.Lens.FRONT) "前置" else "后置"
        append("镜头已切换到${label}摄像头")
        if (cam.isRunning) {
            cam.stop()
            startCameraWhenPreviewReady(cam)
        }
    }

    /**
     * TextureView 的 Surface 是异步创建的。visibility 刚切成 VISIBLE 时 isAvailable
     * 往往还是 false；如果这时开相机会话，预览 Surface 不会被加进去——相机在抓帧
     * （帧数继续涨），但屏幕一直是黑的。等 onSurfaceTextureAvailable 再启动。
     */
    private fun startCameraWhenPreviewReady(cam: CameraCapture) {
        framesSent = 0
        frameStatus.text = "已发送 0 帧"
        if (preview.isAvailable) {
            if (cam.start(preview)) {
                cameraButton.text = "关镜头"
                append("镜头已开，每 ${cam.intervalMs / 1000.0} 秒发一帧给她")
            } else {
                setPreviewVisible(false)
            }
            return
        }

        preview.surfaceTextureListener = object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
                preview.surfaceTextureListener = null
                if (cam.start(preview)) {
                    cameraButton.text = "关镜头"
                    append("镜头已开，每 ${cam.intervalMs / 1000.0} 秒发一帧给她")
                } else {
                    setPreviewVisible(false)
                }
            }

            override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {}

            override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean = true

            override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        val granted = grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED
        when (requestCode) {
            REQUEST_MIC -> if (granted) toggleMic() else append("没有麦克风权限")
            REQUEST_CAMERA -> if (granted) toggleCamera() else append("没有相机权限")
        }
    }

    override fun onDestroy() {
        camera?.stop()
        capture.stop()
        player.stop()
        client.disconnect()
        super.onDestroy()
    }

    /**
     * 本地打断：她正在放音时，麦克风连续几帧能量够高就当你开口了——
     * 立刻清掉播放缓冲，并告诉服务端别再发。
     */
    private fun watchBargeIn(pcm: ShortArray, length: Int) {
        if (!bargeInArmed || !player.isStarted) {
            micHits = 0
            return
        }
        var sum = 0.0
        for (i in 0 until length) {
            val v = pcm[i] / 32768.0
            sum += v * v
        }
        val rms = if (length > 0) Math.sqrt(sum / length) else 0.0
        micHits = if (rms >= 0.012) micHits + 1 else 0
        if (micHits >= 4) {
            micHits = 0
            bargeInArmed = false
            player.flush()
            client.sendStop()
            ui { append("（你开口了，她停下）") }
        }
    }

    // ---- 设置：语音 / 画面 / 帧率 ----

    private fun toggleVoiceSetting() {
        voiceEnabled = !voiceEnabled
        client.sendSettings(org.json.JSONObject().put("voiceEnabled", voiceEnabled))
        applySettings(fromRemote = false)
    }

    private fun toggleVideoSetting() {
        videoEnabled = !videoEnabled
        client.sendSettings(org.json.JSONObject().put("videoEnabled", videoEnabled))
        applySettings(fromRemote = false)
    }

    private fun cycleFrameRate() {
        val presets = listOf(500, 1000, 1500, 3000, 6000)
        val next = presets[(presets.indexOf(frameIntervalMs).takeIf { it >= 0 }?.plus(1) ?: 0) % presets.size]
        frameIntervalMs = next
        client.sendSettings(org.json.JSONObject().put("frameIntervalMs", next))
        applySettings(fromRemote = false)
    }

    /** 手填取帧间隔：0.5–30 秒。 */
    private fun editFrameRate() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_DECIMAL
            setText(String.format("%.1f", frameIntervalMs / 1000.0))
            setSelectAllOnFocus(true)
        }
        AlertDialog.Builder(this)
            .setTitle("取帧间隔（秒）")
            .setMessage("0.5 – 30 秒。越短越费电，也越费流量。")
            .setView(input)
            .setPositiveButton("确定") { _, _ ->
                val seconds = input.text.toString().toDoubleOrNull()
                if (seconds == null || seconds <= 0) {
                    append("帧率要填个正数")
                    return@setPositiveButton
                }
                frameIntervalMs = (seconds * 1000).toInt().coerceIn(500, 30000)
                client.sendSettings(org.json.JSONObject().put("frameIntervalMs", frameIntervalMs))
                applySettings(fromRemote = false)
            }
            .setNegativeButton("取消", null)
            .show()
    }

    /** 把设置落到界面和硬件上（远端推来的和自己改的都走这里）。 */
    private fun applySettings(fromRemote: Boolean) {
        voiceSettingButton.text = if (voiceEnabled) "语音 开" else "语音 关"
        videoSettingButton.text = if (videoEnabled) "画面 开" else "画面 关"
        rateButton.text = String.format("帧率 %.1fs", frameIntervalMs / 1000.0)

        if (!voiceEnabled && capture.isRunning) {
            capture.stop()
            micButton.text = "开麦克风"
        }
        if (!videoEnabled) {
            camera?.stop()
            setPreviewVisible(false)
            cameraButton.text = "开镜头"
        } else {
            camera?.intervalMs = frameIntervalMs.toLong()
        }
        if (fromRemote) append("设置已同步")
    }

    private fun toast(message: String) = Toast.makeText(this, message, Toast.LENGTH_SHORT).show()

    companion object {
        private const val REQUEST_MIC = 41
        private const val REQUEST_CAMERA = 42
    }
}
