# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Keep data classes for serialization
-keepclassmembers class com.vow.app.data.model.** {
    <fields>;
    <methods>;
}

# Keep Koin modules
-keep class com.vow.app.di.** { *; }

# Keep Room entities
-keep class com.vow.app.data.local.entity.** { *; }

# Keep Retrofit interfaces
-keep interface com.vow.app.data.api.** { *; }

# Keep ViewModels
-keep class com.vow.app.ui.viewmodel.** { *; }

# Keep Compose components
-keep class androidx.compose.** { *; }
-keep class androidx.lifecycle.** { *; }
-keep class androidx.navigation.** { *; }

# Keep OkHttp and Retrofit
-keep class okhttp3.** { *; }
-keep class retrofit2.** { *; }

# Keep Moshi
-keep class com.squareup.moshi.** { *; }

# Keep Coil
-keep class coil.** { *; }

# Keep Firebase
-keep class com.google.firebase.** { *; }

# Keep Google Play Services
-keep class com.google.android.gms.** { *; }