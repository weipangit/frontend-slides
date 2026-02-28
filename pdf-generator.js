#!/usr/bin/env node
/**
 * pdf-generator.js
 * Convert web pages or local HTML files (including frontend-slides presentations)
 * to PDF using Playwright + Chromium.
 *
 * Usage:
 *   node pdf-generator.js <url-or-file> [options]
 *
 * Examples:
 *   node pdf-generator.js my-slides.html
 *   node pdf-generator.js https://example.com -o output.pdf
 *   node pdf-generator.js my-slides.html --slides --landscape
 */

// Resolve playwright: prefer local install, fall back to global
let playwrightMod;
try {
  playwrightMod = require('playwright');
} catch {
  playwrightMod = require('/opt/node22/lib/node_modules/playwright');
}
const { chromium } = playwrightMod;
const path = require('path');
const fs = require('fs');

// ─── CLI Argument Parsing ────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = argv.slice(2);
  const opts = {
    input: null,
    output: null,
    format: 'A4',          // paper size
    landscape: false,
    margin: '1cm',
    slides: false,         // slide-by-slide mode for presentations
    waitMs: 1000,          // ms to wait after page load
    scale: 1,
    printBackground: true,
    noSandbox: true,
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--help' || a === '-h') {
      printHelp();
      process.exit(0);
    } else if (a === '--landscape' || a === '-l') {
      opts.landscape = true;
    } else if (a === '--slides' || a === '-s') {
      opts.slides = true;
    } else if (a === '--no-background') {
      opts.printBackground = false;
    } else if ((a === '--output' || a === '-o') && args[i + 1]) {
      opts.output = args[++i];
    } else if ((a === '--format' || a === '-f') && args[i + 1]) {
      opts.format = args[++i];
    } else if ((a === '--margin' || a === '-m') && args[i + 1]) {
      opts.margin = args[++i];
    } else if ((a === '--wait' || a === '-w') && args[i + 1]) {
      opts.waitMs = parseInt(args[++i], 10);
    } else if ((a === '--scale') && args[i + 1]) {
      opts.scale = parseFloat(args[++i]);
    } else if (!a.startsWith('--') && !opts.input) {
      opts.input = a;
    }
  }

  return opts;
}

function printHelp() {
  console.log(`
pdf-generator — Convert web pages & HTML slides to PDF

USAGE
  node pdf-generator.js <input> [options]

INPUT
  A file path (./my-slides.html) or a URL (https://example.com)

OPTIONS
  -o, --output <file>     Output PDF path (default: <input-name>.pdf)
  -f, --format <size>     Paper size: A4, A3, Letter, Legal, Tabloid (default: A4)
  -l, --landscape         Landscape orientation
  -m, --margin <size>     Page margin e.g. "1cm", "10mm", "0" (default: 1cm)
  -s, --slides            Slide mode: resize viewport to each slide & capture page-by-page
  -w, --wait <ms>         Extra wait time after load for animations (default: 1000)
      --scale <n>         PDF scale factor 0.1–2 (default: 1)
      --no-background     Omit background graphics
  -h, --help              Show this help

EXAMPLES
  node pdf-generator.js presentation.html --slides --landscape -o deck.pdf
  node pdf-generator.js report.html -f Letter -m 2cm -o report.pdf
  node pdf-generator.js https://example.com -o example.pdf
`);
}

// ─── Paper Sizes (in pixels at 96dpi) ───────────────────────────────────────

const PAPER_SIZES = {
  A4:      { width: 794,  height: 1123 },
  A3:      { width: 1123, height: 1587 },
  Letter:  { width: 816,  height: 1056 },
  Legal:   { width: 816,  height: 1344 },
  Tabloid: { width: 1056, height: 1632 },
};

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs(process.argv);

  if (!opts.input) {
    console.error('Error: No input file or URL specified.\nRun with --help for usage.');
    process.exit(1);
  }

  // Resolve local files to file:// URLs
  let url = opts.input;
  let inputName = opts.input;
  if (!url.startsWith('http://') && !url.startsWith('https://') && !url.startsWith('file://')) {
    const absPath = path.resolve(url);
    if (!fs.existsSync(absPath)) {
      console.error(`Error: File not found: ${absPath}`);
      process.exit(1);
    }
    url = `file://${absPath}`;
    inputName = path.basename(absPath, path.extname(absPath));
  } else {
    // For remote URLs, derive a name from the URL
    try {
      inputName = new URL(url).hostname.replace(/\./g, '_');
    } catch {}
  }

  // Default output name
  if (!opts.output) {
    opts.output = `${inputName}.pdf`;
  }

  const paper = PAPER_SIZES[opts.format] || PAPER_SIZES['A4'];
  const vpWidth  = opts.landscape ? paper.height : paper.width;
  const vpHeight = opts.landscape ? paper.width  : paper.height;

  console.log(`\n📄 pdf-generator`);
  console.log(`   Input   : ${opts.input}`);
  console.log(`   Output  : ${opts.output}`);
  console.log(`   Format  : ${opts.format}${opts.landscape ? ' (landscape)' : ''}`);
  console.log(`   Margin  : ${opts.margin}`);
  console.log(`   Mode    : ${opts.slides ? 'slides (per-slide capture)' : 'standard (full page)'}`);
  console.log('');

  const browser = await chromium.launch({
    args: opts.noSandbox ? ['--no-sandbox', '--disable-setuid-sandbox'] : [],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: vpWidth, height: vpHeight },
    });

    const page = await context.newPage();

    // Navigate and wait for content
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });

    // Extra wait for CSS animations / JS-driven content
    if (opts.waitMs > 0) {
      await page.waitForTimeout(opts.waitMs);
    }

    if (opts.slides) {
      await generateSlidePDF(page, opts, vpWidth, vpHeight);
    } else {
      await generateStandardPDF(page, opts);
    }

    console.log(`✅ PDF saved to: ${path.resolve(opts.output)}`);
  } finally {
    await browser.close();
  }
}

// ─── Standard Mode: full-page PDF ───────────────────────────────────────────

async function generateStandardPDF(page, opts) {
  const marginValue = opts.margin;
  await page.pdf({
    path: opts.output,
    format: opts.format,
    landscape: opts.landscape,
    printBackground: opts.printBackground,
    scale: opts.scale,
    margin: {
      top: marginValue,
      right: marginValue,
      bottom: marginValue,
      left: marginValue,
    },
  });
}

// ─── Slide Mode: per-slide capture for single-page-app presentations ─────────
//
// Works with frontend-slides HTML output (sections with class "slide").
// For each slide we:
//  1. Navigate to that slide
//  2. Wait for reveal animations
//  3. Capture a full-viewport screenshot
// Then we stitch all screenshots into a PDF using Playwright's PDF API
// with a viewport-sized paper (no margins).

async function generateSlidePDF(page, opts, vpWidth, vpHeight) {
  // Try to detect slide elements
  const slideCount = await page.evaluate(() => {
    // Support common slide selectors used by frontend-slides skill
    const selectors = [
      '.slide',
      'section[class*="slide"]',
      '.slide-container > *',
      'section',
    ];
    for (const sel of selectors) {
      const els = document.querySelectorAll(sel);
      if (els.length > 1) return els.length;
    }
    return 0;
  });

  if (slideCount === 0) {
    console.log('  ⚠  No slides detected — falling back to standard PDF mode.');
    return generateStandardPDF(page, opts);
  }

  console.log(`  Found ${slideCount} slide(s). Capturing each...`);

  // Determine the slide selector that worked
  const slideSelector = await page.evaluate(() => {
    const selectors = ['.slide', 'section[class*="slide"]', 'section'];
    for (const sel of selectors) {
      if (document.querySelectorAll(sel).length > 1) return sel;
    }
    return '.slide';
  });

  const tmpDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pdf-slides-'));
  const screenshotPaths = [];

  try {
    for (let i = 0; i < slideCount; i++) {
      process.stdout.write(`  Capturing slide ${i + 1}/${slideCount}...\r`);

      // Navigate to slide via keyboard or JS
      await page.evaluate(({ idx, sel }) => {
        const slides = document.querySelectorAll(sel);
        if (!slides[idx]) return;

        // Hide all slides, show only current (works for most single-page decks)
        slides.forEach((s, j) => {
          s.style.display = j === idx ? '' : 'none';
        });

        // Also try scrollIntoView for scroll-based layouts
        slides[idx].scrollIntoView({ behavior: 'instant' });
      }, { idx: i, sel: slideSelector });

      await page.waitForTimeout(300); // allow reveal animations

      const imgPath = path.join(tmpDir, `slide-${String(i).padStart(4, '0')}.png`);
      await page.screenshot({ path: imgPath, fullPage: false });
      screenshotPaths.push(imgPath);
    }
    process.stdout.write('\n');

    // Build a PDF from screenshots using a fresh page
    console.log('  Assembling PDF from screenshots...');
    await buildPDFFromScreenshots(page.context(), screenshotPaths, opts, vpWidth, vpHeight);
  } finally {
    // Cleanup temp screenshots
    screenshotPaths.forEach(p => { try { fs.unlinkSync(p); } catch {} });
    try { fs.rmdirSync(tmpDir); } catch {}
  }
}

async function buildPDFFromScreenshots(context, imgPaths, opts, vpWidth, vpHeight) {
  const page = await context.newPage();

  // Build a simple HTML page that lays out all screenshots as print pages
  const imgDataURIs = imgPaths.map(p => {
    const data = fs.readFileSync(p);
    return `data:image/png;base64,${data.toString('base64')}`;
  });

  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { background: #000; }
  .page {
    width: ${vpWidth}px;
    height: ${vpHeight}px;
    overflow: hidden;
    page-break-after: always;
    break-after: page;
  }
  .page:last-child { page-break-after: avoid; break-after: avoid; }
  .page img { width: 100%; height: 100%; object-fit: cover; display: block; }
  @media print {
    .page { page-break-after: always; break-after: page; }
    .page:last-child { page-break-after: avoid; break-after: avoid; }
  }
</style>
</head>
<body>
${imgDataURIs.map(src => `<div class="page"><img src="${src}"></div>`).join('\n')}
</body>
</html>`;

  await page.setContent(html, { waitUntil: 'networkidle' });

  await page.pdf({
    path: opts.output,
    width: `${vpWidth}px`,
    height: `${vpHeight}px`,
    printBackground: true,
    margin: { top: '0', right: '0', bottom: '0', left: '0' },
  });

  await page.close();
}

// ─── Run ─────────────────────────────────────────────────────────────────────

main().catch(err => {
  console.error('Fatal error:', err.message);
  process.exit(1);
});
