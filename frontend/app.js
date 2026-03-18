// ── Config ─────────────────────────────────────────────────────────────────
const PRINTER_WIDTH = 576; // dots (80mm)
const API_BASE = (location.protocol === 'file:') ? 'http://localhost:3001' : '';

// ── State ──────────────────────────────────────────────────────────────────
let currentTab = 'photo'; // 'photo' or 'maori'
let originalImage = null;   
let currentBrightness = 0;
let currentContrast = 0;
let currentThreshold = 128;
let currentPrinterBuffer = null; // Buffer for the printer

// Māori word state
let kupuData = null; // { word, translation, examples: [] }

let usbDevice = null;
let usbEndpoint = null;

// ── Element references ─────────────────────────────────────────────────────
const uploadZone    = document.getElementById('uploadZone');
const fileInput     = document.getElementById('fileInput');
const previewCanvas = document.getElementById('previewCanvas');
const emptyReceipt  = document.getElementById('emptyReceipt');
const printBtn      = document.getElementById('printBtn');
const printBtnText  = document.getElementById('printBtnText');
const connectUsbBtn = document.getElementById('connectUsbBtn');
const testPrintBtn  = document.getElementById('testPrintBtn');
const usbStatusText = document.getElementById('usbStatusText');
const dimsText      = document.getElementById('dimsText');
const previewSub    = document.getElementById('previewSubtitle');
const statusDot     = document.getElementById('statusDot');
const statusText    = document.getElementById('statusText');
const toast         = document.getElementById('toast');

// Adjustments
const adjustCard        = document.getElementById('adjustCard');
const brightnessSlider  = document.getElementById('brightness');
const contrastSlider    = document.getElementById('contrast');
const thresholdSlider   = document.getElementById('threshold');
const brightnessVal     = document.getElementById('brightnessVal');
const contrastVal       = document.getElementById('contrastVal');
const thresholdVal      = document.getElementById('thresholdVal');
const resetBtn          = document.getElementById('resetBtn');

// Māori Tab elements
const fetchWordBtn   = document.getElementById('fetchWordBtn');
const wordStatusArea = document.getElementById('wordStatusArea');

const ctx = previewCanvas.getContext('2d', { willReadFrequently: true });

// ── Toast ──────────────────────────────────────────────────────────────────
let toastTimer = null;
function showToast(msg, type = 'info', duration = 3500) {
  if (toastTimer) clearTimeout(toastTimer);
  toast.textContent = msg;
  toast.className = `toast ${type} show`;
  toastTimer = setTimeout(() => { toast.className = 'toast'; }, duration);
}

// ── Tabs Logic ─────────────────────────────────────────────────────────────
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    // UI toggle
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    btn.classList.add('active');
    
    currentTab = btn.getAttribute('data-tab');
    document.getElementById(`tab-${currentTab}`).classList.add('active');

    // Hide adjustments card if not on photo tab
    adjustCard.style.display = currentTab === 'photo' ? 'block' : 'none';

    // Rerender the active preview
    if (currentTab === 'photo') {
      previewSub.textContent = 'Live photo preview (576 dots wide)';
      renderPhotoPreview();
    } else {
      previewSub.textContent = 'Māori Word layout (576 dots wide)';
      renderKupuPreview();
    }
    updatePrintBtnState();
  });
});

// ── WebUSB Connection ──────────────────────────────────────────────────────
connectUsbBtn.addEventListener('click', async () => {
  try {
    usbDevice = await navigator.usb.requestDevice({ filters: [{ vendorId: 0x04b8 }] });
    await usbDevice.open();
    if (usbDevice.configuration === null) await usbDevice.selectConfiguration(1);
    await usbDevice.claimInterface(0);

    const iface = usbDevice.configuration.interfaces[0].alternate;
    const endpoint = iface.endpoints.find(e => e.direction === 'out');
    if (!endpoint) throw new Error('No OUT endpoint found on this printer.');
    
    usbEndpoint = endpoint.endpointNumber;

    usbStatusText.innerHTML = `✅ Connected: ${usbDevice.productName}`;
    usbStatusText.style.color = 'var(--success)';
    connectUsbBtn.style.display = 'none';
    statusDot.className = 'status-dot online';
    statusText.textContent = 'USB Hardware Linked';
    
    updatePrintBtnState();
    showToast('Printer connected natively via WebUSB!', 'success');

  } catch (err) {
    console.error(err);
    if (err.name !== 'NotFoundError') {
      showToast(`USB Error: ${err.message}`, 'error', 6000);
    }
  }
});

// ── Upload Handling (Photo Tab) ────────────────────────────────────────────
uploadZone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', e => handleFile(e.target.files[0]));

uploadZone.addEventListener('dragover', e => { e.preventDefault(); uploadZone.classList.add('drag-over'); });
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag-over'));
uploadZone.addEventListener('drop', e => {
  e.preventDefault();
  uploadZone.classList.remove('drag-over');
  handleFile(e.dataTransfer.files[0]);
});

function handleFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    showToast('Please upload a valid image file', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = e => {
    const img = new Image();
    img.onload = () => {
      originalImage = img;
      uploadZone.classList.add('has-image');
      uploadZone.querySelector('.upload-primary').textContent = file.name;
      uploadZone.querySelector('.upload-secondary').textContent = `${img.width} × ${img.height}px`;
      if (currentTab === 'photo') renderPhotoPreview();
      updatePrintBtnState();
      showToast('Image loaded', 'success');
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

// ── Māori Word Fetching (Māori Tab) ────────────────────────────────────────
fetchWordBtn.addEventListener('click', async () => {
  fetchWordBtn.disabled = true;
  wordStatusArea.innerHTML = '⏳ Scraping daily word from kupu.maori.nz...';
  
  try {
    const res = await fetch(`${API_BASE}/api/kupu-o-te-ra`);
    if (!res.ok) throw new Error(`Server returned ${res.status}`);
    const data = await res.json();
    
    if (data.error) throw new Error(data.error);
    
    kupuData = data;
    wordStatusArea.innerHTML = `✅ Fetched: <strong>${data.word}</strong>`;
    
    if (currentTab === 'maori') renderKupuPreview();
    updatePrintBtnState();
    showToast('Dict scraped successfully!', 'success');
    
  } catch (err) {
    wordStatusArea.innerHTML = `❌ Error: ${err.message}`;
    showToast('Failed to fetch word', 'error');
  } finally {
    fetchWordBtn.disabled = false;
  }
});

// ── Canvas Layout & Render Engines ─────────────────────────────────────────

// Processes the canvas data entirely to a 1-bit ESC/POS buffer
function packCanvasToPrinterBuffer(pw, ph) {
  const imageData = ctx.getImageData(0, 0, pw, ph);
  const data = imageData.data;
  
  const byteWidth = Math.ceil(pw / 8);
  const oneBitBuf = new Uint8Array(byteWidth * ph);

  for (let i = 0; i < pw * ph; i++) {
    // Text/images drawn in black are 0 (or close to 0) in RGB
    // If it's pure white, the R channel is 255
    const isDark = data[i * 4] < 128;
    
    if (isDark) {
      const x = i % pw;
      const y = Math.floor(i / pw);
      const byteIdx = (y * byteWidth) + Math.floor(x / 8);
      oneBitBuf[byteIdx] |= (0x80 >> (x % 8));
    }
  }
  return buildEscPosImage(oneBitBuf, pw, ph);
}

function renderPhotoPreview() {
  if (!originalImage) {
    previewCanvas.style.display = 'none';
    emptyReceipt.style.display = 'block';
    return;
  }

  const scale = PRINTER_WIDTH / originalImage.width;
  const pw = PRINTER_WIDTH;
  const ph = Math.round(originalImage.height * scale);

  previewCanvas.width  = pw;
  previewCanvas.height = ph;

  // Draw scaled image
  ctx.filter = `brightness(${1 + currentBrightness / 100}) contrast(${1 + currentContrast / 100})`;
  ctx.drawImage(originalImage, 0, 0, pw, ph);
  ctx.filter = 'none';

  const imageData = ctx.getImageData(0, 0, pw, ph);
  const data = imageData.data;

  // Grayscale pass
  const gray = new Float32Array(pw * ph);
  for (let i = 0; i < pw * ph; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }

  // Floyd-Steinberg error diffusion
  const threshold = currentThreshold;
  for (let y = 0; y < ph; y++) {
    for (let x = 0; x < pw; x++) {
      const idx = y * pw + x;
      const old = gray[idx];
      const nw = old < threshold ? 0 : 255;
      gray[idx] = nw;
      const err = old - nw;

      if (x + 1 < pw)               gray[idx + 1]      += err * 7 / 16;
      if (y + 1 < ph && x > 0)      gray[idx + pw - 1] += err * 3 / 16;
      if (y + 1 < ph)               gray[idx + pw]     += err * 5 / 16;
      if (y + 1 < ph && x + 1 < pw) gray[idx + pw + 1] += err * 1 / 16;
    }
  }

  for (let i = 0; i < pw * ph; i++) {
    const v = gray[i] < 128 ? 0 : 255;
    data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);

  currentPrinterBuffer = packCanvasToPrinterBuffer(pw, ph);

  previewCanvas.style.display = 'block';
  emptyReceipt.style.display  = 'none';
  dimsText.textContent = `${pw} × ${ph} px · ${Math.round(ph * 0.125)} mm tall on 80mm paper`;
}

function renderKupuPreview() {
  if (!kupuData) {
    previewCanvas.style.display = 'none';
    emptyReceipt.style.display = 'block';
    return;
  }

  const pw = PRINTER_WIDTH;
  const ph = 600; // We'll crop this later based on actual text height

  previewCanvas.width = pw;
  previewCanvas.height = ph;

  // Fill white background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, pw, ph);

  // Layout settings
  const marginX = 40;
  let cursorY = 80;

  // Draw Header
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'center';
  ctx.font = 'bold 36px "Inter", sans-serif';
  ctx.fillText('Kupu o te Rā', pw / 2, cursorY);
  
  cursorY += 20;
  ctx.beginPath();
  ctx.moveTo(marginX, cursorY);
  ctx.lineTo(pw - marginX, cursorY);
  ctx.lineWidth = 4;
  ctx.stroke();
  
  cursorY += 80;

  // Draw Specific Word (Bold & Large)
  ctx.font = 'bold 64px "Inter", sans-serif';
  wrapText(ctx, kupuData.word, pw / 2, cursorY, pw - marginX*2, 70, true);
  cursorY += 60;

  // Draw Translation (Italic & lighter)
  ctx.font = 'italic 32px "Inter", sans-serif';
  wrapText(ctx, kupuData.translation, pw / 2, cursorY, pw - marginX*2, 40, true);
  cursorY += 60;
  
  ctx.beginPath();
  ctx.moveTo(pw/2 - 100, cursorY);
  ctx.lineTo(pw/2 + 100, cursorY);
  ctx.lineWidth = 2;
  ctx.stroke();
  cursorY += 60;

  // Draw Examples (Left aligned, smaller)
  ctx.textAlign = 'left';
  if (kupuData.examples && kupuData.examples.length > 0) {
    kupuData.examples.forEach(ex => {
      ctx.font = '24px "Inter", sans-serif';
      const linesAdded = wrapText(ctx, `• ${ex}`, marginX, cursorY, pw - marginX*2, 36, false);
      cursorY += (linesAdded * 36) + 30; // Spacing between examples
    });
  } else {
    ctx.font = 'italic 24px "Inter", sans-serif';
    ctx.fillText('No examples found.', marginX, cursorY);
    cursorY += 40;
  }

  // Footer Branding
  cursorY += 40;
  ctx.textAlign = 'center';
  ctx.font = '20px "JetBrains Mono", monospace';
  ctx.fillText('Source: kupu.maori.nz', pw/2, cursorY);
  
  cursorY += 60; // Final padding

  // Crop the canvas to the final height
  const finalHeight = cursorY;
  const printImgData = ctx.getImageData(0, 0, pw, finalHeight);
  previewCanvas.height = finalHeight;
  ctx.putImageData(printImgData, 0, 0);

  currentPrinterBuffer = packCanvasToPrinterBuffer(pw, finalHeight);

  previewCanvas.style.display = 'block';
  emptyReceipt.style.display  = 'none';
  dimsText.textContent = `${pw} × ${finalHeight} px · ${Math.round(finalHeight * 0.125)} mm tall on 80mm paper`;
}

// Helper to wrap canvas text
function wrapText(context, text, x, y, maxWidth, lineHeight, isCentered) {
  const words = text.split(' ');
  let line = '';
  let linesDrawn = 1;

  for(let n = 0; n < words.length; n++) {
    const testLine = line + words[n] + ' ';
    const metrics = context.measureText(testLine);
    const testWidth = metrics.width;
    
    if (testWidth > maxWidth && n > 0) {
      context.fillText(line, x, y);
      line = words[n] + ' ';
      y += lineHeight;
      linesDrawn++;
    } else {
      line = testLine;
    }
  }
  context.fillText(line, x, y);
  return linesDrawn;
}

// ── ESC/POS Compile ────────────────────────────────────────────────────────
function buildEscPosImage(oneBitArray, width, height) {
  const bytesPerRow = Math.ceil(width / 8);
  const xL = bytesPerRow & 0xFF;
  const xH = (bytesPerRow >> 8) & 0xFF;
  const yL = height & 0xFF;
  const yH = (height >> 8) & 0xFF;

  const header = new Uint8Array([
    0x1B, 0x40,                             // Init
    0x1D, 0x76, 0x30, 0x00, xL, xH, yL, yH  // Raster image
  ]);
  const footer = new Uint8Array([ 0x1B, 0x64, 0x04, 0x1D, 0x56, 0x42, 0x00 ]);

  const payload = new Uint8Array(header.length + oneBitArray.length + footer.length);
  payload.set(header, 0);
  payload.set(oneBitArray, header.length);
  payload.set(footer, header.length + oneBitArray.length);
  return payload;
}

// ── Sliders ────────────────────────────────────────────────────────────────
function updateSliderTrack(slider) {
  const min = +slider.min, max = +slider.max, val = +slider.value;
  const pct = ((val - min) / (max - min)) * 100;
  slider.style.background = `linear-gradient(to right, var(--accent) 0%, var(--accent) ${pct}%, var(--border) ${pct}%)`;
}
brightnessSlider.addEventListener('input', () => { currentBrightness = +brightnessSlider.value; brightnessVal.textContent = currentBrightness > 0 ? `+${currentBrightness}` : currentBrightness; updateSliderTrack(brightnessSlider); if(currentTab==='photo') renderPhotoPreview(); });
contrastSlider.addEventListener('input',   () => { currentContrast   = +contrastSlider.value;   contrastVal.textContent   = currentContrast > 0 ? `+${currentContrast}` : currentContrast;     updateSliderTrack(contrastSlider);   if(currentTab==='photo') renderPhotoPreview(); });
thresholdSlider.addEventListener('input',  () => { currentThreshold  = +thresholdSlider.value;  thresholdVal.textContent  = currentThreshold;                                                  updateSliderTrack(thresholdSlider);  if(currentTab==='photo') renderPhotoPreview(); });

resetBtn.addEventListener('click', () => {
  brightnessSlider.value = 0; currentBrightness = 0; brightnessVal.textContent = '0';
  contrastSlider.value   = 0; currentContrast   = 0; contrastVal.textContent   = '0';
  thresholdSlider.value  = 128; currentThreshold = 128; thresholdVal.textContent = '128';
  [brightnessSlider, contrastSlider, thresholdSlider].forEach(updateSliderTrack);
  if(currentTab==='photo') renderPhotoPreview();
  showToast('Adjustments reset', 'info');
});

// ── Print Button State ─────────────────────────────────────────────────────
function updatePrintBtnState() {
  const hasPrinter = !!usbDevice;
  let hasContent = false;
  if (currentTab === 'photo') {
    hasContent = !!originalImage && !!currentPrinterBuffer;
  } else {
    hasContent = !!kupuData && !!currentPrinterBuffer;
  }
  printBtn.disabled = !(hasPrinter && hasContent);
  testPrintBtn.disabled = !hasPrinter;
}

// ── Test Print ─────────────────────────────────────────────────────────────
testPrintBtn.addEventListener('click', async () => {
  if (!usbDevice) return;
  testPrintBtn.disabled = true;
  testPrintBtn.textContent = '⏳ Sending test…';
  try {
    const enc = new TextEncoder();
    const line = (txt) => new Uint8Array([...enc.encode(txt), 0x0A]);
    const divider = line('--------------------------------');

    const payload = new Uint8Array([
      0x1B, 0x40, 0x1B, 0x61, 0x01, 0x1B, 0x21, 0x30, // Init + Double size
      ...line('RECEIPT ART'),
      0x1B, 0x21, 0x00, // Normal size
      ...line('-- WEBUSB TEST --'),
      ...divider,
      0x1B, 0x64, 0x04, 0x1D, 0x56, 0x42, 0x00 // Cut
    ]);
    await usbDevice.transferOut(usbEndpoint, payload);
    showToast('✅ Test print sent via USB!', 'success', 5000);
  } catch (err) {
    showToast(`❌ Test failed: ${err.message}`, 'error');
  } finally {
    testPrintBtn.disabled = false;
    testPrintBtn.innerHTML = '<span>🧪</span> Send Test Print';
  }
});

// ── Print Execution ────────────────────────────────────────────────────────
printBtn.addEventListener('click', async () => {
  if (!usbDevice || !currentPrinterBuffer) return;
  printBtn.classList.add('loading');
  printBtnText.textContent = 'Printing...';

  try {
    await usbDevice.transferOut(usbEndpoint, currentPrinterBuffer);
    showToast('✅ Printed perfectly via WebUSB!', 'success', 5000);
    printBtnText.textContent = '✓ PRINTED!';
    setTimeout(() => { printBtnText.textContent = 'PRINT RECEIPT'; }, 3000);
  } catch (err) {
    console.error(err);
    if (err.message.includes('disconnected')) {
      usbDevice = null;
      usbStatusText.innerHTML = 'Disconnected';
      usbStatusText.style.color = 'var(--text-hint)';
      connectUsbBtn.style.display = 'block';
      statusDot.className = 'status-dot offline';
      statusText.textContent = 'Printer disconnected';
      updatePrintBtnState();
    }
    showToast(`❌ Print failed: ${err.message}`, 'error', 7000);
    printBtnText.textContent = 'PRINT RECEIPT';
  } finally {
    printBtn.classList.remove('loading');
  }
});

// ── Init ───────────────────────────────────────────────────────────────────
[brightnessSlider, contrastSlider, thresholdSlider].forEach(updateSliderTrack);
// Ensure adjust card starts visible
adjustCard.style.display = 'block';
statusDot.className = 'status-dot';
statusText.textContent = 'Hardware access ready';
