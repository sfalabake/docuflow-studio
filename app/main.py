import json
import os
import shutil
import tempfile
from pathlib import Path

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from app.converter import (
    inspect_pdf,
    pdf_to_word,
    render_pdf_page_png,
    sign_pdf,
    word_to_pdf,
)

MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB limit

app = FastAPI(title="DocuFlow Studio API", version="1.0.0")


async def _save_upload(upload: UploadFile, dest_dir: str, allowed_exts: tuple[str, ...]) -> str:
    ext = Path(upload.filename or "").suffix.lower()
    if ext not in allowed_exts:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{ext}'. Allowed: {', '.join(allowed_exts)}",
        )
    content = await upload.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds 25 MB upload limit.")
    if len(content) == 0:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    safe_name = f"input{ext}"
    out_path = os.path.join(dest_dir, safe_name)
    with open(out_path, "wb") as f:
        f.write(content)
    return out_path


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/pdf/inspect")
async def api_inspect_pdf(file: UploadFile = File(...)):
    tmp_dir = tempfile.mkdtemp(prefix="inspect_")
    try:
        pdf_path = await _save_upload(file, tmp_dir, (".pdf",))
        info = inspect_pdf(pdf_path)
        info["filename"] = file.filename
        return info
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Could not read PDF: {exc}")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


@app.post("/api/pdf/render-page")
async def api_render_page(
    file: UploadFile = File(...),
    page: int = Form(1),
    dpi: int = Form(130),
):
    tmp_dir = tempfile.mkdtemp(prefix="render_")
    try:
        pdf_path = await _save_upload(file, tmp_dir, (".pdf",))
        png_bytes = render_pdf_page_png(pdf_path, page_number=page, dpi=min(200, max(72, dpi)))
        return Response(content=png_bytes, media_type="image/png")
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Page preview failed: {exc}")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


@app.post("/api/convert/pdf-to-word")
async def api_pdf_to_word(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    letterhead_mode: bool = Form(False),
    header_pct: float = Form(16.0),
    footer_pct: float = Form(10.0),
    first_page_only: bool = Form(True),
    ocr_mode: str = Form("auto"),
):
    tmp_dir = tempfile.mkdtemp(prefix="p2w_")
    try:
        pdf_path = await _save_upload(file, tmp_dir, (".pdf",))
        stem = Path(file.filename or "document").stem
        out_docx = os.path.join(tmp_dir, f"{stem}.docx")

        meta = pdf_to_word(
            pdf_path=pdf_path,
            out_docx=out_docx,
            letterhead_mode=letterhead_mode,
            header_pct=header_pct,
            footer_pct=footer_pct,
            first_page_only=first_page_only,
            ocr_mode=ocr_mode,
        )

        background_tasks.add_task(shutil.rmtree, tmp_dir, True)
        return FileResponse(
            out_docx,
            media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            filename=f"{stem}.docx",
            headers={
                "X-OCR-Used": str(meta["ocr_used"]).lower(),
                "X-Letterhead-Locked": str(meta["letterhead_locked"]).lower(),
                "X-Page-Count": str(meta["pages"]),
            },
        )
    except HTTPException:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"PDF-to-Word conversion failed: {exc}")


@app.post("/api/convert/word-to-pdf")
async def api_word_to_pdf(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
):
    tmp_dir = tempfile.mkdtemp(prefix="w2p_")
    try:
        docx_path = await _save_upload(file, tmp_dir, (".docx", ".doc", ".odt", ".rtf"))
        stem = Path(file.filename or "document").stem
        out_pdf = word_to_pdf(docx_path, tmp_dir)

        background_tasks.add_task(shutil.rmtree, tmp_dir, True)
        return FileResponse(
            out_pdf,
            media_type="application/pdf",
            filename=f"{stem}.pdf",
        )
    except HTTPException:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"Word-to-PDF conversion failed: {exc}")


@app.post("/api/pdf/sign")
async def api_sign_pdf(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    placements: str = Form(...),
):
    tmp_dir = tempfile.mkdtemp(prefix="sign_")
    try:
        pdf_path = await _save_upload(file, tmp_dir, (".pdf",))
        parsed = json.loads(placements)
        stem = Path(file.filename or "document").stem
        out_pdf = os.path.join(tmp_dir, f"{stem}_signed.pdf")

        sign_pdf(pdf_path, out_pdf, parsed)

        background_tasks.add_task(shutil.rmtree, tmp_dir, True)
        return FileResponse(
            out_pdf,
            media_type="application/pdf",
            filename=f"{stem}_signed.pdf",
        )
    except HTTPException:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    except Exception as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail=f"PDF signing failed: {exc}")


# Serve Frontend Static Files (mounted last so /api/* routes take priority)
app.mount("/", StaticFiles(directory="static", html=True), name="static")