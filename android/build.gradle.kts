plugins {
    // Same Android Gradle plugin as Moonlight. It compiles Kotlin by itself, so there is no separate Kotlin plugin line.
    id("com.android.application") version "9.4.0" apply false
    id("com.android.library") version "9.4.0" apply false
}
