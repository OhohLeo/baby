#!/usr/bin/env bash
set -e

# Builds a release APK for E2E testing.
#
# The release variant embeds the JS bundle into the APK, so it runs standalone
# under Maestro with no dev server. The release build type is signed with the
# debug keystore (see android/app/build.gradle), so the APK installs without
# any extra signing setup.

echo "🔨 Building Android Release APK (self-contained, JS bundle embedded)..."

cd ui/android

./gradlew assembleRelease

APK_PATH="app/build/outputs/apk/release/app-release.apk"

if [ ! -f "$APK_PATH" ]; then
    echo "❌ Build failed - APK not found at $APK_PATH"
    exit 1
fi

echo "✅ Build successful!"
echo "📱 APK location: ui/android/$APK_PATH"

if adb devices | grep -q "device$"; then
    echo "📦 Installing on connected device..."
    adb install -r "$APK_PATH"
    echo "✅ Installed com.anonymous.ui"
else
    echo "ℹ️  No device connected. To install later: adb install -r ui/android/$APK_PATH"
fi
