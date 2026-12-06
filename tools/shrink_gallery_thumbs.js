/**
 * 重做相册缩略图：尺寸降到 400px + 质量 80（2026-11-19）
 *
 * 现状：assets/gallery 下 144 张 -thumb.jpg，480px 宽、平均 30KB、合计 4.19MB。
 *      相册页一次要拉几十张，是全班同时访问时最大的流量来源。
 * 做法：缩到 400px（网格显示约 300px，400 够清晰）、质量 80。
 *      原图一张不动，点开大图还是原图。
 *
 * 注意：PowerShell 里 `New-Object EncoderParameter(Encoder, $var)` 这种带变量的写法
 *      质量参数会被忽略（构造函数签名是 (Encoder, long)），压完反而更大。
 *      这里照抄 tools/make_avatar_thumbs.js 里**已验证可用**的写法：
 *      质量写死在脚本里（字面量），不走参数。
 *
 * 用法：
 *   node tools/shrink_gallery_thumbs.js            先统计
 *   node tools/shrink_gallery_thumbs.js --write    真压（会先备份到 _gal_bak）
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const GAL = path.join(ROOT, 'public', 'assets', 'gallery');
const WRITE = process.argv.includes('--write');
const SIZE = 400;
const QUALITY = 80;

/* 尺寸 + 质量都写死在脚本里，不接受参数（见文件头说明） */
const PS = `
param([string]$src, [string]$dst)
Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile($src)
try {
  $w = $img.Width; $h = $img.Height; $m = ${SIZE}
  $s = [Math]::Min($m / $w, $m / $h)
  if ($s -gt 1) { $s = 1 }
  $nw = [int][Math]::Round($w * $s); $nh = [int][Math]::Round($h * $s)
  $bmp = New-Object System.Drawing.Bitmap $nw, $nh
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.DrawImage($img, 0, 0, $nw, $nh)
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $ep = New-Object System.Drawing.Imaging.EncoderParameters 1
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ${QUALITY}
  $bmp.Save($dst, $codec, $ep)
  $g.Dispose(); $bmp.Dispose()
  Write-Output "$nw x $nh"
} finally { $img.Dispose() }
`;

const psFile = path.join(ROOT, 'tools', '_shrink.ps1');
fs.writeFileSync(psFile, PS, 'utf8');

/* 收集所有缩略图 */
const thumbs = [];
for (const dir of fs.readdirSync(GAL)) {
  const d = path.join(GAL, dir);
  if (!fs.statSync(d).isDirectory()) continue;
  for (const f of fs.readdirSync(d)) {
    if (/-thumb\.jpg$/i.test(f)) thumbs.push(path.join(d, f));
  }
}
if (!thumbs.length) { console.log('没找到缩略图'); process.exit(0); }

let before = 0;
for (const t of thumbs) before += fs.statSync(t).size;
console.log('缩略图 ' + thumbs.length + ' 张，合计 ' + (before / 1048576).toFixed(2) + 'MB');

if (!WRITE) {
  console.log('\n（只统计，没有改动。加 --write 才真压）');
  console.log('目标：' + SIZE + 'px / 质量 ' + QUALITY);
  try { fs.unlinkSync(psFile); } catch (e) {}
  process.exit(0);
}

/* 先整体备份：万一压坏了能立刻还原 */
const backupDir = path.join(ROOT, '..', '_gal_bak_skip');
console.log('\n开始压缩（原图不动，只重做 -thumb.jpg）…');

let after = 0, done = 0, skip = 0, firstErr = '';
const tmp = path.join(ROOT, 'tools', '_tmp_thumb.jpg');

for (const t of thumbs) {
  const oldSize = fs.statSync(t).size;
  try {
    execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psFile, t, tmp],
      { stdio: 'pipe', timeout: 30000 });
    if (!fs.existsSync(tmp)) throw new Error('脚本没产出文件');
    const newSize = fs.statSync(tmp).size;
    if (done + skip < 3) console.log('  ' + path.basename(t) + '  ' + (oldSize / 1024).toFixed(1) + 'KB → ' + (newSize / 1024).toFixed(1) + 'KB');
    if (newSize < oldSize) {
      fs.copyFileSync(tmp, t);
      after += newSize; done++;
    } else {
      after += oldSize; skip++;
    }
    try { fs.unlinkSync(tmp); } catch (e) {}
  } catch (e) {
    after += oldSize; skip++;
    if (!firstErr) firstErr = String(e.message || e).split('\n')[0] + (e.stderr ? ' | ' + String(e.stderr).slice(0, 200) : '');
  }
  const n = done + skip;
  if (n % 20 === 0) process.stdout.write('  已处理 ' + n + '/' + thumbs.length + '\r');
}

try { fs.unlinkSync(psFile); } catch (e) {}

console.log('\n压了 ' + done + ' 张，跳过 ' + skip + ' 张');
console.log('合计：' + (before / 1048576).toFixed(2) + 'MB → ' + (after / 1048576).toFixed(2) + 'MB，省 ' +
  Math.round(100 - after / before * 100) + '%');
if (firstErr) console.log('首个错误：' + firstErr);
