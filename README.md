# DocuFlow Studio — Precision PDF ↔ Word Converter, OCR & PDF Signer

A full-stack document utility built with FastAPI, LibreOffice Headless, PyMuPDF, `pdf2docx`, `python-docx`, and Tesseract OCR to solve three common document conversion flaws: broken layouts, messy letterhead conversions, and missing PDF signature tools.

## Key Features
- **High-Fidelity Word → PDF:** Uses LibreOffice Headless with metric-compatible fonts (`Carlito`, `Caladea`, `Liberation`) to keep tables, margins, and pagination consistent.
- **Structure-Preserving PDF → Word:** Reconstructs native Word paragraphs and tables via `pdf2docx`.
- **Letterhead Paper Lock Mode:** Visual header/footer crop guides lock high-DPI letterhead artwork into native Word Headers & Footers so logos never collide with body text.
- **Tesseract OCR Support:** Automatically detects scanned/photocopied PDFs and extracts clean editable Word text while shielding letterhead regions from OCR artifacts.
- **Interactive PDF Signature Studio:** Draw, Type, or Upload signatures (with automatic white-background removal), drag and resize directly onto any PDF page, add date stamps, and download the signed PDF.
- **One-Click Workflow:** Convert Word → PDF and pass the generated PDF straight into the Signature Studio without re-uploading.

## Run Locally with Docker
```bash
docker build -t docuflow-studio .
docker run -p 8000:8000 docuflow-studio