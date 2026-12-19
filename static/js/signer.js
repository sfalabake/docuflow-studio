const $ = (id) => document.getElementById(id);

export function createSignatureStudio() {
  let pdfFile = null;
  let totalPages = 0;
  let currentPage = 1;
  let activeSigMode = 'draw';
  let placements = []; // { id, page, xPct, yPct, wPct, hPct, dataUrl }
  let uploadedImg = null;
  let hasDrawn = false;

  // --- Draw Pad ---
  const drawCanvas = $('drawCanvas');
  const drawCtx = drawCanvas.getContext('2d');
  let drawing = false;

  function getCanvasPos(canvas, e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  drawCanvas.addEventListener('pointerdown', (e) => {
    drawing = true;
    hasDrawn = true;
    drawCanvas.setPointerCapture(e.pointerId);
    const { x, y } = getCanvasPos(drawCanvas, e);
    drawCtx.beginPath();
    drawCtx.moveTo(x, y);
  });

  drawCanvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const { x, y } = getCanvasPos(drawCanvas, e);
    drawCtx.lineTo(x, y);
    drawCtx.strokeStyle = $('inkColor').value;
    drawCtx.lineWidth = 2.8;
    drawCtx.lineCap = 'round';
    drawCtx.lineJoin = 'round';
    drawCtx.stroke();
  });

  const endDraw = () => { drawing = false; };
  drawCanvas.addEventListener('pointerup', endDraw);
  drawCanvas.addEventListener('pointercancel', endDraw);

  $('clearDrawBtn').addEventListener('click', () => {
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    hasDrawn = false;
  });

  // --- Type Pad ---
  const typeCanvas = $('typeCanvas');
  const typeCtx = typeCanvas.getContext('2d');

  function renderTypedSig() {
    const text = $('typeSigInput').value.trim();
    typeCtx.clearRect(0, 0, typeCanvas.width, typeCanvas.height);
    if (!text) return;
    typeCtx.fillStyle = $('inkColor').value;
    typeCtx.font = $('typeSigFont').value;
    typeCtx.textAlign = 'center';
    typeCtx.textBaseline = 'middle';
    typeCtx.fillText(text, typeCanvas.width / 2, typeCanvas.height / 2, typeCanvas.width - 20);
  }
  $('typeSigInput').addEventListener('input', renderTypedSig);
  $('typeSigFont').addEventListener('change', renderTypedSig);
  $('inkColor').addEventListener('change', renderTypedSig);

  // --- Upload Signature with Auto White Background Removal ---
  const uploadCanvas = $('uploadCanvas');
  const uploadCtx = uploadCanvas.getContext('2d');

  function renderUploadedSig() {
    uploadCtx.clearRect(0, 0, uploadCanvas.width, uploadCanvas.height);
    if (!uploadedImg) return;
    const scale = Math.min(uploadCanvas.width / uploadedImg.width, uploadCanvas.height / uploadedImg.height);
    const w = uploadedImg.width * scale;
    const h = uploadedImg.height * scale;
    const x = (uploadCanvas.width - w) / 2;
    const y = (uploadCanvas.height - h) / 2;
    uploadCtx.drawImage(uploadedImg, x, y, w, h);

    if ($('removeBgCheck').checked) {
      const imgData = uploadCtx.getImageData(0, 0, uploadCanvas.width, uploadCanvas.height);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        if (lum > 215) d[i + 3] = 0;
      }
      uploadCtx.putImageData(imgData, 0, 0);
    }
  }

  $('uploadSigInput').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        uploadedImg = img;
        renderUploadedSig();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
  $('removeBgCheck').addEventListener('change', renderUploadedSig);

  // --- Switch Draw / Type / Upload ---
  document.querySelectorAll('.mini-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeSigMode = btn.dataset.sigmode;
      document.querySelectorAll('.mini-tab').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.sig-pane').forEach((p) => {
        p.classList.toggle('active', p.id === `sigMode-${activeSigMode}`);
      });
    });
  });

  function getActiveSigDataUrl() {
    if (activeSigMode === 'draw') {
      if (!hasDrawn) return null;
      return drawCanvas.toDataURL('image/png');
    }
    if (activeSigMode === 'type') {
      if (!$('typeSigInput').value.trim()) return null;
      renderTypedSig();
      return typeCanvas.toDataURL('image/png');
    }
    if (!uploadedImg) return null;
    return uploadCanvas.toDataURL('image/png');
  }

  function makeDateStampDataUrl() {
    const c = document.createElement('canvas');
    c.width = 240;
    c.height = 56;
    const ctx = c.getContext('2d');
    const dateStr = new Date().toLocaleDateString('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric',
    });
    ctx.strokeStyle = '#1d4ed8';
    ctx.lineWidth = 2;
    ctx.strokeRect(4, 4, 232, 48);
    ctx.fillStyle = '#1d4ed8';
    ctx.font = 'bold 20px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`SIGNED: ${dateStr}`, 120, 29);
    return c.toDataURL('image/png');
  }

  // --- Render Placed Signatures on Current Page ---
  function updateControls() {
    $('placementCount').textContent = `${placements.length} signature${placements.length === 1 ? '' : 's'} placed`;
    $('applySignBtn').disabled = !pdfFile || placements.length === 0;
    $('placeSigBtn').disabled = !pdfFile;
    $('placeDateBtn').disabled = !pdfFile;
    $('prevPageBtn').disabled = currentPage <= 1;
    $('nextPageBtn').disabled = currentPage >= totalPages;
    $('pageIndicator').textContent = `Page ${currentPage} / ${totalPages}`;
  }

  function renderOverlays() {
    const layer = $('sigOverlayLayer');
    layer.innerHTML = '';
    const pageItems = placements.filter((p) => p.page === currentPage);

    pageItems.forEach((item) => {
      const box = document.createElement('div');
      box.className = 'placed-sig';
      box.style.left = `${item.xPct}%`;
      box.style.top = `${item.yPct}%`;
      box.style.width = `${item.wPct}%`;
      box.style.height = `${item.hPct}%`;

      box.innerHTML = `
        <img src="${item.dataUrl}" alt="Placed signature">
        <button type="button" class="sig-del" aria-label="Remove signature">&times;</button>
        <span class="sig-resize" title="Drag to resize"></span>
      `;

      box.querySelector('.sig-del').addEventListener('click', (e) => {
        e.stopPropagation();
        placements = placements.filter((p) => p.id !== item.id);
        renderOverlays();
        updateControls();
      });

      // Drag Move
      box.addEventListener('pointerdown', (e) => {
        if (e.target.classList.contains('sig-resize') || e.target.classList.contains('sig-del')) return;
        e.preventDefault();
        const frameRect = $('signPageFrame').getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const origX = item.xPct;
        const origY = item.yPct;

        const onMove = (ev) => {
          const dxPct = ((ev.clientX - startX) / frameRect.width) * 100;
          const dyPct = ((ev.clientY - startY) / frameRect.height) * 100;
          item.xPct = Math.max(0, Math.min(100 - item.wPct, origX + dxPct));
          item.yPct = Math.max(0, Math.min(100 - item.hPct, origY + dyPct));
          box.style.left = `${item.xPct}%`;
          box.style.top = `${item.yPct}%`;
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });

      // Drag Resize
      box.querySelector('.sig-resize').addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const frameRect = $('signPageFrame').getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const origW = item.wPct;
        const origH = item.hPct;

        const onMove = (ev) => {
          const dw = ((ev.clientX - startX) / frameRect.width) * 100;
          const dh = ((ev.clientY - startY) / frameRect.height) * 100;
          item.wPct = Math.max(8, Math.min(100 - item.xPct, origW + dw));
          item.hPct = Math.max(4, Math.min(100 - item.yPct, origH + dh));
          box.style.width = `${item.wPct}%`;
          box.style.height = `${item.hPct}%`;
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });

      layer.appendChild(box);
    });
  }

  async function renderCurrentPage() {
    if (!pdfFile) return;
    $('signStatus').textContent = `Rendering page ${currentPage}...`;
    $('signStatus').classList.remove('error');

    const fd = new FormData();
    fd.append('file', pdfFile);
    fd.append('page', String(currentPage));
    fd.append('dpi', '140');

    const res = await fetch('/api/pdf/render-page', { method: 'POST', body: fd });
    if (!res.ok) throw new Error('Failed to render PDF page.');
    const blob = await res.blob();
    const img = $('signPageImg');
    if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
    const url = URL.createObjectURL(blob);
    img.src = url;
    img.dataset.url = url;

    $('signPlaceholder').classList.add('hidden');
    $('signPageFrame').classList.remove('hidden');
    $('signStatus').textContent = '';
    renderOverlays();
    updateControls();
  }

  async function loadPdfForSigning(file) {
    pdfFile = file;
    placements = [];
    currentPage = 1;
    $('signFileName').textContent = file.name;
    $('signStatus').textContent = 'Inspecting PDF...';
    $('signStatus').classList.remove('error');

    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/pdf/inspect', { method: 'POST', body: fd });
      const info = await res.json();
      if (!res.ok) throw new Error(info.detail || 'Could not inspect PDF.');
      totalPages = info.pages;
      await renderCurrentPage();
    } catch (err) {
      $('signStatus').textContent = err.message;
      $('signStatus').classList.add('error');
    }
  }

  // --- Wire Signature Studio Events ---
  $('signPdfFile').addEventListener('change', (e) => {
    if (e.target.files[0]) loadPdfForSigning(e.target.files[0]);
  });

  $('prevPageBtn').addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage -= 1;
      renderCurrentPage();
    }
  });
  $('nextPageBtn').addEventListener('click', () => {
    if (currentPage < totalPages) {
      currentPage += 1;
      renderCurrentPage();
    }
  });

  $('placeSigBtn').addEventListener('click', () => {
    const dataUrl = getActiveSigDataUrl();
    if (!dataUrl) {
      $('signStatus').textContent = 'Draw, type, or upload a signature first.';
      $('signStatus').classList.add('error');
      return;
    }
    $('signStatus').textContent = 'Drag or resize the signature box on the page.';
    $('signStatus').classList.remove('error');
    placements.push({
      id: `${Date.now()}-${Math.random()}`,
      page: currentPage,
      xPct: 58,
      yPct: 74,
      wPct: 28,
      hPct: 10,
      dataUrl,
    });
    renderOverlays();
    updateControls();
  });

  $('placeDateBtn').addEventListener('click', () => {
    placements.push({
      id: `${Date.now()}-${Math.random()}`,
      page: currentPage,
      xPct: 58,
      yPct: 85,
      wPct: 24,
      hPct: 5.5,
      dataUrl: makeDateStampDataUrl(),
    });
    renderOverlays();
    updateControls();
  });

  $('clearPlacementsBtn').addEventListener('click', () => {
    placements = placements.filter((p) => p.page !== currentPage);
    renderOverlays();
    updateControls();
  });

  $('applySignBtn').addEventListener('click', async () => {
    if (!pdfFile || placements.length === 0) return;
    $('applySignBtn').disabled = true;
    $('signStatus').textContent = 'Embedding signatures into PDF...';
    $('signStatus').classList.remove('error');

    try {
      const fd = new FormData();
      fd.append('file', pdfFile);
      fd.append('placements', JSON.stringify(placements));

      const res = await fetch('/api/pdf/sign', { method: 'POST', body: fd });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Signing failed.');
      }
      const blob = await res.blob();
      const base = pdfFile.name.replace(/\.pdf$/i, '');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${base}_signed.pdf`;
      a.click();
      URL.revokeObjectURL(url);
      $('signStatus').textContent = 'Signed PDF downloaded cleanly!';
    } catch (err) {
      $('signStatus').textContent = err.message;
      $('signStatus').classList.add('error');
    } finally {
      updateControls();
    }
  });

  return { loadPdfForSigning };
}