import java.util.Properties

plugins {
    id("com.android.application")
}

val keystoreProps = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

android {
    namespace = "com.forge.receiver"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.forge.receiver"
        minSdk = 26
        targetSdk = 35
        versionCode = 12
        versionName = "0.6.1"
    }

    signingConfigs {
        create("release") {
            if (keystoreProps.containsKey("storeFile")) {
                storeFile = rootProject.file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    // One small APK per CPU family plus a universal fallback.
    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a", "armeabi-v7a")
            isUniversalApk = true
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // Moonlight's code uses newer Java features on old phones and needs this switched on in the app too.
        isCoreLibraryDesugaringEnabled = true
    }

    packaging {
        resources.excludes += setOf(
            "META-INF/versions/**", "META-INF/*.kotlin_module", "META-INF/DEPENDENCIES",
            "META-INF/LICENSE*", "META-INF/NOTICE*", "META-INF/AL2.0", "META-INF/LGPL2.1",
            "DebugProbesKt.bin", "kotlin/**", "**/*.kotlin_builtins",
            "org/bouncycastle/**/*.properties", "org/bouncycastle/**/*.bin", "org/bouncycastle/**/*.txt"
        )
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            if (keystoreProps.containsKey("storeFile")) signingConfig = signingConfigs.getByName("release")
        }
        debug { applicationIdSuffix = ".debug" }
    }

    lint { abortOnError = false }
}

dependencies {
    // The player: Moonlight, built into FORGE (GPL-3.0, private use only). See moonlight/SOURCE.txt.
    implementation(project(":moonlight"))
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.5")
    // Video, sound and input travel over the WebView's own WebRTC engine, so no WebRTC library is bundled.
    // OkHttp carries only the authenticated signaling messages.
    implementation("com.squareup.okhttp3:okhttp:5.5.0")
    // Ed25519 is used by the desktop protocol; Bouncy Castle supplies it on Android API 26+.
    implementation("org.bouncycastle:bcprov-jdk18on:1.80")
    // QR decoding only (core, no Android UI wrapper); frames come from Camera2.
    implementation("com.google.zxing:core:3.5.3")
}

