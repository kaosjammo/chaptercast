plugins {
    id("com.android.application") version "9.2.1"
    id("org.jetbrains.kotlin.plugin.compose") version "2.4.10"
}

val origin = providers.gradleProperty("chaptercastServer").orElse("").get().trimEnd('/')
require(origin.isEmpty() || Regex("""https://[a-zA-Z0-9.-]+\.ts\.net(:[0-9]{1,5})?""").matches(origin))
val keyPath = providers.environmentVariable("CHAPTERCAST_KEYSTORE").orNull
android {
    namespace = "au.com.chaptercast"
    compileSdk = 36
    defaultConfig {
        applicationId = "au.com.chaptercast"
        minSdk = 26
        targetSdk = 36
        versionCode = 3
        versionName = "1.2"
        buildConfigField("String", "SERVER", "\"$origin\"")
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    if (keyPath != null) {
        signingConfigs.create("personal") {
            storeFile = file(keyPath)
            storePassword = providers.environmentVariable("CHAPTERCAST_KEY_PASSWORD").get()
            keyAlias = "chaptercast"
            keyPassword = storePassword
        }
        buildTypes.getByName("release").signingConfig = signingConfigs.getByName("personal")
    }
    buildTypes.getByName("debug").applicationIdSuffix = ".debug"
    if (providers.gradleProperty("compactDebug").isPresent) {
        buildTypes.getByName("debug") {
            isDebuggable = false
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }
    buildTypes.getByName("release") {
        isMinifyEnabled = true
        isShrinkResources = true
        proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.06.00"))
    implementation("androidx.activity:activity-compose:1.9.2")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended:1.7.8")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("androidx.media3:media3-exoplayer:1.8.0")
    implementation("androidx.media3:media3-session:1.8.0")
    testImplementation("junit:junit:4.13.2")
}
