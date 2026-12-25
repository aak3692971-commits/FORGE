import org.gradle.api.initialization.resolve.RepositoriesMode

pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google(); mavenCentral()
        // Moonlight's controller helper library is published here.
        maven {
            url = uri("https://jitpack.io")
            content { includeGroupByRegex("com\\.github\\..*") }
        }
    }
}
rootProject.name = "FORGEReceiver"
include(":app")
include(":moonlight")
project(":moonlight").projectDir = file("moonlight/app")
