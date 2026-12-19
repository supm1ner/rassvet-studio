# Upstream transport diagnostics must never enter Android Log.
# R8 also needs known return values when a Kotlin branch uses a log return value.
-assumenosideeffects class android.util.Log {
    public static boolean isLoggable(...) return false;
    public static int *(...) return 0;
    public static java.lang.String getStackTraceString(...) return null;
}
