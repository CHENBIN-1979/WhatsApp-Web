#!/bin/bash
# build.sh — 一键构建 APK（debug 直装；release 待配签名后启用）
set -e
cd "$(dirname "$0")"
export ANDROID_HOME=/home/chenbin/Android
export ANDROID_SDK_ROOT=/home/chenbin/Android
~/gradle-8.10.2/bin/gradle --no-daemon assembleDebug
VERSION=$(sed -n "s/.*versionName '\([^']*\)'.*/\1/p" app/build.gradle | head -1)
[ -z "$VERSION" ] && VERSION=$(sed -n 's/.*versionName "\([^"]*\)".*/\1/p' app/build.gradle | head -1)
cp app/build/outputs/apk/debug/app-debug.apk "WhatsApp-Web-v${VERSION}-debug.apk"
cp app/build/outputs/apk/debug/app-debug.apk WhatsApp-Web-debug.apk
ls -la WhatsApp-Web*.apk
