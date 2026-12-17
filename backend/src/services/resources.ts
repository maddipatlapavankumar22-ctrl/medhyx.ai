export interface GroundedCitation {
  url: string;
  title?: string;
}

export interface YoutubeVideoResource {
  title: string;
  channel: string;
  url: string;
  isSearchFallback?: boolean;
}

export interface WebLearningResource {
  site: string;
  title: string;
  description: string;
  url: string;
}

/**
 * Validates that a URL uses an explicit http or https scheme and has a valid hostname.
 */
export function isSafeHttpUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function isYoutubeUrl(rawUrl: string): boolean {
  if (!isSafeHttpUrl(rawUrl)) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtu.be';
  } catch {
    return false;
  }
}

function getReadableSiteName(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    const map: Record<string, string> = {
      'en.wikipedia.org': 'Wikipedia',
      'wikipedia.org': 'Wikipedia',
      'khanacademy.org': 'Khan Academy',
      'ocw.mit.edu': 'MIT OpenCourseWare',
      'developer.mozilla.org': 'MDN Web Docs',
      'geeksforgeeks.org': 'GeeksforGeeks',
      'britannica.com': 'Encyclopaedia Britannica',
      'stanford.edu': 'Stanford University',
      'coursera.org': 'Coursera',
      'edx.org': 'edX',
      'libretexts.org': 'LibreTexts',
      'arxiv.org': 'arXiv',
      'nature.com': 'Nature',
      'ncbi.nlm.nih.gov': 'NIH / PubMed',
      'w3schools.com': 'W3Schools',
      'docs.python.org': 'Python Documentation',
      'cppreference.com': 'C/C++ Reference',
      'scholar.google.com': 'Google Scholar',
    };
    for (const [domain, label] of Object.entries(map)) {
      if (host === domain || host.endsWith('.' + domain)) return label;
    }
    return host;
  } catch {
    return 'Educational Reference';
  }
}

function cleanQueryForTopic(question: string): string {
  const cleaned = question
    .replace(/^(what is|what are|explain|how does|how do|define|describe|tell me about|teach me|help me understand)\s+/i, '')
    .replace(/[?!.]+$/g, '')
    .trim();
  return cleaned.length >= 3 ? cleaned.slice(0, 90) : question.trim().slice(0, 90);
}

/**
 * Separates verified search-grounded citations into YouTube video recommendations (3-5)
 * and trusted educational website resources (3-5), without ever fabricating video IDs,
 * fake view counts, or nonexistent URLs.
 */
export function buildVerifiedLearningResources(
  question: string,
  citations: GroundedCitation[],
): {
  youtubeVideos: YoutubeVideoResource[];
  webResources: WebLearningResource[];
} {
  const topic = cleanQueryForTopic(question);
  const seenUrls = new Set<string>();
  const youtubeVideos: YoutubeVideoResource[] = [];
  const webResources: WebLearningResource[] = [];

  for (const cite of citations) {
    if (!cite?.url || !isSafeHttpUrl(cite.url)) continue;
    const normalized = cite.url.trim();
    if (seenUrls.has(normalized)) continue;
    seenUrls.add(normalized);

    if (isYoutubeUrl(normalized)) {
      if (youtubeVideos.length < 5) {
        youtubeVideos.push({
          title: (cite.title || `Watch: ${topic}`).replace(/\s*-\s*YouTube$/i, '').trim(),
          channel: 'YouTube (Verified Search Result)',
          url: normalized,
          isSearchFallback: false,
        });
      }
    } else {
      if (webResources.length < 5) {
        const site = getReadableSiteName(normalized);
        const title = (cite.title || `${topic} — ${site}`).trim();
        webResources.push({
          site,
          title,
          description: `Verified reference article and study guide from ${site} related to "${topic}".`,
          url: normalized,
        });
      }
    }
  }

  // Ensure 3-4 reliable YouTube educational search links when fewer direct YouTube citations exist
  const ytSearchTemplates: Array<{ label: string; suffix: string; channel: string }> = [
    { label: `${topic} — Full Conceptual Explanation`, suffix: 'explained clearly lecture', channel: 'YouTube Educational Search' },
    { label: `${topic} — Visual Intuition & Walkthrough`, suffix: 'visual intuition tutorial', channel: 'YouTube Educational Search' },
    { label: `${topic} — Worked Examples & Practice`, suffix: 'examples step by step', channel: 'YouTube Educational Search' },
    { label: `${topic} — University Course Lecture`, suffix: 'MIT Stanford university lecture', channel: 'YouTube Educational Search' },
  ];

  for (const tpl of ytSearchTemplates) {
    if (youtubeVideos.length >= 4) break;
    const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(`${topic} ${tpl.suffix}`)}`;
    if (!seenUrls.has(url)) {
      seenUrls.add(url);
      youtubeVideos.push({
        title: tpl.label,
        channel: tpl.channel,
        url,
        isSearchFallback: true,
      });
    }
  }

  // Ensure 3-4 verified educational website search/reference portals when fewer grounded URLs exist
  const isCodingTopic = /\b(code|c programming|python|javascript|typescript|java|algorithm|data structure|sql|html|css|react|api|pointer|compiler|linux)\b/i.test(
    question,
  );
  const webTemplates: WebLearningResource[] = [
    {
      site: 'Khan Academy',
      title: `Khan Academy Lessons: ${topic}`,
      description: 'Free structured lessons, conceptual breakdowns, and interactive mastery practice.',
      url: `https://www.khanacademy.org/search?page_search_query=${encodeURIComponent(topic)}`,
    },
    {
      site: 'MIT OpenCourseWare',
      title: `MIT OpenCourseWare: ${topic}`,
      description: 'Open university lecture notes, syllabi, and problem sets from MIT courses.',
      url: `https://ocw.mit.edu/search/?q=${encodeURIComponent(topic)}`,
    },
    isCodingTopic
      ? {
          site: 'MDN Web Docs',
          title: `MDN Technical Reference: ${topic}`,
          description: 'Authoritative programming documentation, syntax references, and guides.',
          url: `https://developer.mozilla.org/en-US/search?q=${encodeURIComponent(topic)}`,
        }
      : {
          site: 'Wikipedia',
          title: `Wikipedia Overview: ${topic}`,
          description: 'Foundational encyclopedia definitions, equations, history, and scholarly citations.',
          url: `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(topic)}`,
        },
    {
      site: 'Google Scholar',
      title: `Academic Literature: ${topic}`,
      description: 'Peer-reviewed papers, textbooks, and academic citations for deeper research.',
      url: `https://scholar.google.com/scholar?q=${encodeURIComponent(topic)}`,
    },
  ];

  for (const tpl of webTemplates) {
    if (webResources.length >= 4) break;
    if (!seenUrls.has(tpl.url)) {
      seenUrls.add(tpl.url);
      webResources.push(tpl);
    }
  }

  return { youtubeVideos, webResources };
}
