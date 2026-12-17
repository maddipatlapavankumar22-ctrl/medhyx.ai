import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import {
  chunkDocumentPages,
  extractTopicsOutline,
  retrieveRelevantChunks,
  shouldUseDirectContext,
  type PageContent,
} from '../src/services/chunker.ts';
import {
  clearDocumentStoreForTest,
  createOrUpdateDocumentSession,
  getOwnedDocumentSession,
} from '../src/services/documentStore.ts';
import { extractPdfPages, extractUploadedFile } from '../src/services/fileExtractor.ts';

test('Short documents pass full content directly while long PDFs trigger topic outline + chunk retrieval', () => {
  const shortDocs = [{ pageCount: 2, totalChars: 1800 }];
  assert.equal(shouldUseDirectContext(shortDocs), true);

  const longDocs = [{ pageCount: 8, totalChars: 18000 }];
  assert.equal(shouldUseDirectContext(longDocs), false);

  const pages: PageContent[] = [
    {
      pageNumber: 1,
      text: '1. Signals and Systems\nDefinition of a Signal\nA signal x(t) is a function of independent variable time t.',
      isScanned: false,
      unreadableParts: [],
      uncertainParts: [],
    },
    {
      pageNumber: 2,
      text: '2. Fourier Transform\nContinuous-Time Fourier Transform\nX(jw) = integral x(t) e^(-jwt) dt.',
      isScanned: false,
      unreadableParts: [],
      uncertainParts: [],
    },
    {
      pageNumber: 3,
      text: '3. Laplace Transform\nRegion of Convergence\nH(s) poles and zeros determine system stability.',
      isScanned: false,
      unreadableParts: [],
      uncertainParts: [],
    },
    {
      pageNumber: 4,
      text: '4. Sampling Theorem\nNyquist Rate\nfs >= 2 fmax prevents aliasing.',
      isScanned: false,
      unreadableParts: [],
      uncertainParts: [],
    },
    {
      pageNumber: 5,
      text: '5. Z-Transform\nDiscrete-Time Systems\nX(z) = sum x[n] z^(-n).',
      isScanned: false,
      unreadableParts: [],
      uncertainParts: [],
    },
  ];

  const topics = extractTopicsOutline('signals_notes.pdf', pages);
  assert.ok(topics.some((t) => /Signals and Systems/i.test(t)));
  assert.ok(topics.some((t) => /Nyquist Rate/i.test(t)));

  const chunks = chunkDocumentPages('signals_notes.pdf', pages);
  assert.equal(chunks.length, 5);

  const retrieved = retrieveRelevantChunks(chunks, 'Explain Nyquist Rate and aliasing', 2);
  assert.equal(retrieved.length, 2);
  assert.ok(retrieved.some((c) => c.pageNumber === 4));

  const pageTargeted = retrieveRelevantChunks(chunks, 'What is on page 3?', 2);
  assert.ok(pageTargeted.some((c) => c.pageNumber === 3));
});

test('Text PDF extraction reads every page in order without truncation', async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const p1 = doc.addPage([600, 400]);
  p1.drawText('Signals and Systems', { x: 40, y: 350, size: 18, font, color: rgb(0, 0, 0) });
  p1.drawText('Definition of a Signal: A function conveying physical information x(t) = A sin(wt).', {
    x: 40,
    y: 310,
    size: 12,
    font,
    color: rgb(0, 0, 0),
  });

  const p2 = doc.addPage([600, 400]);
  p2.drawText('Example: Audio Voltage Signal', { x: 40, y: 350, size: 16, font, color: rgb(0, 0, 0) });
  p2.drawText('Microphone converts sound pressure into electrical voltage v(t).', {
    x: 40,
    y: 310,
    size: 12,
    font,
    color: rgb(0, 0, 0),
  });

  const pdfBuffer = Buffer.from(await doc.save());
  const extracted = await extractPdfPages(pdfBuffer, 'signals_lecture.pdf', null);

  assert.equal(extracted.pageCount, 2);
  assert.equal(extracted.isLongDocument, false);
  assert.match(extracted.pages[0].text, /Definition of a Signal/);
  assert.match(extracted.pages[1].text, /Microphone converts sound pressure/);
  assert.equal(extracted.pages[0].isScanned, false);
});

test('Uploaded files reject oversized payloads and unsupported formats honestly', async () => {
  const huge = Buffer.alloc(10 * 1024 * 1024 + 64, 0x41);
  await assert.rejects(
    () =>
      extractUploadedFile(
        { originalname: 'huge.txt', mimetype: 'text/plain', size: huge.length, buffer: huge },
        null,
      ),
    /10 MB upload limit/,
  );

  await assert.rejects(
    () =>
      extractUploadedFile(
        {
          originalname: 'slides.docx',
          mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: 128,
          buffer: Buffer.from('PK\x03\x04dummy'),
        },
        null,
      ),
    /Unsupported file format/,
  );
});

test('Document sessions strictly enforce uploading-user ownership', () => {
  clearDocumentStoreForTest();
  const sess = createOrUpdateDocumentSession({
    ownerKey: 'user:101',
    userTurn: 'Explain this page',
    assistantTurn: 'Here is the explanation.',
  });

  assert.ok(getOwnedDocumentSession(sess.sessionId, 'user:101'));
  assert.equal(getOwnedDocumentSession(sess.sessionId, 'user:202'), null);
  assert.equal(getOwnedDocumentSession(sess.sessionId, 'guest:abc'), null);

  assert.throws(
    () =>
      createOrUpdateDocumentSession({
        sessionId: sess.sessionId,
        ownerKey: 'user:202',
        userTurn: 'Steal doc',
      }),
    /FORBIDDEN_DOCUMENT_ACCESS/,
  );
});
