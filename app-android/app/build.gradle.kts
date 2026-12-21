plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "dev.eyes.app"
    compileSdk = 34
    // APK 文件名使用新的项目名，避免继续产出 app-debug.apk。
    setProperty("archivesBaseName", "dsh-bring-her-eyes-along-android")

    defaultConfig {
        applicationId = "dev.eyes.app"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

// 故意不加任何第三方依赖：不需要 OkHttp、不需要 Compose、不需要 AndroidX。
// WebSocket、音频采集与播放都用平台 API 自己写，减少第一次编译时的坑。
dependencies {}
