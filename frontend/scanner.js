/**
 * scanner.js - 扫码功能公共模块
 * 提取自 app.js / weight-barcode.js / time-barcode.js
 * 包含：摄像头控制、ZXing/原生引擎切换、手动捕获、手电筒/缩放等
 *
 * 依赖：
 *   - common.js: showToast
 *   - 页面全局变量: dom（含 scanBtn/scanModal/scanVideo 等元素）
 *   - 页面回调函数: handleScanResult(text) - 各页面自行实现扫码结果处理
 */

// ====== 扫码状态 ======
var codeReader = null;
var scanActive = false;
var currentStream = null;
var torchOn = false;
var zoomOn = false;
var nativeDetector = null;
var nativeScanTimer = null;
var captureCanvas = null;
var currentEngine = null;
var engineFallbackTimer = null;
var zxingScanTimer = null;
var manualSwitch = false;

// ====== ZXing 库按需加载（约 330KB，仅在点击扫码时下载，避免拖慢首屏） ======
var zxingLoadPromise = null;
function loadZXing() {
    if (window.ZXing || window.ZXingBrowserMultiFormatReader) return Promise.resolve(true);
    if (zxingLoadPromise) return zxingLoadPromise;
    zxingLoadPromise = new Promise(function(resolve) {
        var s = document.createElement('script');
        s.src = 'libs/zxing.min.js';
        s.onload = function() { resolve(true); };
        s.onerror = function() { zxingLoadPromise = null; resolve(false); };
        document.head.appendChild(s);
    });
    return zxingLoadPromise;
}

// ====== 原生 BarcodeDetector ======

function initNativeDetector() {
    if ('BarcodeDetector' in window) {
        try {
            nativeDetector = new BarcodeDetector({
                formats: [
                    'ean_13', 'ean_8', 'upc_a', 'upc_e',
                    'code_39', 'code_128', 'itf', 'codabar',
                    'qr_code', 'data_matrix'
                ]
            });
            return true;
        } catch (e) {
            console.warn('原生 BarcodeDetector 初始化失败，降级使用 ZXing', e);
        }
    }
    return false;
}

// ====== ZXing 引擎 ======

function getZXingFormats() {
    var ZXNS = window.ZXing || window.ZXingBrowserMultiFormatReader;
    return [
        ZXNS.BarcodeFormat.EAN_13,
        ZXNS.BarcodeFormat.EAN_8,
        ZXNS.BarcodeFormat.UPC_A,
        ZXNS.BarcodeFormat.UPC_E,
        ZXNS.BarcodeFormat.CODE_39,
        ZXNS.BarcodeFormat.CODE_128,
        ZXNS.BarcodeFormat.ITF,
        ZXNS.BarcodeFormat.CODABAR,
        ZXNS.BarcodeFormat.QR_CODE,
        ZXNS.BarcodeFormat.DATA_MATRIX
    ];
}

function initZXingReader() {
    if (codeReader) return;
    if (!window.ZXingBrowserMultiFormatReader && !window.ZXing) return;
    var ZXNS = window.ZXing || window.ZXingBrowserMultiFormatReader;
    var ReaderClass = ZXNS.BrowserMultiFormatReader;
    codeReader = new ReaderClass();
    try {
        var hints = new Map();
        hints.set(ZXNS.DecodeHintType.POSSIBLE_FORMATS, getZXingFormats());
        hints.set(ZXNS.DecodeHintType.TRY_HARDER, true);
        codeReader.hints = hints;
    } catch (e) {
        console.warn('设置扫码 hints 失败，使用默认设置', e);
    }
}

function startZXingScan() {
    if (!scanActive) return;
    initZXingReader();
    if (!codeReader) return;
    currentEngine = 'zxing';
    updateScanEngineButton();
    clearEngineFallbackTimer();

    codeReader.decodeFromVideoDevice(null, dom.scanVideo, function(result, err) {
        if (!scanActive || !result) return;
        var text = result.text;
        if (text) {
            if (isUrlContent(text)) {
                dom.scanStatus.textContent = '请遮挡商品附近的无关二维码后重试！';
                dom.scanStatus.className = 'scan-status error';
                return;
            }
            onScanSuccess(text);
        }
    });
}

function stopZXingScanLoop() {
    if (codeReader) {
        try { codeReader.reset(); } catch (e) {}
    }
}

function restartCameraStream() {
    if (!scanActive) return Promise.resolve();
    var constraints = {
        video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false
    };
    return navigator.mediaDevices.getUserMedia(constraints).then(function(stream) {
        if (currentStream) {
            currentStream.getTracks().forEach(function(t) { t.stop(); });
        }
        currentStream = stream;
        dom.scanVideo.srcObject = stream;
        return dom.scanVideo.play();
    });
}

// ====== 引擎切换 ======

function switchEngine() {
    if (!scanActive) return;
    manualSwitch = true;
    if (currentEngine === 'native') {
        stopNativeScan();
        dom.scanStatus.textContent = '正在切换到 ZXing 引擎...';
        dom.scanStatus.className = 'scan-status';
        startZXingScan();
        setTimeout(function() {
            if (scanActive && currentEngine === 'zxing') {
                dom.scanStatus.textContent = '已切换到 ZXing 引擎，请将条码对准扫描框';
                dom.scanStatus.className = 'scan-status';
            }
        }, 500);
    } else {
        stopZXingScanLoop();
        if (nativeDetector) {
            currentEngine = 'native';
            updateScanEngineButton();
            dom.scanStatus.textContent = '正在切换到原生引擎，正在重新启动摄像头...';
            dom.scanStatus.className = 'scan-status';
            restartCameraStream().then(function() {
                dom.scanStatus.textContent = '已切换到原生引擎，请将条码对准扫描框';
                dom.scanStatus.className = 'scan-status';
                startNativeScan();
            }).catch(function(err) {
                dom.scanStatus.textContent = '摄像头启动失败: ' + (err.message || err.name);
                dom.scanStatus.className = 'scan-status error';
            });
        } else {
            startZXingScan();
        }
    }
}

function updateScanEngineButton() {
    if (!dom.scanEngineBtn) return;
    var span = dom.scanEngineBtn.querySelector('span');
    if (!span) return;
    if (currentEngine === 'native') {
        span.textContent = '原生引擎';
    } else if (currentEngine === 'zxing') {
        span.textContent = 'ZXing引擎';
    }
}

function setEngineFallbackTimer() {
    clearEngineFallbackTimer();
    if (currentEngine !== 'native' || manualSwitch) return;
    engineFallbackTimer = setTimeout(function() {
        if (!scanActive || currentEngine !== 'native') return;
        console.warn('原生引擎3秒无结果，自动降级到 ZXing 引擎');
        stopNativeScan();
        dom.scanStatus.textContent = '原生引擎未识别到条码，已自动切换到 ZXing 引擎';
        dom.scanStatus.className = 'scan-status';
        startZXingScan();
        setTimeout(function() {
            if (scanActive && currentEngine === 'zxing') {
                dom.scanStatus.textContent = '已切换到 ZXing 引擎，请将条码对准扫描框';
                dom.scanStatus.className = 'scan-status';
            }
        }, 2000);
    }, 3000);
}

function clearEngineFallbackTimer() {
    if (engineFallbackTimer) {
        clearTimeout(engineFallbackTimer);
        engineFallbackTimer = null;
    }
}

// ====== 原生扫码 ======

function startNativeScan() {
    if (!nativeDetector || !dom.scanVideo || !scanActive) return;

    function detectLoop() {
        if (!scanActive || !nativeDetector) return;
        var video = dom.scanVideo;
        if (video.readyState < 2) {
            nativeScanTimer = requestAnimationFrame(detectLoop);
            return;
        }
        nativeDetector.detect(video).then(function(codes) {
            if (!scanActive) return;
            if (codes && codes.length > 0) {
                for (var i = 0; i < codes.length; i++) {
                    var text = codes[i].rawValue;
                    if (text) {
                        if (isUrlContent(text)) {
                            dom.scanStatus.textContent = '请遮挡商品附近的无关二维码后重试！';
                            dom.scanStatus.className = 'scan-status error';
                            nativeScanTimer = requestAnimationFrame(detectLoop);
                            return;
                        }
                        onScanSuccess(text);
                        return;
                    }
                }
            }
            nativeScanTimer = requestAnimationFrame(detectLoop);
        }).catch(function() {
            if (scanActive) nativeScanTimer = requestAnimationFrame(detectLoop);
        });
    }
    detectLoop();
}

function stopNativeScan() {
    if (nativeScanTimer) {
        cancelAnimationFrame(nativeScanTimer);
        nativeScanTimer = null;
    }
}

// ====== 手动捕获 ======

function getCaptureCanvas() {
    if (!captureCanvas) captureCanvas = document.createElement('canvas');
    return captureCanvas;
}

function captureVideoFrame() {
    var video = dom.scanVideo;
    if (!video || video.readyState < 2) return null;
    var canvas = getCaptureCanvas();
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    var ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas;
}

function decodeImageData(imageData) {
    if (window.ZXingBrowserMultiFormatReader || window.ZXing) {
        var ZXNS = window.ZXing || window.ZXingBrowserMultiFormatReader;
        try {
            var reader = new ZXNS.MultiFormatReader();
            var hints = new Map();
            hints.set(ZXNS.DecodeHintType.POSSIBLE_FORMATS, getZXingFormats());
            hints.set(ZXNS.DecodeHintType.TRY_HARDER, true);
            reader.setHints(hints);
            var source = new ZXNS.RGBLuminanceSource(imageData.data, imageData.width, imageData.height);
            var binarizer = new ZXNS.HybridBinarizer(source);
            var bitmap = new ZXNS.BinaryBitmap(binarizer);
            var result = reader.decode(bitmap);
            if (result && result.text) return result.text;
        } catch (e) {}
    }
    return null;
}

function enhancedDecode(canvas) {
    var ctx = canvas.getContext('2d');
    var w = canvas.width;
    var h = canvas.height;

    var imageData = ctx.getImageData(0, 0, w, h);
    var result = decodeImageData(imageData);
    if (result) return result;

    var scales = [1.5, 0.8, 2.0];
    for (var s = 0; s < scales.length; s++) {
        var scale = scales[s];
        var nw = Math.round(w * scale);
        var nh = Math.round(h * scale);
        var tmpCanvas = document.createElement('canvas');
        tmpCanvas.width = nw;
        tmpCanvas.height = nh;
        var tctx = tmpCanvas.getContext('2d');
        tctx.drawImage(canvas, 0, 0, nw, nh);
        var td = tctx.getImageData(0, 0, nw, nh);
        var r = decodeImageData(td);
        if (r) return r;
    }

    var data = ctx.getImageData(0, 0, w, h);
    var d = data.data;
    for (var i = 0; i < d.length; i += 4) {
        var gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        d[i] = d[i + 1] = d[i + 2] = gray > 128 ? 255 : 0;
    }
    var rb = decodeImageData(data);
    if (rb) return rb;

    return null;
}

function manualCapture() {
    if (!scanActive) return;
    if (dom.scanCaptureBtn) dom.scanCaptureBtn.disabled = true;
    dom.scanStatus.textContent = '正在识别中...';
    dom.scanStatus.className = 'scan-status';

    setTimeout(function() {
        var canvas = captureVideoFrame();
        if (!canvas) {
            dom.scanStatus.textContent = '摄像头未就绪，请重试';
            dom.scanStatus.className = 'scan-status error';
            if (dom.scanCaptureBtn) dom.scanCaptureBtn.disabled = false;
            return;
        }

        if (nativeDetector) {
            nativeDetector.detect(canvas).then(function(codes) {
                if (!scanActive) return;
                if (codes && codes.length > 0) {
                    for (var i = 0; i < codes.length; i++) {
                        var text = codes[i].rawValue;
                        if (text) {
                            if (isUrlContent(text)) {
                                dom.scanStatus.textContent = '请遮挡商品附近的无关二维码后重试！';
                                dom.scanStatus.className = 'scan-status error';
                                if (dom.scanCaptureBtn) dom.scanCaptureBtn.disabled = false;
                                return;
                            }
                            onScanSuccess(text);
                            return;
                        }
                    }
                }
                fallbackEnhancedDecode(canvas);
            }).catch(function() {
                fallbackEnhancedDecode(canvas);
            });
        } else {
            fallbackEnhancedDecode(canvas);
        }
    }, 50);

    function fallbackEnhancedDecode(c) {
        if (!scanActive) return;
        var text = enhancedDecode(c);
        if (text) {
            if (isUrlContent(text)) {
                dom.scanStatus.textContent = '请遮挡商品附近的无关二维码后重试！';
                dom.scanStatus.className = 'scan-status error';
            } else {
                onScanSuccess(text);
            }
        } else {
            dom.scanStatus.textContent = '未识别到条码，请调整角度或光线后重试';
            dom.scanStatus.className = 'scan-status error';
        }
        if (dom.scanCaptureBtn) dom.scanCaptureBtn.disabled = false;
    }
}

// ====== 手电筒 / 缩放 ======

function toggleTorch() {
    var track = currentStream && currentStream.getVideoTracks()[0];
    if (!track) return;
    try {
        torchOn = !torchOn;
        track.applyConstraints({ advanced: [{ torch: torchOn }] });
        if (dom.scanTorchBtn) {
            dom.scanTorchBtn.classList.toggle('active', torchOn);
        }
    } catch (e) {
        console.warn('手电筒切换失败:', e);
    }
}

function toggleZoom() {
    var track = currentStream && currentStream.getVideoTracks()[0];
    if (!track || !track.getCapabilities) return;
    var caps = track.getCapabilities();
    if (!caps.zoom) return;
    try {
        zoomOn = !zoomOn;
        var zoomVal = zoomOn ? Math.min(caps.zoom.max, Math.max(2, caps.zoom.max * 0.5)) : caps.zoom.min;
        track.applyConstraints({ advanced: [{ zoom: zoomVal }] });
        if (dom.scanZoomBtn) {
            dom.scanZoomBtn.classList.toggle('active', zoomOn);
        }
    } catch (e) {
        console.warn('放大切换失败:', e);
    }
}

// ====== 启动 / 停止扫码 ======

function startScan() {
    // ZXing 库按需加载：首次扫码时下载，之后走浏览器缓存
    if (!window.ZXingBrowserMultiFormatReader && !window.ZXing) {
        if (zxingLoadPromise) return; // 正在加载，忽略重复点击
        showToast('正在加载扫码组件...', 'success');
        loadZXing().then(function(ok) {
            if (ok) startScan();
            else showToast('扫码库加载失败，请检查网络后重试', 'error');
        });
        return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showToast('当前浏览器不支持摄像头访问，请使用 HTTPS 或 localhost 访问', 'error');
        return;
    }

    dom.scanModal.classList.add('show');
    dom.scanStatus.textContent = '正在启动摄像头...';
    dom.scanStatus.className = 'scan-status';
    if (dom.scanTorchBtn) dom.scanTorchBtn.style.display = 'none';
    if (dom.scanZoomBtn) dom.scanZoomBtn.style.display = 'none';
    if (dom.scanCaptureBtn) dom.scanCaptureBtn.disabled = false;
    torchOn = false;
    zoomOn = false;

    scanActive = true;

    var hasNative = initNativeDetector();

    var constraints = {
        video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 }
        },
        audio: false
    };

    navigator.mediaDevices.getUserMedia(constraints).then(function(stream) {
        currentStream = stream;
        dom.scanVideo.srcObject = stream;
        return dom.scanVideo.play();
    }).then(function() {
        var track = currentStream && currentStream.getVideoTracks()[0];
        if (track && track.getCapabilities) {
            var caps = track.getCapabilities();
            if (caps.torch && dom.scanTorchBtn) {
                dom.scanTorchBtn.style.display = 'inline-flex';
                dom.scanTorchBtn.addEventListener('click', toggleTorch);
            }
            if (caps.zoom && dom.scanZoomBtn) {
                dom.scanZoomBtn.style.display = 'inline-flex';
                dom.scanZoomBtn.addEventListener('click', toggleZoom);
            }
        }
        dom.scanStatus.textContent = '请将条码对准扫描框';
        dom.scanStatus.className = 'scan-status';

        if (hasNative && nativeDetector) {
            currentEngine = 'native';
            updateScanEngineButton();
            if (dom.scanEngineBtn) {
                dom.scanEngineBtn.style.display = 'inline-flex';
            }
            setEngineFallbackTimer();
            startNativeScan();
        } else {
            startZXingScan();
        }
    }).catch(function(err) {
        if (!scanActive) return;
        console.error('扫码启动失败:', err);
        dom.scanStatus.textContent = '摄像头启动失败: ' + (err.name === 'NotAllowedError' ? '请允许摄像头权限' : err.message || err.name);
        dom.scanStatus.className = 'scan-status error';
        scanActive = false;
    });
}

function stopScan() {
    scanActive = false;
    stopNativeScan();
    stopZXingScanLoop();
    clearEngineFallbackTimer();
    if (currentStream) {
        currentStream.getTracks().forEach(function(track) { track.stop(); });
        currentStream = null;
    }
    if (dom.scanVideo) dom.scanVideo.srcObject = null;
    if (dom.scanTorchBtn) {
        dom.scanTorchBtn.classList.remove('active');
        dom.scanTorchBtn.style.display = 'none';
    }
    if (dom.scanZoomBtn) {
        dom.scanZoomBtn.classList.remove('active');
        dom.scanZoomBtn.style.display = 'none';
    }
    if (dom.scanEngineBtn) {
        dom.scanEngineBtn.style.display = 'none';
    }
    if (dom.scanCaptureBtn) dom.scanCaptureBtn.disabled = false;
    torchOn = false;
    zoomOn = false;
    currentEngine = null;
    manualSwitch = false;
    dom.scanModal.classList.remove('show');
}

// ====== 扫码结果处理（调用页面定义的 handleScanResult）======

function onScanSuccess(text) {
    scanActive = false;
    // 各页面自行实现 handleScanResult 处理扫码结果
    if (typeof handleScanResult === 'function') {
        handleScanResult(text);
    }
    setTimeout(function() {
        stopScan();
    }, 300);
}

// 检测是否为 URL（http/https 开头），是则提示遮挡无关二维码
function isUrlContent(text) {
    if (!text) return false;
    var lower = String(text).toLowerCase().trim();
    return lower.indexOf('http://') === 0 || lower.indexOf('https://') === 0;
}
