/**
 * 开发区：从「文件路径列表」自动认出里面用了哪些编程语言。
 * ============================================================================
 * 纯函数，不连数据库 —— db.js 的存量迁移和 routes/repos.js 的每次写文件都用它。
 *
 * 为什么要单独一个文件：识别规则只有一份，压缩包上传、手动建仓库、改文件、
 * 老仓库补标签走的是同一套，不会出现「这个页面显示 Python、那个页面没显示」。
 *
 * 约定：
 *   - 只认「程序语言」标签（Python / JavaScript / Java / C++ / HTML…），
 *     README、锁文件、配置文件不算语言，避免一个包刷出十几个没用的标签。
 *   - js = JavaScript，java = Java，两者是不同语言，都会各自显示。
 *   - node_modules / .git / venv 等第三方目录整个跳过，免得把依赖的
 *     语言算成这个项目自己写的语言。
 */
'use strict';

const EXT_MAP = {
  '.py': 'Python', '.pyw': 'Python', '.ipynb': 'Python',
  '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.jsx': 'JavaScript',
  '.ts': 'TypeScript', '.tsx': 'TypeScript',
  '.java': 'Java', '.kt': 'Kotlin', '.kts': 'Kotlin', '.scala': 'Scala',
  '.c': 'C', '.h': 'C',
  '.cpp': 'C++', '.cc': 'C++', '.cxx': 'C++', '.hpp': 'C++', '.hh': 'C++', '.hxx': 'C++',
  '.cs': 'C#', '.fs': 'F#', '.vb': 'Visual Basic',
  '.go': 'Go', '.rs': 'Rust', '.rb': 'Ruby', '.php': 'PHP', '.pl': 'Perl',
  '.swift': 'Swift', '.m': 'Objective-C', '.mm': 'Objective-C',
  '.lua': 'Lua', '.r': 'R', '.rmd': 'R', '.jl': 'Julia', '.dart': 'Dart',
  '.sh': 'Shell', '.bash': 'Shell', '.zsh': 'Shell', '.fish': 'Shell',
  '.ps1': 'PowerShell', '.bat': 'Batch', '.cmd': 'Batch',
  '.sql': 'SQL',
  '.html': 'HTML', '.htm': 'HTML', '.vue': 'Vue', '.svelte': 'Svelte',
  '.css': 'CSS', '.scss': 'SCSS', '.sass': 'Sass', '.less': 'Less',
  '.tex': 'LaTeX', '.sty': 'LaTeX',
  '.asm': 'Assembly', '.s': 'Assembly', '.v': 'Verilog', '.sv': 'SystemVerilog',
  '.gd': 'GDScript', '.gradle': 'Gradle',
  '.mk': 'Makefile', 'makefile': 'Makefile', 'cmakelists.txt': 'CMake'
};

/** 这些目录里的文件是依赖 / 构建产物，不算作者自己写的代码 */
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', '__pycache__', '.pytest_cache', '.mypy_cache',
  'venv', '.venv', 'env', 'site-packages', 'dist', 'build', 'out', 'target', 'bin', 'obj',
  '.idea', '.vscode', '.next', '.nuxt', 'vendor', 'third_party', 'coverage', '.gradle',
  'cmake-build-debug', 'cmake-build-release', '.cache', 'logs'
]);

/** 这些文件名虽然带后缀，但不是源码（锁文件 / 清单 / 说明） */
const SKIP_FILES = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'cargo.lock', 'poetry.lock',
  'license', 'license.txt', 'license.md', 'readme', 'readme.md', 'changelog.md',
  '.gitignore', '.gitattributes', '.editorconfig', '.env', '.env.example',
  'docker-compose.yml', 'docker-compose.yaml'
]);

function extOf(p) {
  const name = String(p || '').split(/[\\/]/).pop().toLowerCase();
  const ext = name.includes('.') ? '.' + name.split('.').pop() : '';
  return { name, ext };
}

function shouldSkip(p) {
  const parts = String(p || '').replace(/\\/g, '/').toLowerCase().split('/');
  if (parts.some(x => SKIP_DIRS.has(x))) return true;
  const { name } = extOf(p);
  return SKIP_FILES.has(name);
}

/**
 * 主入口：传文件路径数组，返回按「出现次数多→少」排好的语言名数组。
 * @param {string[]} paths   如 ['src/main.py', 'web/app.js', 'README.md']
 * @param {string}   manual  作者手动填的语言（可含 / 、空格），会一并合入
 * @param {number}   limit   最多返回几个标签
 */
function detectLanguages(paths, manual = '', limit = 8) {
  const count = new Map();
  const add = (lang, n = 1) => {
    if (!lang) return;
    const key = String(lang).trim();
    if (!key) return;
    count.set(key, (count.get(key) || 0) + n);
  };

  for (const p of (Array.isArray(paths) ? paths : [])) {
    if (shouldSkip(p)) continue;
    const { name, ext } = extOf(p);
    const lang = EXT_MAP[name] || EXT_MAP[ext];   // 特例：Makefile / CMakeLists.txt 按整名认
    if (lang) add(lang);
  }

  // 手动填的算一票，但排在自动识别结果后面（同票时按名字排，保证结果稳定）
  for (const piece of String(manual || '').split(/[\/,，、|]+|\s{2,}/)) {
    const s = piece.trim();
    if (!s) continue;
    const canon = Object.values(EXT_MAP).find(x => x.toLowerCase() === s.toLowerCase());
    add(canon || s, 0.5);
  }

  return [...count.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))
    .slice(0, limit)
    .map(([lang]) => lang);
}

module.exports = { detectLanguages, EXT_MAP, SKIP_DIRS };
