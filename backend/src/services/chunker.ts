export interface PageContent {
  pageNumber: number;
  text: string;
  isScanned: boolean;
  unreadableParts: string[];
  uncertainParts: string[];
}

export interface DocumentChunk {
  id: string;
  documentName: string;
  pageNumber: number;
  heading: string;
  content: string;
}

export interface ExtractedDocument {
  name: string;
  kind: 'image' | 'pdf' | 'text';
  mimeType: string;
  size: number;
  pageCount: number;
  totalChars: number;
  isLongDocument: boolean;
  pages: PageContent[];
  topicsOutline: string[];
  chunks: DocumentChunk[];
  unreadableWarnings: string[];
  uncertainWarnings: string[];
  warnings: string[];
}

const SHORT_DOC_MAX_PAGES = 4;
const SHORT_DOC_MAX_CHARS = 12000;

export function shouldUseDirectContext(
  docs: Array<{ pageCount: number; totalChars: number }>,
): boolean {
  const totalPages = docs.reduce((acc, d) => acc + Math.max(1, d.pageCount), 0);
  const totalChars = docs.reduce((acc, d) => acc + d.totalChars, 0);
  return totalPages <= SHORT_DOC_MAX_PAGES && totalChars <= SHORT_DOC_MAX_CHARS;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'are', 'but', 'not', 'you', 'all', 'can', 'had', 'her', 'was',
  'one', 'our', 'out', 'has', 'his', 'how', 'its', 'may', 'new', 'now', 'old', 'see',
  'way', 'who', 'did', 'get', 'let', 'put', 'say', 'she', 'too', 'use', 'with', 'from',
  'that', 'this', 'have', 'they', 'will', 'what', 'when', 'make', 'like', 'time', 'just',
  'know', 'take', 'into', 'year', 'your', 'good', 'some', 'could', 'them', 'than', 'then',
  'look', 'only', 'come', 'over', 'also', 'back', 'after', 'work', 'first', 'well', 'even',
  'want', 'because', 'these', 'give', 'most', 'about', 'which', 'their', 'there', 'would',
  'explain', 'read', 'tell', 'please', 'file', 'page', 'document', 'uploaded', 'material',
]);

export function tokenizeForSearch(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_+\-./\s]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function isCandidateHeading(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length < 3 || trimmed.length > 95) return false;
  if (/^#{1,4}\s+/.test(trimmed)) return true;
  if (/^(chapter|unit|module|section|lecture|part|topic|definition|example|theorem|lemma)\b/i.test(trimmed)) {
    return true;
  }
  if (/^\d+(\.\d+)*[.):]\s+[A-Za-z]/.test(trimmed)) return true;
  // Short line without trailing period in Title Case or ALL CAPS
  if (!/[.?!,;]$/.test(trimmed) && trimmed.split(/\s+/).length <= 10) {
    if (trimmed === trimmed.toUpperCase() && /[A-Z]{3,}/.test(trimmed)) return true;
    const words = trimmed.split(/\s+/);
    const capitalized = words.filter((w) => /^[A-Z]/.test(w)).length;
    if (capitalized >= Math.ceil(words.length * 0.65)) return true;
  }
  return false;
}

export function extractTopicsOutline(documentName: string, pages: PageContent[]): string[] {
  const seen = new Set<string>();
  const topics: string[] = [];

  for (const page of pages) {
    const lines = page.text
      .split(/\r?\n/)
      .map((l) => l.replace(/^#{1,4}\s+/, '').trim())
      .filter(Boolean);

    let pageFound = 0;
    for (const line of lines) {
      if (isCandidateHeading(line)) {
        const label = `Page ${page.pageNumber}: ${line}`;
        const key = line.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          topics.push(label);
          pageFound += 1;
        }
      }
      if (pageFound >= 4) break;
    }

    if (pageFound === 0 && lines.length > 0) {
      const firstLine = lines[0].slice(0, 80);
      const key = `${page.pageNumber}:${firstLine.toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        topics.push(`Page ${page.pageNumber}: ${firstLine}`);
      }
    }
  }

  if (topics.length === 0) {
    topics.push(`${documentName} (Page 1)`);
  }
  return topics.slice(0, 40);
}

export function chunkDocumentPages(
  documentName: string,
  pages: PageContent[],
  maxCharsPerChunk = 2400,
): DocumentChunk[] {
  const chunks: DocumentChunk[] = [];
  let seq = 1;

  for (const page of pages) {
    const rawText = page.text.trim();
    if (!rawText) continue;

    const lines = rawText.split(/\r?\n/);
    let currentHeading = `Page ${page.pageNumber}`;
    let buffer: string[] = [];
    let bufferLen = 0;

    const flush = () => {
      const text = buffer.join('\n').trim();
      if (!text) return;
      chunks.push({
        id: `${documentName}#p${page.pageNumber}#c${seq++}`,
        documentName,
        pageNumber: page.pageNumber,
        heading: currentHeading,
        content: text,
      });
      buffer = [];
      bufferLen = 0;
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (isCandidateHeading(trimmed) && bufferLen > 450) {
        flush();
        currentHeading = trimmed.replace(/^#{1,4}\s+/, '').slice(0, 90);
      } else if (isCandidateHeading(trimmed) && bufferLen === 0) {
        currentHeading = trimmed.replace(/^#{1,4}\s+/, '').slice(0, 90);
      }

      if (bufferLen + line.length + 1 > maxCharsPerChunk && bufferLen > 200) {
        flush();
      }
      buffer.push(line);
      bufferLen += line.length + 1;
    }
    flush();
  }

  return chunks;
}

export function retrieveRelevantChunks(
  chunks: DocumentChunk[],
  query: string,
  maxChunks = 5,
): DocumentChunk[] {
  if (chunks.length <= maxChunks) return chunks.slice();

  const requestedPages = new Set<number>();
  const singlePageMatches = query.matchAll(/\b(?:page|pg|p\.?)\s*(\d{1,3})\b/gi);
  for (const m of singlePageMatches) {
    const p = Number(m[1]);
    if (Number.isFinite(p) && p > 0) requestedPages.add(p);
  }
  const rangeMatches = query.matchAll(/\bpages?\s*(\d{1,3})\s*(?:-|to)\s*(\d{1,3})\b/gi);
  for (const m of rangeMatches) {
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (start > 0 && end >= start && end - start <= 15) {
      for (let p = start; p <= end; p++) requestedPages.add(p);
    }
  }

  const queryTokens = tokenizeForSearch(query);
  const queryLower = query.toLowerCase().trim();

  // Compute document frequency across chunks for IDF weighting
  const df = new Map<string, number>();
  const chunkTokenLists = chunks.map((c) => {
    const tokens = tokenizeForSearch(`${c.heading} ${c.content}`);
    const unique = new Set(tokens);
    for (const t of unique) df.set(t, (df.get(t) ?? 0) + 1);
    return tokens;
  });

  const N = chunks.length;
  const scored = chunks.map((chunk, idx) => {
    let score = 0;
    if (requestedPages.has(chunk.pageNumber)) {
      score += 50;
    }
    const tokens = chunkTokenLists[idx];
    if (tokens.length > 0 && queryTokens.length > 0) {
      const tf = new Map<string, number>();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      const headingLower = chunk.heading.toLowerCase();

      for (const qt of queryTokens) {
        const freq = tf.get(qt) ?? 0;
        if (freq > 0) {
          const idf = Math.log(1 + (N - (df.get(qt) ?? 0) + 0.5) / ((df.get(qt) ?? 0) + 0.5));
          const bm25Tf = (freq * 2.2) / (freq + 1.2 * (0.25 + 0.75 * (tokens.length / 200)));
          score += idf * bm25Tf;
        }
        if (headingLower.includes(qt)) {
          score += 3.5;
        }
      }
    }
    if (queryLower.length >= 6 && chunk.content.toLowerCase().includes(queryLower)) {
      score += 12;
    }
    // Slight preference for earlier chunks on ties (e.g. generic "what is in this PDF?")
    return { chunk, score, idx };
  });

  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
  const selected = scored.slice(0, maxChunks).map((s) => s.chunk);
  selected.sort((a, b) => a.pageNumber - b.pageNumber);
  return selected;
}
