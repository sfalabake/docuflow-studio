import base64
import gc
import io
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Tuple

import fitz  # PyMuPDF
import pytesseract
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Inches, Pt
from pdf2docx import Converter
from PIL import Image, ImageOps


def _bounded_matrix(rect: fitz.Rect, target_dpi: int, max_dim: int) -> fitz.Matrix:
    """Compute a safe zoom matrix that respects target DPI without exceeding max_dim pixels."""
    scale = target_dpi / 72.0
    longest = max(rect.width, rect.height, 1.0)
    if longest * scale > max_dim:
        scale = max_dim / longest
    scale = max(scale, 0.2)
    return fitz.Matrix(scale, scale)


def inspect_pdf(pdf_path: str) -> Dict[str, Any]:
    """Return page count, dimensions, and whether OCR is recommended."""
    doc = fitz.open(pdf_path)
    try:
        pages = len(doc)
        if pages == 0:
            raise ValueError("Uploaded PDF has no pages.")
        rect = doc[0].rect
        scanned_pages = 0
        for page in doc:
            text = page.get_text("text").strip()
            if len(text) < 25:
                scanned_pages += 1
        return {
            "pages": pages,
            "width": round(rect.width, 2),
            "height": round(rect.height, 2),
            "scanned_pages": scanned_pages,
            "ocr_recommended": scanned_pages > 0,
        }
    finally:
        doc.close()


def render_pdf_page_png(pdf_path: str, page_number: int = 1, dpi: int = 130) -> bytes:
    """Render a single 1-indexed PDF page as PNG bytes with safe pixel bounds."""
    doc = fitz.open(pdf_path)
    try:
        idx = max(0, min(page_number - 1, len(doc) - 1))
        page = doc[idx]
        mat = _bounded_matrix(page.rect, target_dpi=dpi, max_dim=1300)
        pix = page.get_pixmap(matrix=mat, alpha=False)
        return pix.tobytes("png")
    finally:
        doc.close()


def word_to_pdf(input_path: str, out_dir: str) -> str:
    """Convert .docx / .doc to PDF via LibreOffice Headless preserving layout & tables."""
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if not soffice:
        raise RuntimeError(
            "LibreOffice is not installed on this server. Run inside Docker or install LibreOffice."
        )

    profile_dir = tempfile.mkdtemp(prefix="lo_profile_")
    try:
        cmd = [
            soffice,
            "--headless",
            "--nologo",
            "--nofirststartwizard",
            f"-env:UserInstallation=file://{profile_dir}",
            "--convert-to",
            "pdf",
            "--outdir",
            out_dir,
            input_path,
        ]
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=120,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"Word-to-PDF failed: {proc.stderr or proc.stdout}")

        stem = Path(input_path).stem
        expected = os.path.join(out_dir, f"{stem}.pdf")
        if not os.path.exists(expected):
            pdfs = list(Path(out_dir).glob("*.pdf"))
            if not pdfs:
                raise RuntimeError("Conversion completed but no PDF output was produced.")
            return str(pdfs[0])
        return expected
    finally:
        shutil.rmtree(profile_dir, ignore_errors=True)


def _crop_letterhead_bands(
    pdf_path: str,
    header_pct: float,
    footer_pct: float,
    work_dir: str,
) -> Tuple[str | None, str | None]:
    """Crop crisp, memory-safe top letterhead & bottom footer artwork from page 1."""
    doc = fitz.open(pdf_path)
    try:
        page = doc[0]
        rect = page.rect
        h_img_path = None
        f_img_path = None

        if header_pct > 0:
            h_pts = rect.height * (header_pct / 100.0)
            clip = fitz.Rect(0, 0, rect.width, h_pts)
            mat = _bounded_matrix(clip, target_dpi=220, max_dim=1650)
            pix = page.get_pixmap(clip=clip, matrix=mat, alpha=False)
            h_img_path = os.path.join(work_dir, "letterhead_header.png")
            pix.save(h_img_path)
            del pix

        if footer_pct > 0:
            f_pts = rect.height * (footer_pct / 100.0)
            clip = fitz.Rect(0, rect.height - f_pts, rect.width, rect.height)
            mat = _bounded_matrix(clip, target_dpi=220, max_dim=1650)
            pix = page.get_pixmap(clip=clip, matrix=mat, alpha=False)
            f_img_path = os.path.join(work_dir, "letterhead_footer.png")
            pix.save(f_img_path)
            del pix

        return h_img_path, f_img_path
    finally:
        doc.close()


def _create_body_only_pdf(
    pdf_path: str,
    out_pdf: str,
    header_pct: float,
    footer_pct: float,
    first_page_only: bool,
) -> None:
    """Remove header/footer bands from PDF before pdf2docx runs so body stays clean."""
    doc = fitz.open(pdf_path)
    try:
        for idx, page in enumerate(doc):
            if first_page_only and idx > 0:
                continue
            rect = page.rect
            changed = False
            if header_pct > 0:
                h_pts = rect.height * (header_pct / 100.0)
                page.add_redact_annot(fitz.Rect(0, 0, rect.width, h_pts), fill=False)
                changed = True
            if footer_pct > 0:
                f_pts = rect.height * (footer_pct / 100.0)
                page.add_redact_annot(
                    fitz.Rect(0, rect.height - f_pts, rect.width, rect.height),
                    fill=False,
                )
                changed = True
            if changed:
                page.apply_redactions(
                    images=fitz.PDF_REDACT_IMAGE_REMOVE,
                    graphics=fitz.PDF_REDACT_LINE_ART_REMOVE_IF_TOUCHED,
                    text=fitz.PDF_REDACT_TEXT_REMOVE,
                )
        doc.save(out_pdf)
    finally:
        doc.close()


def _attach_word_letterhead(
    docx_path: str,
    header_img: str | None,
    footer_img: str | None,
    header_pct: float,
    footer_pct: float,
    first_page_only: bool,
) -> None:
    """Lock letterhead artwork cleanly inside native Word Headers & Footers edge-to-edge."""
    word_doc = Document(docx_path)
    for section in word_doc.sections:
        section.different_first_page_header_footer = first_page_only
        section.header_distance = Inches(0)
        section.footer_distance = Inches(0)

        page_h_in = section.page_height.inches
        max_band = page_h_in * 0.42

        if header_img and header_pct > 0:
            header_in = min(max_band, page_h_in * (header_pct / 100.0))
            if section.top_margin.inches < header_in + 0.12:
                section.top_margin = Inches(header_in + 0.12)
            target_header = section.first_page_header if first_page_only else section.header
            target_header.is_linked_to_previous = False
            p = target_header.paragraphs[0] if target_header.paragraphs else target_header.add_paragraph()
            p.clear()
            p.paragraph_format.left_indent = -section.left_margin
            p.paragraph_format.right_indent = -section.right_margin
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(0)
            p.add_run().add_picture(header_img, width=section.page_width)

        if footer_img and footer_pct > 0:
            footer_in = min(max_band, page_h_in * (footer_pct / 100.0))
            if section.bottom_margin.inches < footer_in + 0.12:
                section.bottom_margin = Inches(footer_in + 0.12)
            target_footer = section.first_page_footer if first_page_only else section.footer
            target_footer.is_linked_to_previous = False
            p = target_footer.paragraphs[0] if target_footer.paragraphs else target_footer.add_paragraph()
            p.clear()
            p.paragraph_format.left_indent = -section.left_margin
            p.paragraph_format.right_indent = -section.right_margin
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(0)
            p.add_run().add_picture(footer_img, width=section.page_width)

    word_doc.save(docx_path)


def _normalized_word_dimensions(rect: fitz.Rect) -> Tuple[float, float]:
    """Keep Word dimensions within standard paper sizes (fixes oversized phone-scan PDFs)."""
    w_in = rect.width / 72.0
    h_in = rect.height / 72.0
    if w_in > 14.0 or h_in > 14.0 or w_in < 3.0 or h_in < 3.0:
        # Normalize to A4 matching original orientation
        return (11.69, 8.27) if w_in > h_in else (8.27, 11.69)
    return (w_in, h_in)


def _ocr_pdf_to_docx(
    pdf_path: str,
    out_docx: str,
    letterhead_mode: bool,
    header_pct: float,
    footer_pct: float,
    first_page_only: bool,
) -> None:
    """OCR scanned pages into structured editable Word paragraphs using low-RAM grayscale."""
    pdf_doc = fitz.open(pdf_path)
    word_doc = Document()

    try:
        w_in, h_in = _normalized_word_dimensions(pdf_doc[0].rect)
        sec = word_doc.sections[0]
        sec.page_width = Inches(w_in)
        sec.page_height = Inches(h_in)
        sec.left_margin = Inches(0.85)
        sec.right_margin = Inches(0.85)
        sec.top_margin = Inches(0.75)
        sec.bottom_margin = Inches(0.75)

        normal_style = word_doc.styles["Normal"]
        normal_style.font.name = "Calibri"
        normal_style.font.size = Pt(11)

        for idx, page in enumerate(pdf_doc):
            if idx > 0:
                word_doc.add_page_break()

            rect = page.rect
            apply_lh = letterhead_mode and (not first_page_only or idx == 0)
            top_cut = rect.height * (header_pct / 100.0) if apply_lh and header_pct > 0 else 0
            bot_cut = rect.height * (footer_pct / 100.0) if apply_lh and footer_pct > 0 else 0
            body_clip = fitz.Rect(0, top_cut, rect.width, max(top_cut + 20, rect.height - bot_cut))

            # Render directly to grayscale and cap dimensions so Render 512MB RAM never OOMs
            mat = _bounded_matrix(body_clip, target_dpi=220, max_dim=2100)
            pix = page.get_pixmap(clip=body_clip, matrix=mat, colorspace=fitz.csGRAY, alpha=False)
            img = Image.open(io.BytesIO(pix.tobytes("png"))).convert("L")
            img = ImageOps.autocontrast(img, cutoff=1)
            img_w = img.width
            del pix

            ocr_data = pytesseract.image_to_data(
                img,
                config="--psm 3",
                output_type=pytesseract.Output.DICT,
            )
            img.close()
            del img
            gc.collect()

            paragraphs: Dict[Tuple[int, int], Dict[int, List[Tuple[str, int, int]]]] = {}
            n_items = len(ocr_data["text"])
            for i in range(n_items):
                word = (ocr_data["text"][i] or "").strip()
                raw_conf = str(ocr_data["conf"][i])
                try:
                    conf = int(float(raw_conf))
                except ValueError:
                    conf = -1
                if not word or conf < 20:
                    continue
                key = (ocr_data["block_num"][i], ocr_data["par_num"][i])
                line_num = ocr_data["line_num"][i]
                left = ocr_data["left"][i]
                width = ocr_data["width"][i]
                paragraphs.setdefault(key, {}).setdefault(line_num, []).append((word, left, width))

            for _, lines_map in sorted(paragraphs.items()):
                line_texts = []
                min_left = img_w
                max_right = 0
                for _, words in sorted(lines_map.items()):
                    line_texts.append(" ".join(w[0] for w in words))
                    min_left = min(min_left, min(w[1] for w in words))
                    max_right = max(max_right, max(w[1] + w[2] for w in words))

                full_text = " ".join(line_texts).strip()
                if not full_text:
                    continue

                p = word_doc.add_paragraph()
                p.paragraph_format.space_after = Pt(6)
                run = p.add_run(full_text)

                center_offset = abs(((min_left + max_right) / 2) - (img_w / 2))
                if len(line_texts) <= 2 and len(full_text) < 85 and center_offset < img_w * 0.08:
                    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    if full_text.isupper():
                        run.bold = True
                elif len(line_texts) == 1 and len(full_text) < 60 and full_text.isupper():
                    run.bold = True

        word_doc.save(out_docx)
    finally:
        pdf_doc.close()


def pdf_to_word(
    pdf_path: str,
    out_docx: str,
    letterhead_mode: bool = False,
    header_pct: float = 16.0,
    footer_pct: float = 10.0,
    first_page_only: bool = True,
    ocr_mode: str = "auto",
) -> Dict[str, Any]:
    """Convert PDF -> DOCX preserving structure, optional Letterhead Lock, and OCR for scans."""
    info = inspect_pdf(pdf_path)
    use_ocr = (ocr_mode == "force") or (ocr_mode == "auto" and info["ocr_recommended"])
    header_pct = max(0.0, min(40.0, float(header_pct))) if letterhead_mode else 0.0
    footer_pct = max(0.0, min(30.0, float(footer_pct))) if letterhead_mode else 0.0

    with tempfile.TemporaryDirectory(prefix="pdf2word_") as work_dir:
        h_img, f_img = (None, None)
        if letterhead_mode and (header_pct > 0 or footer_pct > 0):
            h_img, f_img = _crop_letterhead_bands(
                pdf_path, header_pct, footer_pct, work_dir
            )

        if use_ocr:
            _ocr_pdf_to_docx(
                pdf_path,
                out_docx,
                letterhead_mode,
                header_pct,
                footer_pct,
                first_page_only,
            )
        else:
            source_pdf = pdf_path
            if letterhead_mode and (header_pct > 0 or footer_pct > 0):
                source_pdf = os.path.join(work_dir, "body_only.pdf")
                _create_body_only_pdf(
                    pdf_path, source_pdf, header_pct, footer_pct, first_page_only
                )

            cv = Converter(source_pdf)
            try:
                cv.convert(out_docx, start=0, end=None)
            finally:
                cv.close()

        if letterhead_mode and (h_img or f_img):
            _attach_word_letterhead(
                out_docx, h_img, f_img, header_pct, footer_pct, first_page_only
            )

    gc.collect()
    return {
        "pages": info["pages"],
        "ocr_used": use_ocr,
        "letterhead_locked": letterhead_mode and (header_pct > 0 or footer_pct > 0),
    }


def sign_pdf(pdf_path: str, out_pdf: str, placements: List[Dict[str, Any]]) -> None:
    """Embed transparent PNG signatures/stamps onto exact PDF page coordinates."""
    if not placements:
        raise ValueError("Place at least one signature or stamp before applying.")

    doc = fitz.open(pdf_path)
    try:
        for item in placements:
            page_num = int(item.get("page", 1))
            if page_num < 1 or page_num > len(doc):
                continue

            page = doc[page_num - 1]
            rect = page.rect

            x0 = rect.width * (float(item["xPct"]) / 100.0)
            y0 = rect.height * (float(item["yPct"]) / 100.0)
            w = rect.width * (float(item["wPct"]) / 100.0)
            h = rect.height * (float(item["hPct"]) / 100.0)
            target_rect = fitz.Rect(x0, y0, x0 + w, y0 + h)

            data_url = str(item.get("dataUrl", ""))
            if "," not in data_url:
                continue
            _, b64_part = data_url.split(",", 1)
            img_bytes = base64.b64decode(b64_part)

            page.insert_image(target_rect, stream=img_bytes, keep_proportion=True, overlay=True)

        doc.save(out_pdf, garbage=4, deflate=True)
    finally:
        doc.close()