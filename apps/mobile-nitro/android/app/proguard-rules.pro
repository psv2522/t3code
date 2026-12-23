# Nitro hybrids, views and JNI bridges (GhosttyBridge, T3HighlightsNative, nitrogen specs) are
# created and called from C++ by class and member name.
-keep class com.margelo.** { *; }
-keep interface com.margelo.** { *; }
-keepclasseswithmembernames,includedescriptorclasses class * { native <methods>; }
-keep class com.t3tools.nitrotrial.** { *; }
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
-keep class com.clerk.api.network.model.** { *; }
-keep class * extends com.google.firebase.messaging.FirebaseMessagingService { <init>(); }
-keep class * extends androidx.work.InputMerger { <init>(); }

-dontwarn kotlin.MustUseReturnValues
-dontwarn io.ktor.**
-dontwarn org.slf4j.**
