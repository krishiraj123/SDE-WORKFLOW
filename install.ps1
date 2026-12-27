<#
.SYNOPSIS
    1-click user-level installer/updater/uninstaller for SDE-WORKFLOW on-demand slash commands & skills.
.DESCRIPTION
    Installs manual-only workflows globally at the user level (available across all projects)
    into any combination of:
      - claude      : Claude Code (~/.claude/skills/<name>/SKILL.md)
      - copilot     : VS Code GitHub Copilot Chat (~/.copilot/skills/<name>/SKILL.md)
      - opencode    : OpenCode (~/.config/opencode/commands/<name>.md)
      - codex       : OpenAI Codex (~/.agents/skills/<name>/SKILL.md + agents/openai.yaml)
      - antigravity : Google Antigravity App & VS Code Extension (~/.gemini/config/skills/<name>/SKILL.md)

    Works both locally (cloned repo / double-click setup.bat) and remotely:
      irm https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.ps1 | iex
      & ([scriptblock]::Create((irm https://raw.githubusercontent.com/krishiraj123/SDE-WORKFLOW/main/install.ps1))) -Targets all
#>
[CmdletBinding()]
param(
    [string[]]$Targets = @(),
    [switch]$All,
    [switch]$Uninstall,
    [switch]$DryRun,
    [string]$Repo = $(if ($env:SDE_WORKFLOW_REPO) { $env:SDE_WORKFLOW_REPO } else { "krishiraj123/SDE-WORKFLOW" }),
    [Alias("Ref")]
    [string]$Branch = $(if ($env:SDE_WORKFLOW_BRANCH) { $env:SDE_WORKFLOW_BRANCH } else { "main" })
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Ensure TLS 1.2 on Windows PowerShell 5.1 for GitHub HTTPS downloads.
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
    # Ignore on platforms where ServicePointManager is restricted.
}

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$KnownTargets = @("claude", "copilot", "opencode", "codex", "antigravity")
$DefaultSkills = @("plan-feature", "review-plan", "review-code", "fix-review", "write-tech-design", "write-security-report")
$SkillNamePattern = '^[a-zA-Z0-9][a-zA-Z0-9._-]*$'

function Get-HomeDir {
    if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
        return $env:USERPROFILE
    }
    return [Environment]::GetFolderPath("UserProfile")
}

function Get-ConfigRoot {
    param([string]$HomeDir)
    if (-not [string]::IsNullOrWhiteSpace($env:XDG_CONFIG_HOME)) {
        return $env:XDG_CONFIG_HOME
    }
    return (Join-Path $HomeDir ".config")
}

function Get-OpenCodeConfigDir {
    param([string]$HomeDir)
    return (Join-Path (Get-ConfigRoot -HomeDir $HomeDir) "opencode")
}

function Get-ManifestDir {
    param([string]$HomeDir)
    return (Join-Path (Get-ConfigRoot -HomeDir $HomeDir) "sde-workflow")
}

function Get-ManifestPath {
    param([string]$HomeDir, [string]$Target)
    return (Join-Path (Get-ManifestDir -HomeDir $HomeDir) "installed-$Target.txt")
}

function Test-ValidSkillName {
    param([string]$Name)
    if ([string]::IsNullOrWhiteSpace($Name)) { return $false }
    if ($Name -eq "." -or $Name -eq "..") { return $false }
    return ($Name -match $SkillNamePattern)
}

function Read-ManifestSkills {
    param([string]$HomeDir, [string]$Target)
    $path = Get-ManifestPath -HomeDir $HomeDir -Target $Target
    $names = New-Object System.Collections.Generic.List[string]
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        return @()
    }
    foreach ($line in ([System.IO.File]::ReadAllLines($path, $Utf8NoBom))) {
        $trimmed = $line.Trim()
        if ((Test-ValidSkillName -Name $trimmed) -and (-not $names.Contains($trimmed))) {
            $names.Add($trimmed)
        }
    }
    return @($names.ToArray())
}

function Save-ManifestSkills {
    param([string]$HomeDir, [string]$Target, [string[]]$Skills)
    $dir = Get-ManifestDir -HomeDir $HomeDir
    $path = Get-ManifestPath -HomeDir $HomeDir -Target $Target
    $merged = New-Object System.Collections.Generic.List[string]
    foreach ($s in (@(Read-ManifestSkills -HomeDir $HomeDir -Target $Target) + $Skills)) {
        if ((Test-ValidSkillName -Name $s) -and (-not $merged.Contains($s))) {
            $merged.Add($s)
        }
    }
    $sorted = @($merged | Sort-Object)
    Ensure-Directory -Path $dir
    $content = if ($sorted.Count -gt 0) { ($sorted -join "`n") + "`n" } else { "" }
    [System.IO.File]::WriteAllText($path, $content, $Utf8NoBom)
}

function Remove-Manifest {
    param([string]$HomeDir, [string]$Target)
    $dir = Get-ManifestDir -HomeDir $HomeDir
    $path = Get-ManifestPath -HomeDir $HomeDir -Target $Target
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        Remove-Item -LiteralPath $path -Force
    }
    if ((Test-Path -LiteralPath $dir -PathType Container)) {
        $remaining = @(Get-ChildItem -LiteralPath $dir -Force)
        if ($remaining.Count -eq 0) {
            Remove-Item -LiteralPath $dir -Force
        }
    }
}

function Get-TargetInfo {
    param([string]$Target, [string]$HomeDir)
    $openCodeDir = Get-OpenCodeConfigDir -HomeDir $HomeDir
    switch ($Target) {
        "claude" {
            return @{
                Id       = "claude"
                Label    = "Claude Code"
                BaseDir  = Join-Path (Join-Path $HomeDir ".claude") "skills"
                Detect   = Join-Path $HomeDir ".claude"
                Kind     = "skill"
            }
        }
        "copilot" {
            return @{
                Id       = "copilot"
                Label    = "VS Code GitHub Copilot Chat (not CLI)"
                BaseDir  = Join-Path (Join-Path $HomeDir ".copilot") "skills"
                Detect   = Join-Path $HomeDir ".copilot"
                Kind     = "skill"
            }
        }
        "opencode" {
            return @{
                Id       = "opencode"
                Label    = "OpenCode"
                BaseDir  = Join-Path $openCodeDir "commands"
                Detect   = $openCodeDir
                Kind     = "command"
            }
        }
        "codex" {
            return @{
                Id        = "codex"
                Label     = "OpenAI Codex"
                BaseDir   = Join-Path (Join-Path $HomeDir ".agents") "skills"
                Detect    = (Join-Path $HomeDir ".agents")
                AltDetect = (Join-Path $HomeDir ".codex")
                Kind      = "codex-skill"
            }
        }
        "antigravity" {
            return @{
                Id        = "antigravity"
                Label     = "Google Antigravity (App & VS Code Extension)"
                BaseDir   = Join-Path (Join-Path (Join-Path $HomeDir ".gemini") "config") "skills"
                Detect    = (Join-Path (Join-Path $HomeDir ".gemini") "config")
                AltDetect = (Join-Path (Join-Path $HomeDir ".gemini") "antigravity")
                Kind      = "antigravity-skill"
            }
        }
        default {
            throw "Unknown target '$Target'. Valid targets: $($KnownTargets -join ', '), all"
        }
    }
}

function Normalize-Targets {
    param([string[]]$Raw)
    $result = New-Object System.Collections.Generic.List[string]
    foreach ($item in $Raw) {
        if ([string]::IsNullOrWhiteSpace($item)) { continue }
        foreach ($token in ($item -split "[,\s]+")) {
            $t = $token.Trim().ToLowerInvariant()
            if ([string]::IsNullOrWhiteSpace($t)) { continue }
            if ($t -eq "all" -or $t -eq "a") {
                return @($KnownTargets)
            }
            if ($t -eq "1") { $t = "claude" }
            elseif ($t -eq "2") { $t = "copilot" }
            elseif ($t -eq "3") { $t = "opencode" }
            elseif ($t -eq "4") { $t = "codex" }
            elseif ($t -eq "5" -or $t -eq "agy") { $t = "antigravity" }

            if ($KnownTargets -notcontains $t) {
                throw "Invalid selection '$token'. Choose 1-5, claude, copilot, opencode, codex, antigravity (or agy), or all."
            }
            if (-not $result.Contains($t)) {
                $result.Add($t)
            }
        }
    }
    return @($result.ToArray())
}

function Get-RepoSkillNames {
    param([string]$RepoRoot)
    $skillsRoot = Join-Path $RepoRoot "skills"
    if (-not (Test-Path -LiteralPath $skillsRoot -PathType Container)) {
        return @()
    }
    $names = @(Get-ChildItem -LiteralPath $skillsRoot -Directory | Sort-Object Name | ForEach-Object { $_.Name } | Where-Object {
        (Test-ValidSkillName -Name $_) -and (Test-Path -LiteralPath (Join-Path (Join-Path $skillsRoot $_) "SKILL.md") -PathType Leaf)
    })
    return $names
}

function Test-LocalRepoRoot {
    param([string]$Candidate)
    if ([string]::IsNullOrWhiteSpace($Candidate)) { return $false }
    return ((@(Get-RepoSkillNames -RepoRoot $Candidate)).Count -gt 0)
}

function Get-UninstallSkillNames {
    param([string]$HomeDir, [string]$Target)
    $names = New-Object System.Collections.Generic.List[string]
    $sources = @(Read-ManifestSkills -HomeDir $HomeDir -Target $Target)
    if (Test-LocalRepoRoot -Candidate $PSScriptRoot) {
        $sources += @(Get-RepoSkillNames -RepoRoot $PSScriptRoot)
    }
    $sources += $DefaultSkills
    foreach ($s in $sources) {
        if ((Test-ValidSkillName -Name $s) -and (-not $names.Contains($s))) {
            $names.Add($s)
        }
    }
    return @($names | Sort-Object)
}

function Get-SkillSourceRoot {
    param([string]$RepoSlug, [string]$RefName)
    if (Test-LocalRepoRoot -Candidate $PSScriptRoot) {
        return @{
            Root   = $PSScriptRoot
            IsTemp = $false
        }
    }

    $tmpBase = Join-Path ([System.IO.Path]::GetTempPath()) ("sde-workflow-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmpBase -Force | Out-Null
    $zipPath = Join-Path $tmpBase "repo.zip"
    $extractDir = Join-Path $tmpBase "extract"
    $url = "https://github.com/$RepoSlug/archive/$RefName.zip"

    Write-Host "Downloading $RepoSlug ($RefName) from GitHub..." -ForegroundColor Cyan
    try {
        Invoke-WebRequest -Uri $url -OutFile $zipPath -UseBasicParsing
        Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force
    } catch {
        Remove-Item -LiteralPath $tmpBase -Recurse -Force -ErrorAction SilentlyContinue
        throw "Failed to download/extract $url. If the repo is private, clone it first and run .\install.ps1. Details: $($_.Exception.Message)"
    }

    $candidates = Get-ChildItem -LiteralPath $extractDir -Directory
    foreach ($dir in $candidates) {
        if (Test-LocalRepoRoot -Candidate $dir.FullName) {
            return @{
                Root    = $dir.FullName
                TempDir = $tmpBase
                IsTemp  = $true
            }
        }
    }

    Remove-Item -LiteralPath $tmpBase -Recurse -Force -ErrorAction SilentlyContinue
    throw "Downloaded archive did not contain any valid skills/<name>/SKILL.md directory."
}

function Parse-SkillDocument {
    param([string]$SkillMdPath)
    $raw = [System.IO.File]::ReadAllText($SkillMdPath, $Utf8NoBom)
    $lines = $raw -split "\r?\n"
    if ($lines.Length -lt 3 -or $lines[0].Trim() -ne "---") {
        throw "Invalid SKILL.md (missing YAML frontmatter): $SkillMdPath"
    }

    $endIdx = -1
    for ($i = 1; $i -lt $lines.Length; $i++) {
        if ($lines[$i].Trim() -eq "---") {
            $endIdx = $i
            break
        }
    }
    if ($endIdx -lt 0) {
        throw "Invalid SKILL.md (unclosed YAML frontmatter): $SkillMdPath"
    }

    $description = ""
    for ($i = 1; $i -lt $endIdx; $i++) {
        if ($lines[$i] -match "^description:\s*(.*)$") {
            $val = $Matches[1].Trim()
            if ($val -match "^[|>][+-]?$") {
                $blockLines = New-Object System.Collections.Generic.List[string]
                for ($j = $i + 1; $j -lt $endIdx; $j++) {
                    if ($lines[$j] -match "^\s+(.*)$") {
                        $blockLines.Add($Matches[1].Trim())
                    } elseif ([string]::IsNullOrWhiteSpace($lines[$j])) {
                        $blockLines.Add("")
                    } else {
                        break
                    }
                }
                $description = (($blockLines | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) -join " ").Trim()
            } elseif (($val.Length -ge 2) -and $val.StartsWith('"') -and $val.EndsWith('"')) {
                $inner = $val.Substring(1, $val.Length - 2)
                # Single-pass unescape so \\" decodes to \" instead of mangling order.
                $description = [regex]::Replace($inner, '\\(["\\])', '$1')
            } elseif (($val.Length -ge 2) -and $val.StartsWith("'") -and $val.EndsWith("'")) {
                $description = $val.Substring(1, $val.Length - 2).Replace("''", "'")
            } else {
                $description = $val
            }
            break
        }
    }

    if ([string]::IsNullOrWhiteSpace($description)) {
        throw "Missing 'description' field in $SkillMdPath"
    }

    $bodyStart = $endIdx + 1
    while ($bodyStart -lt $lines.Length -and [string]::IsNullOrWhiteSpace($lines[$bodyStart])) {
        $bodyStart++
    }
    $bodyLines = @()
    if ($bodyStart -lt $lines.Length) {
        $bodyLines = $lines[$bodyStart..($lines.Length - 1)]
    }
    $body = ($bodyLines -join "`n").TrimEnd() + "`n"

    return @{
        NormalizedSkillMd = (($lines -join "`n").TrimEnd() + "`n")
        Description       = $description
        Body              = $body
    }
}

function ConvertTo-YamlDoubleQuoted {
    param([string]$Text)
    $singleLine = ($Text -replace "\r?\n", " ").Trim()
    $escaped = $singleLine.Replace('\', '\\').Replace('"', '\"')
    return '"' + $escaped + '"'
}

function Ensure-Directory {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) {
        New-Item -ItemType Directory -Path $Path -Force | Out-Null
    }
}

function Test-IsReparsePoint {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    $item = Get-Item -LiteralPath $Path -Force
    return (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
}

function Find-NestedReparsePoint {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    if (Test-IsReparsePoint -Path $Path) { return $Path }
    $rootItem = Get-Item -LiteralPath $Path -Force
    if (-not $rootItem.PSIsContainer) { return $null }
    $queue = New-Object System.Collections.Generic.Queue[string]
    $queue.Enqueue($Path)
    while ($queue.Count -gt 0) {
        $current = $queue.Dequeue()
        foreach ($child in @(Get-ChildItem -LiteralPath $current -Force)) {
            if (($child.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                return $child.FullName
            }
            if ($child.PSIsContainer) {
                $queue.Enqueue($child.FullName)
            }
        }
    }
    return $null
}

function Get-CodexAgentFiles {
    param([string]$SrcSkillDir)
    $srcAgents = Join-Path $SrcSkillDir "agents"
    if (-not (Test-Path -LiteralPath $srcAgents -PathType Container)) {
        return @()
    }
    $files = New-Object System.Collections.Generic.List[object]
    Get-ChildItem -LiteralPath $srcAgents -Recurse -File | Sort-Object FullName | ForEach-Object {
        $rel = $_.FullName.Substring($srcAgents.Length).TrimStart('\', '/')
        $files.Add(@{
            Relative = $rel
            Source   = $_.FullName
        })
    }
    return @($files.ToArray())
}

function Find-ReparsePointInRelativePath {
    param([string]$BaseDir, [string]$RelativePath)
    $current = $BaseDir
    foreach ($segment in ($RelativePath -split '[\\/]+')) {
        if ([string]::IsNullOrEmpty($segment)) { continue }
        $current = Join-Path $current $segment
        if (Test-IsReparsePoint -Path $current) {
            return $current
        }
    }
    return $null
}

function Copy-CodexAgentFiles {
    param([string]$DstSkillDir, [object[]]$AgentFiles)
    foreach ($entry in $AgentFiles) {
        $outFile = Join-Path (Join-Path $DstSkillDir "agents") $entry.Relative
        Ensure-Directory -Path (Split-Path -Parent $outFile)
        [System.IO.File]::Copy($entry.Source, $outFile, $true)
    }
}

function Write-OverlapNotice {
    param([string]$HomeDir, [string[]]$ActiveTargets, [string[]]$SkillNames, [switch]$IsUninstall)
    $claudeBase = (Get-TargetInfo -Target "claude" -HomeDir $HomeDir).BaseDir
    $codexBase = (Get-TargetInfo -Target "codex" -HomeDir $HomeDir).BaseDir
    $hasClaudeCopies = $false
    $hasAgentsCopies = $false
    foreach ($skill in $SkillNames) {
        if (Test-Path -LiteralPath (Join-Path $claudeBase $skill)) { $hasClaudeCopies = $true }
        if (Test-Path -LiteralPath (Join-Path $codexBase $skill)) { $hasAgentsCopies = $true }
    }
    $hasSharedCopies = $hasClaudeCopies -or $hasAgentsCopies

    if ($IsUninstall) {
        $checkingCopilotOrOC = @($ActiveTargets | Where-Object { $_ -eq "copilot" -or $_ -eq "opencode" })
        if ($checkingCopilotOrOC.Count -gt 0 -and $hasSharedCopies) {
            Write-Host ""
            Write-Host "Note: VS Code Copilot Chat and OpenCode also scan ~/.claude/skills and ~/.agents/skills." -ForegroundColor Yellow
            Write-Host "Remaining copies there stay visible until you also uninstall the 'claude' and/or 'codex' targets." -ForegroundColor Yellow
        }
        if (($ActiveTargets -contains "antigravity") -and $hasAgentsCopies) {
            Write-Host ""
            Write-Host "Note: Antigravity also scans ~/.agents/skills." -ForegroundColor Yellow
            Write-Host "Remaining copies there stay visible until you also uninstall the 'codex' target." -ForegroundColor Yellow
        }
    } else {
        $touchesCopilotOrOC = ($ActiveTargets -contains "copilot") -or ($ActiveTargets -contains "opencode")
        $touchesShared = ($ActiveTargets -contains "claude") -or ($ActiveTargets -contains "codex")
        if ($touchesCopilotOrOC -and ($touchesShared -or $hasSharedCopies)) {
            Write-Host ""
            Write-Host "Note: VS Code Copilot Chat and OpenCode also scan ~/.claude/skills and ~/.agents/skills." -ForegroundColor DarkGray
            Write-Host "Duplicate listings may appear when multiple editors are installed; all copies remain manual-only." -ForegroundColor DarkGray
        }
        if (($ActiveTargets -contains "antigravity") -and (($ActiveTargets -contains "codex") -or $hasAgentsCopies)) {
            Write-Host ""
            Write-Host "Note: Antigravity also scans ~/.agents/skills (~/.gemini/config/skills takes priority)." -ForegroundColor DarkGray
            Write-Host "All installed copies remain manual-only." -ForegroundColor DarkGray
        }
    }
}

function Prompt-ForTargets {
    param([string]$HomeDir)
    Write-Host ""
    Write-Host "SDE-WORKFLOW User-Level Setup (manual-only across all projects)" -ForegroundColor White
    Write-Host "===============================================================" -ForegroundColor DarkGray
    Write-Host "Select one or more editors (comma/space separated, or 'all'):" -ForegroundColor Cyan
    Write-Host ""

    $index = 1
    foreach ($t in $KnownTargets) {
        $info = Get-TargetInfo -Target $t -HomeDir $HomeDir
        $detected = (Test-Path -LiteralPath $info.Detect) -or (
            $info.ContainsKey("AltDetect") -and (Test-Path -LiteralPath $info.AltDetect)
        )
        $tag = if ($detected) { " [detected]" } else { "" }
        Write-Host ("  [{0}] {1}{2}" -f $index, $info.Label, $tag)
        $index++
    }
    Write-Host "  [A] All of the above"
    Write-Host ""

    while ($true) {
        $choice = Read-Host "Your choice (e.g. 1,2 or all; press Enter to cancel)"
        if ([string]::IsNullOrWhiteSpace($choice)) {
            return @()
        }
        try {
            $parsed = @(Normalize-Targets -Raw @($choice))
            if ($parsed.Count -gt 0) {
                return $parsed
            }
        } catch {
            Write-Host $_.Exception.Message -ForegroundColor Yellow
        }
    }
}

$HomeDir = Get-HomeDir
$SelectedTargets = @()

if ($All) {
    $SelectedTargets = @($KnownTargets)
} elseif ($Targets.Count -gt 0) {
    $SelectedTargets = @(Normalize-Targets -Raw $Targets)
} else {
    $SelectedTargets = @(Prompt-ForTargets -HomeDir $HomeDir)
}

if ($SelectedTargets.Count -eq 0) {
    Write-Host "No editors selected. Exiting without making changes." -ForegroundColor Yellow
    return
}

if ($Uninstall) {
    Write-Host ""
    Write-Host ($(if ($DryRun) { "[DRY RUN] Uninstalling" } else { "Uninstalling" }) + " SDE-WORKFLOW user-level skills/commands...") -ForegroundColor Cyan

    $checkedSkills = New-Object System.Collections.Generic.List[string]
    $skippedUninstall = $false
    foreach ($target in $SelectedTargets) {
        $info = Get-TargetInfo -Target $target -HomeDir $HomeDir
        $skillsToRemove = @(Get-UninstallSkillNames -HomeDir $HomeDir -Target $target)
        Write-Host ""
        Write-Host "-> $($info.Label)" -ForegroundColor White

        foreach ($skill in $skillsToRemove) {
            if (-not $checkedSkills.Contains($skill)) { $checkedSkills.Add($skill) }
            if ($info.Kind -eq "command") {
                $targetPath = Join-Path $info.BaseDir "$skill.md"
            } else {
                $targetPath = Join-Path $info.BaseDir $skill
            }

            if (Test-Path -LiteralPath $targetPath) {
                $linkedPath = Find-NestedReparsePoint -Path $targetPath
                if ($linkedPath) {
                    $skippedUninstall = $true
                    if ($linkedPath -eq $targetPath) {
                        if ($DryRun) {
                            Write-Host "   [DRY RUN] Would skip symlinked path (leaving link and target intact): $targetPath" -ForegroundColor Yellow
                        } else {
                            Write-Host "   [SKIPPED] Leaving symlinked path untouched: $targetPath" -ForegroundColor Yellow
                        }
                    } else {
                        if ($DryRun) {
                            Write-Host "   [DRY RUN] Would skip directory containing symlinked path (leaving links and targets intact): $targetPath (found: $linkedPath)" -ForegroundColor Yellow
                        } else {
                            Write-Host "   [SKIPPED] Leaving directory containing symlinked path untouched: $targetPath (found: $linkedPath)" -ForegroundColor Yellow
                        }
                    }
                } elseif ($DryRun) {
                    Write-Host "   [DRY RUN] Would remove: $targetPath" -ForegroundColor DarkGray
                } else {
                    Remove-Item -LiteralPath $targetPath -Recurse -Force
                    Write-Host "   Removed: $targetPath" -ForegroundColor Green
                }
            } else {
                Write-Host "   Not present: $targetPath" -ForegroundColor DarkGray
            }
        }

        $manifestPath = Get-ManifestPath -HomeDir $HomeDir -Target $target
        if ($DryRun) {
            if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
                Write-Host "   [DRY RUN] Would remove manifest: $manifestPath" -ForegroundColor DarkGray
            }
        } else {
            Remove-Manifest -HomeDir $HomeDir -Target $target
        }
    }

    if ($skippedUninstall) {
        Write-Host ""
        Write-Host "One or more symlinked paths were left untouched. Remove the symlink manually if you want to remove it." -ForegroundColor Yellow
    }
    Write-OverlapNotice -HomeDir $HomeDir -ActiveTargets $SelectedTargets -SkillNames @($checkedSkills.ToArray()) -IsUninstall
    Write-Host ""
    Write-Host "Done." -ForegroundColor Green
    return
}

$SourceInfo = Get-SkillSourceRoot -RepoSlug $Repo -RefName $Branch
try {
    $SkillsRoot = Join-Path $SourceInfo.Root "skills"
    $SkillNames = @(Get-RepoSkillNames -RepoRoot $SourceInfo.Root)

    if ($SkillNames.Count -eq 0) {
        throw "No skills found under $SkillsRoot"
    }

    Write-Host ""
    Write-Host ($(if ($DryRun) { "[DRY RUN] Installing" } else { "Installing" }) + " user-level skills: $($SkillNames -join ', ')") -ForegroundColor Cyan

    $Summary = New-Object System.Collections.Generic.List[object]
    $SkippedAny = $false

    foreach ($target in $SelectedTargets) {
        $info = Get-TargetInfo -Target $target -HomeDir $HomeDir
        Write-Host ""
        Write-Host "-> $($info.Label)" -ForegroundColor White

        $installedForTarget = New-Object System.Collections.Generic.List[string]
        foreach ($skill in $SkillNames) {
            $srcSkillDir = Join-Path $SkillsRoot $skill
            $srcSkillMd = Join-Path $srcSkillDir "SKILL.md"
            $parsed = Parse-SkillDocument -SkillMdPath $srcSkillMd

            if ($info.Kind -eq "command") {
                $dstFile = Join-Path $info.BaseDir "$skill.md"
                $exists = Test-Path -LiteralPath $dstFile
                $verb = if ($exists) { "Would update" } else { "Would install" }
                $action = if ($exists) { "Updated" } else { "Installed" }
                $yamlDesc = ConvertTo-YamlDoubleQuoted -Text $parsed.Description
                $commandText = "---`ndescription: $yamlDesc`n---`n`n$($parsed.Body)"

                if (Test-IsReparsePoint -Path $dstFile) {
                    Write-Host "   [SKIPPED] Refusing to overwrite symlinked file: $dstFile" -ForegroundColor Yellow
                    $SkippedAny = $true
                    continue
                }

                if ($DryRun) {
                    Write-Host "   [DRY RUN] ${verb}: $dstFile" -ForegroundColor DarkGray
                } else {
                    Ensure-Directory -Path $info.BaseDir
                    [System.IO.File]::WriteAllText($dstFile, $commandText, $Utf8NoBom)
                    Write-Host "   ${action}: $dstFile" -ForegroundColor Green
                    $installedForTarget.Add($skill)
                }
            } else {
                $dstSkillDir = Join-Path $info.BaseDir $skill
                $dstSkillMd = Join-Path $dstSkillDir "SKILL.md"
                $exists = Test-Path -LiteralPath $dstSkillDir
                $verb = if ($exists) { "Would update" } else { "Would install" }
                $action = if ($exists) { "Updated" } else { "Installed" }
                $agentFiles = @(if ($info.Kind -eq "codex-skill") {
                    Get-CodexAgentFiles -SrcSkillDir $srcSkillDir
                })

                if (Test-IsReparsePoint -Path $dstSkillDir) {
                    Write-Host "   [SKIPPED] Refusing to overwrite symlinked directory: $dstSkillDir" -ForegroundColor Yellow
                    $SkippedAny = $true
                    continue
                }

                $linkedTarget = $null
                if (Test-IsReparsePoint -Path $dstSkillMd) {
                    $linkedTarget = $dstSkillMd
                } elseif ($agentFiles.Count -gt 0) {
                    $dstAgentsDir = Join-Path $dstSkillDir "agents"
                    if (Test-IsReparsePoint -Path $dstAgentsDir) {
                        $linkedTarget = $dstAgentsDir
                    } else {
                        foreach ($entry in $agentFiles) {
                            $hit = Find-ReparsePointInRelativePath -BaseDir $dstAgentsDir -RelativePath $entry.Relative
                            if ($hit) {
                                $linkedTarget = $hit
                                break
                            }
                        }
                    }
                }
                if ($linkedTarget) {
                    Write-Host "   [SKIPPED] Refusing to overwrite symlinked path: $linkedTarget" -ForegroundColor Yellow
                    $SkippedAny = $true
                    continue
                }

                if ($DryRun) {
                    Write-Host "   [DRY RUN] ${verb}: $dstSkillMd" -ForegroundColor DarkGray
                    foreach ($entry in $agentFiles) {
                        Write-Host "   [DRY RUN] ${verb}: $dstSkillDir\agents\$($entry.Relative)" -ForegroundColor DarkGray
                    }
                } else {
                    Ensure-Directory -Path $dstSkillDir
                    [System.IO.File]::WriteAllText($dstSkillMd, $parsed.NormalizedSkillMd, $Utf8NoBom)
                    if ($agentFiles.Count -gt 0) {
                        Copy-CodexAgentFiles -DstSkillDir $dstSkillDir -AgentFiles $agentFiles
                    }
                    Write-Host "   ${action}: $dstSkillDir" -ForegroundColor Green
                    $installedForTarget.Add($skill)
                }
            }
        }

        if ($DryRun) {
            Write-Host "   [DRY RUN] Would record manifest: $(Get-ManifestPath -HomeDir $HomeDir -Target $target)" -ForegroundColor DarkGray
        } elseif ($installedForTarget.Count -gt 0) {
            Save-ManifestSkills -HomeDir $HomeDir -Target $target -Skills @($installedForTarget.ToArray())
        }

        $Summary.Add(@{
            Info   = $info
            Skills = @($installedForTarget.ToArray())
        })
    }

    Write-Host ""
    if ($DryRun) {
        Write-Host "Dry run complete. No files were changed." -ForegroundColor Yellow
    } else {
        Write-Host "Setup complete! Installed at user level (available across all projects, manual-only):" -ForegroundColor Green
        foreach ($entry in $Summary) {
            $entrySkills = @($entry.Skills)
            if ($entrySkills.Count -eq 0) {
                Write-Host ("  - {0}: none installed (symlinked paths skipped)" -f $entry.Info.Label)
            } else {
                $prefix = if ($entry.Info.Kind -eq "codex-skill") { "$" } else { "/" }
                $hint = ($entrySkills | ForEach-Object { "${prefix}$_" }) -join ", "
                if ($entry.Info.Kind -eq "codex-skill") { $hint += " (or /skills)" }
                Write-Host ("  - {0}: {1}" -f $entry.Info.Label, $hint)
            }
        }
        if ($SkippedAny) {
            Write-Host ""
            Write-Host "One or more symlinked paths were left untouched. Remove the symlink first if you want this installer to manage it." -ForegroundColor Yellow
        }
        Write-OverlapNotice -HomeDir $HomeDir -ActiveTargets $SelectedTargets -SkillNames $SkillNames
        if ($SelectedTargets -contains "copilot") {
            Write-Host ""
            Write-Host "VS Code tip: If the commands do not appear right away, reload the VS Code window" -ForegroundColor DarkGray
            Write-Host "and confirm Agent Skills are enabled (setting: chat.useAgentSkills)." -ForegroundColor DarkGray
        }
        if ($SelectedTargets -contains "codex") {
            Write-Host ""
            Write-Host "Codex tip: Codex replaced custom /slash markdown files with skills." -ForegroundColor DarkGray
            Write-Host "Invoke them explicitly via `$<name> (e.g. `$plan-feature / `$review-plan / `$review-code / `$fix-review / `$write-tech-design / `$write-security-report) or the /skills menu." -ForegroundColor DarkGray
        }
        if ($SelectedTargets -contains "antigravity") {
            Write-Host ""
            Write-Host "Antigravity tip: Both the Antigravity App and VS Code extension share ~/.gemini/config/skills/." -ForegroundColor DarkGray
            Write-Host "Run /skills reload or start a new chat if the slash commands do not appear immediately." -ForegroundColor DarkGray
        }
    }
} finally {
    if ($SourceInfo.IsTemp -and (Test-Path -LiteralPath $SourceInfo.TempDir)) {
        Remove-Item -LiteralPath $SourceInfo.TempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
