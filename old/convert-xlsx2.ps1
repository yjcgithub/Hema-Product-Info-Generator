# Convert code.xlsx -> products_s.json
# Run: double-click convert-xlsx.bat, or: .\convert-xlsx.ps1

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$xlsxPath = Join-Path $scriptDir 'weight.xlsx'
$jsonPath = Join-Path $scriptDir 'products_s.json'
$tempDir = Join-Path $env:TEMP ("weight_xlsx_" + [Guid]::NewGuid().ToString('N'))

function Write-Info($msg) { Write-Host $msg -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host $msg -ForegroundColor Green }
function Write-Err($msg) { Write-Host $msg -ForegroundColor Red }

function Get-SharedStrings($sharedStringsPath) {
    $content = [System.IO.File]::ReadAllText($sharedStringsPath, [System.Text.Encoding]::UTF8)
    $strings = New-Object System.Collections.Generic.List[string]

    foreach ($match in [regex]::Matches($content, '<si>(.*?)</si>', [System.Text.RegularExpressions.RegexOptions]::Singleline)) {
        $si = $match.Groups[1].Value
        $textParts = [regex]::Matches($si, '<t(?:\s[^>]*)?>([^<]*)</t>') | ForEach-Object { $_.Groups[1].Value }
        $strings.Add(($textParts -join ''))
    }

    return ,$strings
}

function Get-SheetRows($sheetPath, $strings) {
    $content = [System.IO.File]::ReadAllText($sheetPath, [System.Text.Encoding]::UTF8)
    $products = New-Object System.Collections.Generic.List[hashtable]

    # Match each row with its row number
    foreach ($rowMatch in [regex]::Matches($content, '<row[^>]*r="(\d+)"[^>]*>(.*?)</row>', [System.Text.RegularExpressions.RegexOptions]::Singleline)) {
        $rowNum = [int]$rowMatch.Groups[1].Value
        
        # Skip header row (row 1)
        if ($rowNum -le 1) { continue }

        $rowContent = $rowMatch.Groups[2].Value
        
        # Initialize cells
        $cells = @{}
        
        # Match each cell
        foreach ($cellMatch in [regex]::Matches($rowContent, '<c r="([A-Z]+)(\d+)"[^>]*>(.*?)</c>', [System.Text.RegularExpressions.RegexOptions]::Singleline)) {
            $col = $cellMatch.Groups[1].Value
            $cellContent = $cellMatch.Groups[3].Value
            
            # Check if cell has inline string value
            if ($cellContent -match '<t>([^<]*)</t>') {
                $cells[$col] = $matches[1]
            }
            # Check if cell references shared string
            elseif ($cellContent -match '<v>(\d+)</v>') {
                $idx = [int]$matches[1]
                if ($idx -lt $strings.Count) {
                    $cells[$col] = $strings[$idx]
                }
            }
        }

        # Get cell values
        $colA = if ($cells['A']) { $cells['A'].Trim() } else { '' }
        $colB = if ($cells['B']) { $cells['B'].Trim() } else { '' }
        $colC = if ($cells['C']) { $cells['C'].Trim() } else { '' }

        # Skip rows with empty barcode (column C)
        if (-not $colC) { continue }

        # Parse barcodes (split by comma)
        $barcodes = $colC -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ }

        foreach ($barcode in $barcodes) {
            if ($barcode) {
                $products.Add(@{
                    barcode = $barcode
                    code    = $colA
                    name    = $colB
                })
            }
        }
    }

    return $products
}

try {
    if (-not (Test-Path $xlsxPath)) {
        throw "code.xlsx not found in: $scriptDir"
    }

    Write-Info "读取文件: $xlsxPath"

    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null
    Copy-Item $xlsxPath (Join-Path $tempDir 'code.zip')
    Expand-Archive -Path (Join-Path $tempDir 'code.zip') -DestinationPath $tempDir -Force

    $sharedStringsPath = Join-Path $tempDir 'xl\sharedStrings.xml'
    $sheetPath = Join-Path $tempDir 'xl\worksheets\sheet1.xml'

    Write-Info "解析共享字符串..."
    if (Test-Path $sharedStringsPath) {
        $strings = Get-SharedStrings $sharedStringsPath
        Write-Info "共享字符串计数: $($strings.Count)"
    } else {
        Write-Info "No shared strings file, using empty list"
        $strings = New-Object System.Collections.Generic.List[string]
    }

    Write-Info "解析工作表行..."
    $products = Get-SheetRows $sheetPath $strings

    if ($products.Count -eq 0) {
        throw 'No products found. Expected columns: A=商品编码, B=商品名称, C=商品条码'
    }

    Write-Info "总条码数: $($products.Count)"

    # Convert to JSON
    $jsonArray = @()
    foreach ($item in $products) {
        $jsonArray += [ordered]@{
            barcode = $item['barcode']
            code    = $item['code']
            name    = $item['name']
        }
    }

    $json = ($jsonArray | ConvertTo-Json -Depth 3)
    $utf8NoBom = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::WriteAllText($jsonPath, $json, $utf8NoBom)

    Write-Ok "完成! 创建文件: products_s.json"
    Write-Host ""
    Write-Host "  总条码数: $($products.Count)"
    
    # Show sample
    if ($products.Count -gt 0) {
        $first = $products[0]
        Write-Host ""
        Write-Host "Sample:"
        Write-Host "  A (商品编码): $($first['code'])"
        Write-Host "  B (商品名称): $($first['name'])"
        Write-Host "  C (商品条码): $($first['barcode'])"
    }
}
catch {
    Write-Err "Failed: $($_.Exception.Message)"
    exit 1
}
finally {
    if (Test-Path $tempDir) {
        Remove-Item $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}