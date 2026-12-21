plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Número da versão: o GitHub passa o número da montagem (VERSAO). Cada APK novo instala por cima do anterior.
val versao = (System.getenv("VERSAO") ?: "1").toInt()
// Chave de assinatura fixa, guardada como segredo no GitHub. Sem ela o APK sai com uma chave temporária,
// que não instala por cima de uma versão assinada com a chave fixa.
val chave = System.getenv("NOTAS_KEYSTORE")?.let { file(it) }?.takeIf { it.exists() }

android {
    namespace = "io.github.airtonfa.notas"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.airtonfa.notas"
        minSdk = 29
        targetSdk = 35
        versionCode = versao
        versionName = "1.0.$versao"
    }

    signingConfigs {
        if (chave != null) {
            create("notas") {
                storeFile = chave
                storeType = "PKCS12"
                storePassword = System.getenv("NOTAS_KEYSTORE_PASS")
                keyAlias = "notas"
                keyPassword = System.getenv("NOTAS_KEYSTORE_PASS")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (chave != null) signingConfigs.getByName("notas") else signingConfigs.getByName("debug")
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

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.google.android.gms:play-services-auth:21.3.0")
}
