#!/usr/bin/env bash
#
# Build the Android release APK for the Expo app.
#
# The release variant embeds the JS bundle into the APK, so it runs standalone
# under Maestro with no dev server. The release build type is signed with the
# debug keystore (see android/app/build.gradle), so the APK installs without
# any extra signing setup.
#
# Default behavior is build-only: the APK is left on disk. Pass --deploy to
# also `adb install` it onto a connected device (silently skipped if no device
# is present). --no-install is accepted as a deprecated no-op for backward
# compatibility with older docs.
#
# Usage:
#   ./build.sh                 # build APK only (no install)
#   ./build.sh --deploy        # build APK + adb install if a device is connected
#   ./build.sh --no-install    # DEPRECATED no-op (kept for back-compat)
#
# Run from the repo root as `./build.sh ui`, or directly from ui/ as `./build.sh`.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY=0
for arg in "$@"; do
    case "$arg" in
        --deploy)    DEPLOY=1 ;;
        --no-install) ;; # deprecated no-op
        -h|--help)
            sed -n '3,17p' "$0" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *) echo "Unknown option: $arg" >&2; exit 1 ;;
    esac
done

info()    { echo -e "\033[1;34m[INFO]\033[0m $*"; }
success() { echo -e "\033[1;32m[PASS]\033[0m $*"; }
error()   { echo -e "\033[1;31m[FAIL]\033[0m $*" >&2; }

# Ensure JS dependencies are installed before invoking the Gradle build.
# settings.gradle runs `node --print "require.resolve('react-native/package.json', ...)"`
# from rootDir (ui/android), which fails with a non-zero exit if ui/node_modules is absent.
if [ ! -d "$SCRIPT_DIR/node_modules/react-native" ]; then
    info "node_modules missing — installing JS dependencies..."
    if [ -f "$SCRIPT_DIR/yarn.lock" ]; then
        (cd "$SCRIPT_DIR" && yarn install --frozen-lockfile)
    else
        info "yarn.lock not found — running plain 'yarn install' (lockfile will be created)."
        (cd "$SCRIPT_DIR" && yarn install)
    fi
fi

# Gradle uses $JAVA_HOME (or `java` on PATH) as the default toolchain. On hosts
# where only a JRE is installed for the system default Java (e.g. openjdk-25-jre
# without the matching -jdk), Gradle fails with
#   "Toolchain installation ... does not provide the required capabilities: [JAVA_COMPILER]"
# Pin JAVA_HOME to a JDK that actually ships javac.
if [ -z "${JAVA_HOME:-}" ] || [ ! -x "$JAVA_HOME/bin/javac" ]; then
    for candidate in \
        "/usr/lib/jvm/java-21-openjdk-amd64" \
        "/usr/lib/jvm/java-17-openjdk-amd64" \
        "/usr/lib/jvm/default-java"; do
        if [ -x "$candidate/bin/javac" ]; then
            export JAVA_HOME="$candidate"
            info "JAVA_HOME set to $JAVA_HOME"
            break
        fi
    done
fi

info "Building Android Release APK (self-contained, JS bundle embedded)..."
cd "$SCRIPT_DIR/android"
./gradlew assembleRelease

APK_PATH="app/build/outputs/apk/release/app-release.apk"
if [ ! -f "$APK_PATH" ]; then
    error "Build failed - APK not found at $APK_PATH"
    exit 1
fi

success "Build successful!"
echo "📱 APK location: ui/android/$APK_PATH"

if [[ "$DEPLOY" -eq 1 ]]; then
    if adb devices 2>/dev/null | grep -q "device$"; then
        info "Installing on connected device..."
        adb install -r "$APK_PATH"
        success "Installed com.anonymous.ui"
    else
        info "No Android device connected; APK left at ui/android/$APK_PATH"
    fi
else
    info "Skipping install (no --deploy). APK at ui/android/$APK_PATH"
fi