import { createSignatureStudio } from './signer.js';

const $ = (id) => document.getElementById(id);

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function wireDropzone(zoneId, inputId, onFile) {
  const zone = $(zoneId);
  const input = $(inputId);
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('dragover');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('dragover');
    if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]);
  });
  input.addEventListener('change', (e) => {
    if (e.target.files[0]) onFile(e.target.files[0]);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  const signer = createSignatureStudio();

  // --- Main Tab Switching ---
  function switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.id === `tab-${tabName}`);
    });
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // --- TAB 1: PDF -> WORD ---
  let p2wFile = null;

  function updateLetterheadGuides() {
    const enabled = $('p2wLetterhead').checked;
    const hVal = Number($('headerPct').value);
    const fVal = Number($('footerPct').value);

    $('headerPctVal').textContent = `${hVal}%`;
    $('footerPctVal').textContent = `${fVal}%`;
    $('p2wLetterheadControls').classList.toggle('hidden', !enabled);
    $('p2wGuideTag').textContent = enabled ? 'Letterhead Lock ON' : 'Standard Mode';

    const hOverlay = $('headerOverlay');
    const fOverlay = $('footerOverlay');
    hOverlay.classList.toggle('hidden', !enabled || hVal === 0);
    fOverlay.classList.toggle('hidden', !enabled || fVal === 0);
    hOverlay.style.height = `${hVal}%`;
    fOverlay.style.height = `${fVal}%`;
  }

  $('p2wLetterhead').addEventListener('change', updateLetterheadGuides);
  $('headerPct').addEventListener('input', updateLetterheadGuides);
  $('footerPct').addEventListener('input', updateLetterheadGuides);

  async function handleP2wFile(file) {
    p2wFile = file;
    $('p2wFileName').textContent = file.name;
    $('p2wConvertBtn').disabled = false;
    $('p2wStatus').textContent = 'Analyzing PDF & generating Page 1 preview...';
    $('p2wStatus').classList.remove('error');

    try {
      const fd1 = new FormData();
      fd1.append('file', file);
      const inspectRes = await fetch('/api/pdf/inspect', { method: 'POST', body: fd1 });
      const info = await inspectRes.json();
      if (!inspectRes.ok) throw new Error(info.detail || 'Invalid PDF file.');

      const badge = $('p2wMetaBadge');
      badge.classList.remove('hidden');
      badge.textContent = info.ocr_recommended
        ? `${info.pages} page(s) detected • Scanned pages found (${info.scanned_pages}) — Auto OCR will run.`
        : `${info.pages} page(s) detected • Clean digital PDF ready for layout conversion.`;

      const fd2 = new FormData();
      fd2.append('file', file);
      fd2.append('page', '1');
      fd2.append('dpi', '120');
      const prevRes = await fetch('/api/pdf/render-page', { method: 'POST', body: fd2 });
      if (prevRes.ok) {
        const blob = await prevRes.blob();
        const img = $('p2wPreviewImg');
        if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
        const url = URL.createObjectURL(blob);
        img.src = url;
        img.dataset.url = url;
        $('p2wPreviewStage').querySelector('.placeholder-text').classList.add('hidden');
        $('p2wPageFrame').classList.remove('hidden');
        updateLetterheadGuides();
      }
      $('p2wStatus').textContent = '';
    } catch (err) {
      $('p2wStatus').textContent = err.message;
      $('p2wStatus').classList.add('error');
    }
  }

  wireDropzone('p2wDropzone', 'p2wFile', handleP2wFile);

  $('p2wConvertBtn').addEventListener('click', async () => {
    if (!p2wFile) return;
    $('p2wConvertBtn').disabled = true;
    $('p2wStatus').textContent = 'Converting PDF to Word (OCR & layout reconstruction may take a few seconds)...';
    $('p2wStatus').classList.remove('error');

    try {
      const fd = new FormData();
      fd.append('file', p2wFile);
      fd.append('letterhead_mode', String($('p2wLetterhead').checked));
      fd.append('header_pct', $('headerPct').value);
      fd.append('footer_pct', $('footerPct').value);
      fd.append('first_page_only', String($('firstPageOnly').checked));
      fd.append('ocr_mode', $('p2wOcrMode').value);

      const res = await fetch('/api/convert/pdf-to-word', { method: 'POST', body: fd });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Conversion failed.');
      }

      const ocrUsed = res.headers.get('X-OCR-Used') === 'true';
      const lhLocked = res.headers.get('X-Letterhead-Locked') === 'true';
      const blob = await res.blob();
      const outName = `${p2wFile.name.replace(/\.pdf$/i, '')}.docx`;
      triggerDownload(blob, outName);

      const notes = [];
      if (ocrUsed) notes.push('OCR applied');
      if (lhLocked) notes.push('Letterhead locked in Word Header/Footer');
      $('p2wStatus').textContent = `Downloaded ${outName}${notes.length ? ` (${notes.join(' + ')})` : ''}.`;
    } catch (err) {
      $('p2wStatus').textContent = err.message;
      $('p2wStatus').classList.add('error');
    } finally {
      $('p2wConvertBtn').disabled = false;
    }
  });

  // --- TAB 2: WORD -> PDF ---
  let w2pFile = null;
  let lastConvertedPdfFile = null;

  function handleW2pFile(file) {
    w2pFile = file;
    $('w2pFileName').textContent = file.name;
    $('w2pConvertBtn').disabled = false;
    $('w2pNextStep').classList.add('hidden');
    $('w2pStatus').textContent = '';
  }

  wireDropzone('w2pDropzone', 'w2pFile', handleW2pFile);

  $('w2pConvertBtn').addEventListener('click', async () => {
    if (!w2pFile) return;
    $('w2pConvertBtn').disabled = true;
    $('w2pStatus').textContent = 'Rendering Word document via LibreOffice...';
    $('w2pStatus').classList.remove('error');

    try {
      const fd = new FormData();
      fd.append('file', w2pFile);
      const res = await fetch('/api/convert/word-to-pdf', { method: 'POST', body: fd });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Word-to-PDF conversion failed.');
      }
      const blob = await res.blob();
      const outName = `${w2pFile.name.replace(/\.(docx?|odt|rtf)$/i, '')}.pdf`;
      lastConvertedPdfFile = new File([blob], outName, { type: 'application/pdf' });
      triggerDownload(blob, outName);

      $('w2pStatus').textContent = `Downloaded ${outName} with layout preserved.`;
      $('w2pNextStep').classList.remove('hidden');
    } catch (err) {
      $('w2pStatus').textContent = err.message;
      $('w2pStatus').classList.add('error');
    } finally {
      $('w2pConvertBtn').disabled = false;
    }
  });

  $('w2pDownloadAgainBtn').addEventListener('click', () => {
    if (lastConvertedPdfFile) triggerDownload(lastConvertedPdfFile, lastConvertedPdfFile.name);
  });

  $('sendToSignBtn').addEventListener('click', async () => {
    if (!lastConvertedPdfFile) return;
    switchTab('signpdf');
    await signer.loadPdfForSigning(lastConvertedPdfFile);
  });

  // Also allow drop on Sign PDF zone
  wireDropzone('signDropzone', 'signPdfFile', (file) => signer.loadPdfForSigning(file));
});