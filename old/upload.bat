@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

:: ==========================================
::  1. 配置区 (请根据实际情况修改)
:: ==========================================
:: Debian 服务器配置
set SERVER_IP=8.137.63.172
set SSH_PORT=22
set SSH_USER=root
set REMOTE_PATH=/1Panel/1panel/www/sites/zhy.yjmc.xyz/index/codeplus/
set REMOTE_PATH2=/code

:: 本地要上传的文件 (注意：这里不要加引号)
set LOCAL_FILE=H:\code\products.json
set LOCAL_FILE2=H:\code\products_s.json

:: 阿里云 CDN 配置 (上传成功后自动刷新此 URL)
:: 必须是完整的 http/https 访问地址，且与加速域名一致
set CDN_URL=https://zh.yjmc.xyz/codeplus/products.json
set OBJECT_TYPE=File
:: ==========================================

:: 记录开始时间
set START_TIME=%date% %time%
echo [%START_TIME%] 开始自动化上传与刷新任务...
echo 目标服务器: %SSH_USER%@%SERVER_IP%:%SSH_PORT%
echo 本地文件: %LOCAL_FILE%
echo 远程路径: %REMOTE_PATH%
echo -----------------------------------------

:: 1. 检查本地文件是否存在
if not exist "%LOCAL_FILE%" (
    echo [错误] 本地文件不存在: %LOCAL_FILE%
    goto :error
)

:: 2. 执行 SCP 上传
echo [步骤 1/2] 正在上传文件至 Debian 服务器...
scp -P %SSH_PORT% "H:\code\products.json" "H:\code\products_s.json" %SSH_USER%@%SERVER_IP%:%REMOTE_PATH%
scp -P %SSH_PORT% "H:\code\products.json" "H:\code\products_s.json" %SSH_USER%@%SERVER_IP%:%REMOTE_PATH2%

:: 检查 SCP 的返回码
if %errorlevel% neq 0 (
    echo [错误] 文件上传失败！请检查网络连接、SSH端口或密钥配置。
    goto :error
)
echo [成功] 文件已成功上传至 Debian 服务器！
echo -----------------------------------------

:: 3. 执行阿里云 CDN 刷新
echo [步骤 2/2] 正在刷新阿里云 CDN 缓存...
:: 检查是否安装了 aliyun CLI
where aliyun >nul 2>&1
if %errorlevel% neq 0 (
    echo [警告] 未检测到阿里云 CLI，跳过 CDN 刷新步骤。
    goto :end
)

:: 调用阿里云 CLI 刷新缓存
aliyun cdn RefreshObjectCaches --ObjectPath "%CDN_URL%" --ObjectType %OBJECT_TYPE%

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