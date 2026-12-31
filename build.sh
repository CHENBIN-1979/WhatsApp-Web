#!/bin/bash
# build.sh — 一键构建 APK（debug 直装；release 待配签名后启用）
set -e
cd "$(dirname "$0")"
export ANDROID_HOME=/home/chenbin/Android
export ANDROID_SDK_ROOT=/home/chenbin/Android
~/gradle-8.10.2/bin/gradle --no-daemon assembleDebug
cp app/build/outputs/apk/debug/app-debug.apk wa-webview-translate-debug.apk
ls -la wa-webview-translate-debug.apk
