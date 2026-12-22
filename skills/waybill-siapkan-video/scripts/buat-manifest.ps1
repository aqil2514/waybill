<#
Contoh: membuat manifest.json untuk satu folder video Waybill.

Pemakaian (PowerShell, Windows 10/11):
  .\buat-manifest.ps1 -Folder "D:\video\retailku\2026-12-14-geprek-modal-naik" -Akun retailku -Judul "Judul video"

Syarat isi folder:
  <slug>-vN.mp4          (versi tertinggi dipakai; "video-bisu" dan "-render-ulang" dilewati)
  thumbnail.jpg          (atau thumbnail.png)
  caption\<platform>.txt (youtube-shorts, tiktok, instagram-reels, facebook)

Setelah itu unggah folder ke R2 dengan manifest.json PALING AKHIR.
Skrip ini hanya membaca isi folder dan menulis manifest.json di folder itu.
#>
param(
  [Parameter(Mandatory)][string]$Folder,
  [Parameter(Mandatory)][string]$Akun,
  [Parameter(Mandatory)][string]$Judul
)

$ErrorActionPreference = "Stop"
$dir = (Resolve-Path $Folder).Path
$id  = Split-Path $dir -Leaf

# Tanggal dari awalan nama folder (YYYY-MM-DD-...). Tanpa awalan: null (dipilih nanti di Waybill).
$tanggal = $null
$slug = $id
if ($id -match '^(\d{4}-\d{2}-\d{2})-(.+)$') { $tanggal = $Matches[1]; $slug = $Matches[2] }

# MP4 versi tertinggi: <slug>-vN.mp4
$mp4 = Get-ChildItem $dir -Filter "*-v*.mp4" |
  Where-Object { $_.Name -match '-v(\d+)\.mp4$' -and $_.Name -notmatch 'bisu|render-ulang' } |
  Sort-Object { [int]([regex]::Match($_.Name, '-v(\d+)\.mp4$').Groups[1].Value) } -Descending |
  Select-Object -First 1
if (-not $mp4) { throw "Tidak ada berkas <slug>-vN.mp4 di $dir" }
$versi = [int]([regex]::Match($mp4.Name, '-v(\d+)\.mp4$').Groups[1].Value)

# Thumbnail
$thumb = @("thumbnail.jpg", "thumbnail.png") | Where-Object { Test-Path (Join-Path $dir $_) } | Select-Object -First 1
if (-not $thumb) { throw "Tidak ada thumbnail.jpg atau thumbnail.png di $dir" }

# Caption: satu entri per berkas caption\<platform>.txt
$caption = [ordered]@{}
$status  = [ordered]@{}
$capDir = Join-Path $dir "caption"
if (Test-Path $capDir) {
  foreach ($f in Get-ChildItem $capDir -Filter "*.txt" | Sort-Object Name) {
    $platform = $f.BaseName
    $caption[$platform] = "caption/$($f.Name)"
    $status[$platform]  = $null
  }
}
if ($caption.Count -eq 0) { Write-Warning "Folder caption\ kosong atau tidak ada." }

$manifest = [ordered]@{
  akun          = $Akun
  id            = $id
  slug          = $slug
  judul         = $Judul
  tanggal_rilis = $tanggal
  jam_rilis     = $null
  versi         = $versi
  mp4           = [ordered]@{
    file   = $mp4.Name
    bytes  = $mp4.Length
    sha256 = (Get-FileHash $mp4.FullName -Algorithm SHA256).Hash.ToLower()
  }
  thumbnail     = $thumb
  caption       = $caption
  status        = $status
}

# UTF-8 tanpa BOM
$json = $manifest | ConvertTo-Json -Depth 5
$out = Join-Path $dir "manifest.json"
[System.IO.File]::WriteAllText($out, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Ditulis: $out"
