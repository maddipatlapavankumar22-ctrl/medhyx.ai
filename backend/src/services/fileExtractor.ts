import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GoogleGenAI } from '@google/genai';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  chunkDocumentPages,
  extractTopicsOutline,
  shouldUseDirectContext,
  type ExtractedDocument,
  type PageContent,
} from './chunker.ts';
import { createInteractionResilientDetailed } from './geminiClient.ts';

const execFileAsync = promisify(execFile);

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB per file
export const MAX_PDF_PAGES = 50;
export const MAX_SCANNED_OCR_PAGES = 8;

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

export interface UploadedFileInput {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

function detectImageMime(buffer: Buffer, declaredMime: string, fileName: string): string | null {
  if (buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  const lower = fileName.toLowerCase();
  if (IMAGE_MIMES.has(declaredMime.toLowerCase())) {
    return declaredMime.toLowerCase() === 'image/jpg' ? 'image/jpeg' : declaredMime.toLowerCase();
  }
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return null;
}

function isPdfBuffer(buffer: Buffer, declaredMime: string, fileName: string): boolean {
  const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('ascii');
  if (head.includes('%PDF-')) return true;
  return declaredMime.toLowerCase() === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf');
}

function isTextFile(buffer: Buffer, declaredMime: string, fileName: string): boolean {
  const lower = fileName.toLowerCase();
  const isTextExt = /\.(txt|md|markdown|csv|tsv|json|c|h|cpp|py|js|ts|html|css)$/i.test(lower);
  const isTextMime = declaredMime.toLowerCase().startsWith('text/') || declaredMime === 'application/json';
  if (!isTextExt && !isTextMime) return false;
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return false;
  }
  return true;
}

function parseTranscriptionMarkers(text: string): {
  cleanedText: string;
  unreadableParts: string[];
  uncertainParts: string[];
} {
  const unreadableParts: string[] = [];
  const uncertainParts: string[] = [];

  for (const m of text.matchAll(/\[(?:COMPLETELY_)?UNREADABLE:\s*([^\]]+)\]/gi)) {
    if (m[1]) unreadableParts.push(m[1].trim());
  }
  for (const m of text.matchAll(/\[uncertain:\s*([^\]]+)\]/gi)) {
    if (m[1]) uncertainParts.push(m[1].trim());
  }
  return { cleanedText: text.trim(), unreadableParts, uncertainParts };
}

export async function transcribeImageWithGemini(
  ai: GoogleGenAI | null,
  imageBuffer: Buffer,
  mimeType: string,
  fileName: string,
  pageLabel?: string,
): Promise<PageContent> {
  if (!ai) {
    throw new Error('AI image reading service is not configured on the server.');
  }

  const label = pageLabel ? `${fileName} (${pageLabel})` : fileName;
  const prompt = `Transcribe EVERYTHING shown on this study page (${label}):
- Transcribe all headings, paragraphs, bullet points, definitions, mathematical formulas/equations, symbols, worked examples, table values, and labels inside diagrams verbatim, in exact reading order.
- Output ONLY the exact transcribed content and diagram labels/equations. Do NOT describe the visual layout, colors, or say "this image shows a page with...".
- If ANY specific line, formula, word, number, or diagram label is blurry, cropped, obscured, or unreadable, do NOT guess or invent it; mark that exact spot as [UNREADABLE: describe which specific section/line/formula is blurry or unreadable].
- If the entire page is blurry, blank, or completely unreadable, output ONLY: [COMPLETELY_UNREADABLE: describe why the image cannot be read].
- If the page contains handwriting, transcribe carefully and mark any unclear word or symbol as [uncertain: your best reading].`;

  const result = await createInteractionResilientDetailed(
    ai,
    {
      input: [
        {
          type: 'image',
          mime_type: mimeType,
          data: imageBuffer.toString('base64'),
        },
        {
          type: 'text',
          text: prompt,
        },
      ],
    },
    22000,
  );

  if (!result.interaction || !('output_text' in result.interaction) || !result.interaction.output_text) {
    throw new Error(
      result.lastError
        ? `Unable to read "${label}" with the AI vision model (${result.lastError}).`
        : `Unable to read "${label}" right now. Please try again in a moment.`,
    );
  }

  const rawText = result.interaction.output_text.trim();
  const { cleanedText, unreadableParts, uncertainParts } = parseTranscriptionMarkers(rawText);

  return {
    pageNumber: pageLabel ? Number(pageLabel.replace(/\D+/g, '')) || 1 : 1,
    text: cleanedText,
    isScanned: true,
    unreadableParts,
    uncertainParts,
  };
}

async function renderPdfPageToPng(pdfPath: string, pageNumber: number, outPngPath: string): Promise<Buffer> {
  await execFileAsync(
    'gs',
    [
      '-q',
      '-dNOPAUSE',
      '-dBATCH',
      '-dSAFER',
      '-sDEVICE=png16m',
      '-r150',
      `-dFirstPage=${pageNumber}`,
      `-dLastPage=${pageNumber}`,
      `-sOutputFile=${outPngPath}`,
      pdfPath,
    ],
    { timeout: 25000 },
  );
  return fs.readFile(outPngPath);
}

export async function extractPdfPages(
  buffer: Buffer,
  fileName: string,
  ai: GoogleGenAI | null,
): Promise<ExtractedDocument> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    verbosity: 0,
    useSystemFonts: true,
  });
  const pdf = await loadingTask.promise;
  const totalPdfPages = pdf.numPages;
  const pagesToRead = Math.min(totalPdfPages, MAX_PDF_PAGES);

  const warnings: string[] = [];
  if (totalPdfPages > MAX_PDF_PAGES) {
    warnings.push(`PDF has ${totalPdfPages} pages; extracted the first ${MAX_PDF_PAGES} pages.`);
  }

  const rawPages: Array<{ pageNumber: number; text: string; needsOcr: boolean }> = [];

  for (let p = 1; p <= pagesToRead; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const lines: string[] = [];
    let currentLine: string[] = [];
    let lastY: number | null = null;

    for (const item of tc.items) {
      const textItem = item as { str?: string; hasEOL?: boolean; transform?: number[] };
      const str = textItem.str ?? '';
      const y = Array.isArray(textItem.transform) ? Math.round(textItem.transform[5]) : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 3 && currentLine.length > 0) {
        lines.push(currentLine.join(' ').replace(/\s+/g, ' ').trim());
        currentLine = [];
      }
      if (str.trim()) {
        currentLine.push(str);
      }
      if (textItem.hasEOL && currentLine.length > 0) {
        lines.push(currentLine.join(' ').replace(/\s+/g, ' ').trim());
        currentLine = [];
      }
      if (y !== null) lastY = y;
    }
    if (currentLine.length > 0) {
      lines.push(currentLine.join(' ').replace(/\s+/g, ' ').trim());
    }

    const pageText = lines.filter(Boolean).join('\n').trim();
    const meaningfulChars = pageText.replace(/[\s\d.\-_/\\|:;()[\]]+/g, '').length;
    rawPages.push({
      pageNumber: p,
      text: pageText,
      needsOcr: meaningfulChars < 25,
    });
  }

  const scannedPages = rawPages.filter((rp) => rp.needsOcr);
  const finalPages: PageContent[] = [];
  const unreadableWarnings: string[] = [];
  const uncertainWarnings: string[] = [];

  let tmpDir: string | null = null;
  let pdfTempPath: string | null = null;
  try {
    if (scannedPages.length > 0) {
      tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'medhyx-pdf-'));
      pdfTempPath = path.join(tmpDir, 'upload.pdf');
      await fs.writeFile(pdfTempPath, buffer);
    }

    let ocrCount = 0;
    for (const rp of rawPages) {
      if (!rp.needsOcr) {
        finalPages.push({
          pageNumber: rp.pageNumber,
          text: rp.text,
          isScanned: false,
          unreadableParts: [],
          uncertainParts: [],
        });
        continue;
      }

      if (ocrCount >= MAX_SCANNED_OCR_PAGES) {
        finalPages.push({
          pageNumber: rp.pageNumber,
          text: `[UNREADABLE: Scanned page ${rp.pageNumber} skipped because a single upload transcribes up to ${MAX_SCANNED_OCR_PAGES} scanned pages.]`,
          isScanned: true,
          unreadableParts: [`Page ${rp.pageNumber} (scanned page limit reached)`],
          uncertainParts: [],
        });
        unreadableWarnings.push(`Page ${rp.pageNumber} skipped due to ${MAX_SCANNED_OCR_PAGES}-page scanned OCR limit.`);
        continue;
      }

      ocrCount += 1;
      const outPng = path.join(tmpDir!, `page_${rp.pageNumber}.png`);
      const pngBuffer = await renderPdfPageToPng(pdfTempPath!, rp.pageNumber, outPng);
      const ocrPage = await transcribeImageWithGemini(
        ai,
        pngBuffer,
        'image/png',
        fileName,
        `Page ${rp.pageNumber}`,
      );
      ocrPage.pageNumber = rp.pageNumber;
      if (ocrPage.unreadableParts.length > 0) {
        unreadableWarnings.push(...ocrPage.unreadableParts.map((u) => `Page ${rp.pageNumber}: ${u}`));
      }
      if (ocrPage.uncertainParts.length > 0) {
        uncertainWarnings.push(...ocrPage.uncertainParts.map((u) => `Page ${rp.pageNumber}: ${u}`));
      }
      finalPages.push(ocrPage);
    }
  } finally {
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const totalChars = finalPages.reduce((sum, p) => sum + p.text.length, 0);
  const topicsOutline = extractTopicsOutline(fileName, finalPages);
  const isLongDocument = !shouldUseDirectContext([{ pageCount: finalPages.length, totalChars }]);
  const chunks = chunkDocumentPages(fileName, finalPages);

  return {
    name: fileName,
    kind: 'pdf',
    mimeType: 'application/pdf',
    size: buffer.length,
    pageCount: finalPages.length,
    totalChars,
    isLongDocument,
    pages: finalPages,
    topicsOutline,
    chunks,
    unreadableWarnings,
    uncertainWarnings,
    warnings,
  };
}

export async function extractUploadedFile(
  file: UploadedFileInput,
  ai: GoogleGenAI | null,
): Promise<ExtractedDocument> {
  if (!file.buffer || file.size <= 0) {
    throw new Error(`Uploaded file "${file.originalname}" is empty.`);
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(`"${file.originalname}" exceeds the 10 MB upload limit. Please upload a smaller or compressed file.`);
  }

  const imageMime = detectImageMime(file.buffer, file.mimetype, file.originalname);
  if (imageMime) {
    const page = await transcribeImageWithGemini(ai, file.buffer, imageMime, file.originalname);
    const pages = [page];
    const totalChars = page.text.length;
    return {
      name: file.originalname,
      kind: 'image',
      mimeType: imageMime,
      size: file.size,
      pageCount: 1,
      totalChars,
      isLongDocument: false,
      pages,
      topicsOutline: extractTopicsOutline(file.originalname, pages),
      chunks: chunkDocumentPages(file.originalname, pages),
      unreadableWarnings: page.unreadableParts,
      uncertainWarnings: page.uncertainParts,
      warnings: [],
    };
  }

  if (isPdfBuffer(file.buffer, file.mimetype, file.originalname)) {
    return extractPdfPages(file.buffer, file.originalname, ai);
  }

  if (isTextFile(file.buffer, file.mimetype, file.originalname)) {
    const rawText = file.buffer.toString('utf8').replace(/\r\n/g, '\n').trim();
    if (!rawText) {
      throw new Error(`"${file.originalname}" does not contain any readable text.`);
    }
    const pages: PageContent[] = [{
      pageNumber: 1,
      text: rawText.slice(0, 120000),
      isScanned: false,
      unreadableParts: [],
      uncertainParts: [],
    }];
    const totalChars = pages[0].text.length;
    return {
      name: file.originalname,
      kind: 'text',
      mimeType: file.mimetype || 'text/plain',
      size: file.size,
      pageCount: 1,
      totalChars,
      isLongDocument: !shouldUseDirectContext([{ pageCount: 1, totalChars }]),
      pages,
      topicsOutline: extractTopicsOutline(file.originalname, pages),
      chunks: chunkDocumentPages(file.originalname, pages),
      unreadableWarnings: [],
      uncertainWarnings: [],
      warnings: rawText.length > 120000 ? ['Text truncated at 120,000 characters.'] : [],
    };
  }

  throw new Error(
    `Unsupported file format for "${file.originalname}". Please upload an image (PNG, JPG, WEBP), a PDF (text or scanned), or a TXT/MD/CSV document.`,
  );
}
