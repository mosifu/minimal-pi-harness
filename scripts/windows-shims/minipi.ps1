#!/usr/bin/env pwsh
# 调用同目录的 runner；中文路径只存在于 UTF-8 编码的 runner 中。
$runner = Join-Path $PSScriptRoot "minipi-runner.cjs"
& "C:\Users\86151\.workbuddy\binaries\node\versions\22.23.4-6\node.exe" $runner @args
