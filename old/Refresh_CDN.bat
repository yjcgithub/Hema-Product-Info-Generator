@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

echo 正在刷新阿里云 CDN 缓存...
:: 检查是否安装了 aliyun CLI
where aliyun >nul 2>&1
if %errorlevel% neq 0 (
    echo [警告] 未检测到阿里云 CLI，跳过 CDN 刷新步骤。
    goto :end
)

:: 调用阿里云 CLI 刷新缓存
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/codeplus/style.css" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/codeplus/app.js" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/codeplus/tm" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/codeplus/tm.html" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/code/style.css" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/code/app.js" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/code/tm" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/code/tm.html" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/simple/style.css" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/simple/app.js" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/simple/tm" --ObjectType "File"
aliyun cdn RefreshObjectCaches --ObjectPath "https://zh.yjmc.xyz/simple/tm.html" --ObjectType "File"

if %errorlevel% neq 0 (
    echo [警告] CDN 刷新请求失败！请检查 URL 格式或 AccessKey 权限。
    goto :end
)

echo [成功] CDN 刷新任务已提交，全网生效约需 5~6 分钟。
goto :end

:error
echo 脚本执行异常，请检查上方错误信息。
exit /b 1

:end
echo [%date% %time%] 任务结束。
pause