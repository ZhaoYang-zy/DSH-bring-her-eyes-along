package dev.eyes.app

import android.content.Context

/** 记住上次连的地址和 token，配对一次就够了。 */
class Prefs(context: Context) {

    private val sp = context.applicationContext.getSharedPreferences("eyes", Context.MODE_PRIVATE)

    var host: String
        get() = sp.getString("host", "") ?: ""
        set(value) = sp.edit().putString("host", value).apply()

    var port: Int
        get() = sp.getInt("port", 8787)
        set(value) = sp.edit().putInt("port", value).apply()

    var token: String
        get() = sp.getString("token", "") ?: ""
        set(value) = sp.edit().putString("token", value).apply()

    var stageHeightDp: Int
        get() = sp.getInt("stageHeightDp", 300)
        set(value) = sp.edit().putInt("stageHeightDp", value).apply()

    var videoWidthDp: Int
        get() = sp.getInt("videoWidthDp", 112)
        set(value) = sp.edit().putInt("videoWidthDp", value).apply()
}
