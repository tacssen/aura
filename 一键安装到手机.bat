@echo off
chcp 65001 >nul
title Aura v1.1.2 一键安装/无缝覆盖升级工具
echo ============================================
echo    Aura v1.1.2 完整版一键覆盖升级助手
echo ============================================
echo.

set "ADB_EXE=D:\app\platform-tools\adb.exe"
set "APK_FILE=%~dp0releases\Aura-v1.1.2.apk"

if not exist "%ADB_EXE%" (
    echo [提示] 未找到 D:\app\platform-tools\adb.exe，请直接将 releases\Aura-v1.1.2.apk 发送至手机或平板点击更新。
    pause
    exit /b 1
)

if not exist "%APK_FILE%" (
    echo [错误] 未找到安装包：%APK_FILE%
    pause
    exit /b 1
)

echo 正在检测已连接的设备...
"%ADB_EXE%" devices
echo.
echo 正在执行无损覆盖升级 (-r 保留已有 API Key 与聊天记录)...
"%ADB_EXE%" install -r "%APK_FILE%"

if %errorlevel% equ 0 (
    echo.
    echo [成功] Aura v1.1.2 已无缝升级完成！原有的渠道、密钥与历史对话均已完整保留。
) else (
    echo.
    echo [提示] 未检测到开启「USB 调试」的设备，直接将 releases\Aura-v1.1.2.apk 发到你的平板/手机点击「更新」即可。
)
echo.
pause
