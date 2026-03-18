const express = require('express');
const cors = require('cors');
const sharp = require('sharp');
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const cheerio = require('cheerio'); // Add cheerio

// Use dynamic import for node-fetch to solve CommonJS/ESM errors with node-fetch@3
const fetch = (...args) => import('node-fetch').then(({default: fetch}) => fetch(...args));

const app = express();
const PORT = 3001;

app.use(cors());
app.use(express.json({ limit: '50mb' }));

// Serve the frontend from the sibling /frontend folder
const frontendPath = path.join(__dirname, '..', 'frontend');
app.use(express.static(frontendPath));

// ─── ESC/POS Helpers ──────────────────────────────────────────────────────────

// Printer paper width in pixels (80mm paper = 576 dots at 203dpi)
const PRINTER_WIDTH = 576;

/**
 * Floyd-Steinberg dithering on a grayscale Uint8Array.
 * Modifies the array in-place and returns a 1-bit result buffer.
 */
function floydSteinberg(gray, width, height) {
  const pixels = new Float32Array(gray); // work in float for error diffusion
  const out = Buffer.alloc(Math.ceil(width / 8) * height, 0);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const old = pixels[idx];
      const nw = old < 128 ? 0 : 255;
      pixels[idx] = nw;
      const err = old - nw;

      if (x + 1 < width)                pixels[idx + 1]         += err * 7 / 16;
      if (y + 1 < height && x > 0)      pixels[idx + width - 1] += err * 3 / 16;
      if (y + 1 < height)               pixels[idx + width]     += err * 5 / 16;
      if (y + 1 < height && x + 1 < width) pixels[idx + width + 1] += err * 1 / 16;

      // Set bit in output buffer (1 = black dot on thermal printer)
      if (nw === 0) {
        const byteIdx = y * Math.ceil(width / 8) + Math.floor(x / 8);
        out[byteIdx] |= (0x80 >> (x % 8));
      }
    }
  }
  return out;
}

/**
 * Build raw ESC/POS bytes for a 1-bit raster image.
 */
function buildEscPosImage(oneBitBuffer, width, height) {
  const chunks = [];

  // ESC @ — Initialize printer
  chunks.push(Buffer.from([0x1B, 0x40]));

  // GS v 0 — Raster bit image command
  // Format: GS v 0 m xL xH yL yH <data>
  // m = 0 (normal density)
  // xL xH = bytes per row (width in bits, rounded up to nearest byte)
  // yL yH = number of rows (height)
  const bytesPerRow = Math.ceil(width / 8);
  const xL = bytesPerRow & 0xFF;
  const xH = (bytesPerRow >> 8) & 0xFF;
  const yL = height & 0xFF;
  const yH = (height >> 8) & 0xFF;

  chunks.push(Buffer.from([0x1D, 0x76, 0x30, 0x00, xL, xH, yL, yH]));
  chunks.push(oneBitBuffer);

  // Feed 4 lines then cut
  chunks.push(Buffer.from([0x1B, 0x64, 0x04])); // ESC d 4 — feed 4 lines
  chunks.push(Buffer.from([0x1D, 0x56, 0x42, 0x00])); // GS V 66 0 — partial cut

  return Buffer.concat(chunks);
}

// ─── Shared: Send raw bytes bypassing Windows Spooler via SMB ──────────────

/**
 * Sends a raw byte buffer directly to the printer using a network SMB share.
 * This completely bypasses the Windows Printer Driver and Spooler interpretation,
 * fixing issues where Epson drivers swallow RAW ESC/POS commands.
 */
function sendRawToPrinter(printerName, buffer) {
  return new Promise((resolve, reject) => {
    const tmpFile = path.join(os.tmpdir(), `receipt_raw_${Date.now()}.bin`);
    fs.writeFileSync(tmpFile, buffer);

    // Default to the EPSON share name the user just set up
    const sharePath = '\\\\localhost\\EPSON';

    // Using traditional MS-DOS binary copy to push bytes straight to the share port
    const cmd = `cmd.exe /c "copy /b "${tmpFile}" "${sharePath}""`;

    exec(cmd, (err, stdout, stderr) => {
      try { fs.unlinkSync(tmpFile); } catch (_) {}
      
      if (err) {
        return reject(new Error(`SMB Copy failed. Make sure printer is shared as 'EPSON'. Details: ${stderr || err.message}`));
      }
      resolve('SMB Print OK');
    });
  });
}

// ─── Māori Word of the Day API Scraper ─────────────────────────────────────

app.get('/api/kupu-o-te-ra', async (req, res) => {
  try {
    // 1. Fetch homepage to get today's specific word link
    const homeRes = await fetch('https://kupu.maori.nz/');
    if (!homeRes.ok) throw new Error(`Failed to fetch kupu.maori.nz: ${homeRes.statusText}`);
    const homeHtml = await homeRes.text();
    const $home = cheerio.load(homeHtml);

    // Kupu O Te Ra is under an h1 "Kupu o te Rā" and usually right after is an a tag pointing to ShowKupu.aspx
    let wordHref = null;
    $home('a').each((i, el) => {
      const href = $home(el).attr('href');
      // Look for the specific word link in the Kupu o te Ra section
      if (href && href.includes('ShowKupu.aspx?kupu=')) {
        if (!wordHref) wordHref = href; // take the first one
      }
    });

    if (!wordHref) {
      return res.status(404).json({ error: 'Could not locate today’s word link on homepage.' });
    }

    const wordUrl = `https://kupu.maori.nz/${wordHref}`;

    // 2. Fetch the specific word page
    const wordRes = await fetch(wordUrl);
    if (!wordRes.ok) throw new Error(`Failed to fetch word page: ${wordRes.statusText}`);
    const wordHtml = await wordRes.text();
    const $ = cheerio.load(wordHtml);

    // 3. Extract the parts
    // Title is usually in h1
    const word = $('h1').first().text().trim() || 'Unknown';
    // Translation is usually in h2 right below it
    const translation = $('h2').first().text().trim() || '';

    // The rest of the content is in paragraph or div blocks. Filter out irrelevant stuff
    const examples = [];
    $('.kupu-content, p, .translation, .kupu').each((i, el) => {
      const text = $(el).text().trim().replace(/\s+/g, ' ');
      // Filter out meta-text, links to pdfs, or repeat titles
      if (
        text &&
        text !== word &&
        text !== translation &&
        !text.includes('Download the PDF') &&
        !text.includes('Another name for') &&
        !text.includes('Learn more about') &&
        text.length > 5 &&
        text.length < 300
      ) {
        if (!examples.includes(text)) {
          examples.push(text);
        }
      }
    });

    res.json({
      word,
      translation,
      examples: examples.slice(0, 3) // Return at most 3 clear example sentences
    });

  } catch (error) {
    console.error('Kupu Scraping error:', error);
    res.status(500).json({ error: 'Failed to scrape Māori Word of the Day: ' + error.message });
  }
});


app.get('/printers', (req, res) => {
  // Use PowerShell to get printer list on Windows
  exec('powershell -Command "Get-Printer | Select-Object -ExpandProperty Name | ConvertTo-Json"',
    (err, stdout, stderr) => {
      if (err) {
        // Fallback: return empty list
        return res.json({ printers: [] });
      }
      try {
        let parsed = JSON.parse(stdout.trim());
        if (!Array.isArray(parsed)) parsed = [parsed];
        res.json({ printers: parsed });
      } catch (e) {
        res.json({ printers: [] });
      }
    }
  );
});

// ─── Test Print Endpoint ─────────────────────────────────────────────────────

app.post('/test-print', async (req, res) => {
  const { printerName } = req.body;
  if (!printerName) return res.status(400).json({ error: 'Missing printerName' });

  // Build a minimal ESC/POS text-only payload — no image processing at all
  const line  = (txt) => Buffer.from(txt + '\n', 'ascii');
  const divider = Buffer.from('--------------------------------\n', 'ascii');

  const payload = Buffer.concat([
    Buffer.from([0x1B, 0x40]),          // ESC @ — initialize
    Buffer.from([0x1B, 0x61, 0x01]),    // ESC a 1 — center align
    Buffer.from([0x1B, 0x21, 0x30]),    // ESC ! — double width+height
    line('RECEIPT ART'),
    Buffer.from([0x1B, 0x21, 0x00]),    // normal size
    line('-- TEST PRINT --'),
    divider,
    Buffer.from([0x1B, 0x61, 0x00]),    // left align
    line(`Printer : ${printerName}`),
    line(`Time    : ${new Date().toLocaleString()}`),
    line(`Server  : Node.js OK`),
    divider,
    Buffer.from([0x1B, 0x61, 0x01]),    // center
    line('If you can read this, the'),
    line('printer connection works!'),
    Buffer.from([0x1B, 0x64, 0x04]),    // feed 4 lines
    Buffer.from([0x1D, 0x56, 0x42, 0x00]), // partial cut
  ]);

  console.log(`[test-print] Sending to: ${printerName} (${payload.length} bytes)`);

  try {
    await sendRawToPrinter(printerName, payload);
    res.json({ success: true, message: 'Test print sent!' });
  } catch (e) {
    console.error('[test-print] Error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Print Endpoint ──────────────────────────────────────────────────────────

app.post('/print', async (req, res) => {
  const { image, printerName, brightness = 0, contrast = 0 } = req.body;

  if (!image || !printerName) {
    return res.status(400).json({ error: 'Missing image or printerName' });
  }

  try {
    const base64Data = image.replace(/^data:image\/\w+;base64,/, '');
    const imageBuffer = Buffer.from(base64Data, 'base64');

    let pipeline = sharp(imageBuffer)
      .resize(PRINTER_WIDTH, null, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 1 } })
      .grayscale();

    const a = 1 + (contrast / 100);
    const b = brightness * 255 / 100;
    if (a !== 1 || b !== 0) pipeline = pipeline.linear(a, b);

    const { data: grayData, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
    const { width, height } = info;

    const oneBitBuf  = floydSteinberg(grayData, width, height);
    const escposBytes = buildEscPosImage(oneBitBuf, width, height);

    console.log(`[print] Image ${width}x${height} → ${escposBytes.length} ESC/POS bytes → ${printerName}`);

    await sendRawToPrinter(printerName, escposBytes);
    res.json({ success: true, message: 'Printed successfully!', dims: { width, height } });

  } catch (e) {
    console.error('[print] Error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`\n✅ Receipt Art Print Server running at http://localhost:${PORT}`);
  console.log(`   GET  /printers   — list available Windows printers`);
  console.log(`   POST /test-print — send a text-only test page`);
  console.log(`   POST /print      — send an image to printer\n`);
});
