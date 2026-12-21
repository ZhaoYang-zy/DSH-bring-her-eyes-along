package dev.eyes.app

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/**
 * 人物形象：多张 2D 表情图 + 动作动画 + 小图标和文字标签。
 * 模型通过 [表情:开心] 标签触发，App 也可以直接调用 play("happy")。
 */
class CharacterAvatar(context: Context) : FrameLayout(context) {

    data class Action(
        val id: String,
        val label: String,
        val icon: String,
        val drawable: Int,
        val accent: Int,
        val scale: Float = 0.02f,
        val translateY: Float = 0f,
        val translateX: Float = 0f,
        val rotation: Float = 0f,
        val durationMs: Long = 1800,
        val bounce: Boolean = false,
    )

    private val image = ImageView(context)
    private val iconView = TextView(context)
    private val labelView = TextView(context)
    private var animation: ValueAnimator? = null
    private var current: Action = ACTIONS.first()

    init {
        clipChildren = false
        setPadding(dp(4), dp(4), dp(4), dp(4))

        image.setImageResource(R.drawable.character_idle)
        image.scaleType = ImageView.ScaleType.FIT_CENTER
        image.adjustViewBounds = true
        addView(image, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        ))

        iconView.apply {
            gravity = Gravity.CENTER
            textSize = 32f
            typeface = Typeface.DEFAULT_BOLD
            setShadowLayer(dpf(8), 0f, dpf(2), Color.parseColor("#99000000"))
            alpha = 0f
        }
        addView(iconView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.TOP or Gravity.END,
        ).apply {
            topMargin = dp(10)
            rightMargin = dp(10)
        })

        labelView.apply {
            gravity = Gravity.CENTER
            textSize = 12f
            setTextColor(Color.WHITE)
            setPadding(dp(10), dp(4), dp(10), dp(4))
            alpha = 0.92f
        }
        addView(labelView, FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL,
        ).apply {
            bottomMargin = dp(4)
        })

        applyVisuals(current)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        startAnimation(current)
    }

    override fun onDetachedFromWindow() {
        stopAnimation()
        super.onDetachedFromWindow()
    }

    fun play(actionId: String) {
        val action = resolve(actionId)
        current = action
        applyVisuals(action)
        if (isAttachedToWindow) startAnimation(action)
    }

    fun currentActionId(): String = current.id

    private fun applyVisuals(action: Action) {
        image.setImageResource(action.drawable)
        iconView.text = action.icon
        iconView.setTextColor(action.accent)
        labelView.text = action.label
        labelView.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dpf(12)
            setColor(Color.parseColor("#CC0B101A"))
            setStroke(dp(1), action.accent)
        }
        image.translationX = 0f
        image.translationY = 0f
        image.rotation = 0f
        image.scaleX = 1f
        image.scaleY = 1f
    }

    private fun startAnimation(action: Action) {
        stopAnimation()
        iconView.alpha = if (action.icon.isBlank()) 0f else 0.65f
        val animator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = action.durationMs
            repeatCount = ValueAnimator.INFINITE
            interpolator = LinearInterpolator()
            addUpdateListener { valueAnimator ->
                val phase = (valueAnimator.animatedValue as Float) * (2.0 * PI).toFloat()
                val wave = sin(phase)
                val motion = if (action.bounce) abs(wave) else wave
                image.translationY = dpf(action.translateY) * motion
                image.translationX = dpf(action.translateX) * wave
                image.rotation = action.rotation * motion
                val scale = 1f + action.scale * motion
                image.scaleX = scale
                image.scaleY = scale
                val energy = abs(wave)
                if (action.icon.isNotBlank()) {
                    iconView.alpha = 0.55f + 0.45f * energy
                    iconView.scaleX = 0.86f + 0.20f * energy
                    iconView.scaleY = 0.86f + 0.20f * energy
                }
            }
        }
        animation = animator
        animator.start()
    }

    private fun stopAnimation() {
        animation?.cancel()
        animation = null
        image.translationX = 0f
        image.translationY = 0f
        image.rotation = 0f
        image.scaleX = 1f
        image.scaleY = 1f
    }

    private fun resolve(actionId: String): Action {
        val key = actionId.trim()
        return ACTIONS.firstOrNull { it.id == key || it.label == key } ?: ACTIONS.first()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun dpf(value: Int): Float = value * resources.displayMetrics.density

    private fun dpf(value: Float): Float = value * resources.displayMetrics.density

    companion object {
        val ACTIONS: List<Action> = listOf(
            Action("idle", "平静", "", R.drawable.character_idle, Color.parseColor("#7CC4FF"), scale = 0.016f, translateY = 4f, durationMs = 2200),
            Action("happy", "开心", "♪", R.drawable.character_happy, Color.parseColor("#FFD68A"), scale = 0.05f, translateY = -10f, rotation = 1.5f, durationMs = 760, bounce = true),
            Action("shy", "害羞", "❤", R.drawable.character_shy, Color.parseColor("#FF9FC2"), scale = 0.018f, translateY = 2f, rotation = 3f, durationMs = 1500),
            Action("love", "喜欢", "❤", R.drawable.character_love, Color.parseColor("#FF9FC2"), scale = 0.04f, translateY = -3f, rotation = 2f, durationMs = 1100, bounce = true),
            Action("scared", "害怕", "！", R.drawable.character_scared, Color.parseColor("#A9C7FF"), scale = 0.02f, translateX = 2f, rotation = 2f, durationMs = 240),
            Action("angry", "生气", "！", R.drawable.character_angry, Color.parseColor("#FF8A8A"), scale = 0.025f, translateX = 2f, rotation = 3f, durationMs = 220),
            Action("surprised", "惊喜", "！", R.drawable.character_surprised, Color.parseColor("#FFD68A"), scale = 0.08f, translateY = -6f, durationMs = 460, bounce = true),
            Action("expect", "期待", "♪", R.drawable.character_expect, Color.parseColor("#FFD68A"), scale = 0.025f, translateY = -2f, rotation = 2f, durationMs = 1600, bounce = true),
        )
    }
}
