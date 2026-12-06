/**
 * 给上传的头像生成小尺寸缩略图（2026-11-19）
 *
 * 为什么需要：
 *   站长的头像原图 246KB，但顶栏只显示 32px —— 每开一页都要拉这 246KB。
 *   全班 50 人一起用，这一张图就要传 12MB。
 *   缩略图 128px 大约 4~6KB，顶栏、成员列表、论坛都用它，个人主页再用原图。
 *
 * 用 Windows 自带的 .NET（System.Drawing），不装任何第三方库。
 *
 * 用法：
 *   node tools/make_avatar_thumbs.js            扫描并补生成缺失的缩略图
 *   node tools/make_avatar_thumbs.js --force    全部重生成
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const UPLOAD_ROOT = process.env.UPLOAD_ROOT || path.join(ROOT, 'public', 'uploads');
const AV_DIR = path.join(UPLOAD_ROOT, 'avatars');
const SIZE = 128;
const FORCE = process.argv.includes('--force');

/* 用 PowerShell 调 .NET 缩放：等比缩到长边 SIZE，输出 jpg 质量 82 */
const PS = `
param([string]$src, [string]$dst, [int]$size)
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($src)
try {
  $w = $img.Width; $h = $img.Height
  $scale = [Math]::Min($size / $w, $size / $h)
  if ($scale -gt 1) { $scale = 1 }
  $nw = [int][Math]::Round($w * $scale); $nh = [int][Math]::Round($h * $scale)
  $bmp = New-Object System.Drawing.Bitmap $nw, $nh
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.DrawImage($img, 0, 0, $nw, $nh)
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $ep = New-Object System.Drawing.Imaging.EncoderParameters 1
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 82
  $bmp.Save($dst, $codec, $ep)
  $g.Dispose(); $bmp.Dispose()
  Write-Output "$nw x $nh"
} finally { $img.Dispose() }
`;

const psFile = path.join(ROOT, 'tools', '_thumb.ps1');
fs.writeFileSync(psFile, PS, 'utf8');

if (!fs.existsSync(AV_DIR)) {
  console.log('没有头像目录：' + AV_DIR);
  process.exit(0);
}

const files = fs.readdirSync(AV_DIR).filter(f => /\.(jpe?g|png|webp)$/i.test(f) && !/-thumb\./i.test(f));
console.log('头像原图 ' + files.length + ' 个，目标缩略 ' + SIZE + 'px\n');

let made = 0, skipped = 0, savedFrom = 0, savedTo = 0;

for (const f of files) {
  const src = path.join(AV_DIR, f);
  const ext = path.extname(f);
  const dst = path.join(AV_DIR, f.replace(new RegExp(ext + '$'), '-thumb.jpg'));

  const srcSize = fs.statSync(src).size;
  if (!FORCE && fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= fs.statSync(src).mtimeMs) {
    skipped++;
    continue;
  }
  try {
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psFile, src, dst, String(SIZE)],
      { stdio: 'pipe', timeout: 30000 });
    const dstSize = fs.statSync(dst).size;
    savedFrom += srcSize; savedTo += dstSize;
    made++;
    console.log('  ✓ ' + f + '  ' + (srcSize / 1024).toFixed(0) + 'KB → ' +
      (dstSize / 1024).toFixed(1) + 'KB（' + Math.round(100 - dstSize / srcSize * 100) + '% 省）');
  } catch (e) {
    console.log('  ✗ ' + f + ' 失败：' + String(e.message || e).split('\n')[0]);
  }
}

try { fs.unlinkSync(psFile); } catch (e) {}

console.log('\n生成 ' + made + ' 个，跳过 ' + skipped + ' 个（已是最新）');
if (made) {
  console.log('合计：' + (savedFrom / 1024).toFixed(0) + 'KB → ' + (savedTo / 1024).toFixed(0) + 'KB，省 ' +
    Math.round(100 - savedTo / savedFrom * 100) + '%');
}
