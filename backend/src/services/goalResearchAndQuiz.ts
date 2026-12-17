import {
  createInteractionResilientDetailed,
  getGenAIClient,
  PRIMARY_MODEL,
  runWithTimeout,
} from './geminiClient.ts';
import {
  hashQuestionPrompt,
  normalizeTopicKey,
  type AssignmentQuestionItem,
  type GoalTopicItem,
  type KnowledgeLevel,
} from './goalPlannerEngine.ts';

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function extractCitations(interaction: {
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      annotations?: Array<{ type?: string; url?: string; title?: string }>;
    }>;
  }>;
}): Array<{ url: string; title?: string }> {
  const out: Array<{ url: string; title?: string }> = [];
  const seen = new Set<string>();
  for (const step of interaction.steps ?? []) {
    if (step.type === 'model_output') {
      for (const block of step.content ?? []) {
        if (block.type === 'text') {
          for (const ann of block.annotations ?? []) {
            if (ann.type === 'url_citation' && ann.url && !seen.has(ann.url)) {
              seen.add(ann.url);
              out.push({ url: ann.url, title: ann.title });
            }
          }
        }
      }
    }
  }
  return out;
}

function sanitizeTopics(rawTopics: unknown[]): GoalTopicItem[] {
  const out: GoalTopicItem[] = [];
  const seen = new Set<string>();
  for (const item of rawTopics) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const topicName = String(obj.topicName || obj.name || obj.topic || '').trim();
    if (!topicName) continue;
    const key = normalizeTopicKey(topicName);
    if (seen.has(key)) continue;
    seen.add(key);

    const wRaw = Number(obj.importanceWeightage ?? obj.weightage ?? obj.importance ?? 6);
    const weight = Number.isFinite(wRaw) ? Math.max(1, Math.min(10, Math.round(wRaw))) : 6;
    const importanceLabel: 'high' | 'medium' | 'low' =
      weight >= 8 ? 'high' : weight >= 5 ? 'medium' : 'low';
    const hrsRaw = Number(obj.estimatedHours ?? obj.hours ?? 6);
    const estimatedHours = Number.isFinite(hrsRaw) ? Math.max(1, Math.min(80, Math.round(hrsRaw))) : 6;

    const prereqs = Array.isArray(obj.prerequisites)
      ? obj.prerequisites.map((p) => String(p).trim()).filter(Boolean)
      : [];
    const subtopics = Array.isArray(obj.subtopics)
      ? obj.subtopics.map((s) => String(s).trim()).filter(Boolean).slice(0, 5)
      : [];

    out.push({
      topicName,
      importanceWeightage: weight,
      importanceLabel,
      estimatedHours,
      prerequisites: prereqs,
      subtopics,
    });
  }
  return out;
}

function buildBaselineSyllabusFallback(goalDisplay: string, targetCount: number): GoalTopicItem[] {
  const g = goalDisplay.toLowerCase();
  let topics: GoalTopicItem[];

  if (g.includes('gate') && (g.includes('ece') || g.includes('electronics'))) {
    topics = [
      { topicName: 'Engineering Mathematics', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 18, prerequisites: [] },
      { topicName: 'Network Theory & Circuit Analysis', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 16, prerequisites: ['Engineering Mathematics'] },
      { topicName: 'Signals and Systems', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 16, prerequisites: ['Engineering Mathematics'] },
      { topicName: 'Electronic Devices & Semiconductors', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Network Theory & Circuit Analysis'] },
      { topicName: 'Analog Circuits', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 16, prerequisites: ['Network Theory & Circuit Analysis', 'Electronic Devices & Semiconductors'] },
      { topicName: 'Digital Circuits & Logic Design', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: [] },
      { topicName: 'Control Systems', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Signals and Systems'] },
      { topicName: 'Communications (Analog & Digital)', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 16, prerequisites: ['Signals and Systems'] },
      { topicName: 'Electromagnetics & Waveguides', importanceWeightage: 7, importanceLabel: 'medium', estimatedHours: 14, prerequisites: ['Engineering Mathematics'] },
      { topicName: 'General Aptitude & Quantitative Reasoning', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 12, prerequisites: [] },
    ];
  } else if (g.includes('gate')) {
    topics = [
      { topicName: 'Engineering & Discrete Mathematics', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 18, prerequisites: [] },
      { topicName: 'Digital Logic & Number Systems', importanceWeightage: 7, importanceLabel: 'medium', estimatedHours: 12, prerequisites: [] },
      { topicName: 'Programming & Data Structures', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 18, prerequisites: [] },
      { topicName: 'Algorithms & Complexity Analysis', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 18, prerequisites: ['Programming & Data Structures', 'Engineering & Discrete Mathematics'] },
      { topicName: 'Computer Organization & Architecture', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Digital Logic & Number Systems'] },
      { topicName: 'Operating Systems', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 16, prerequisites: ['Computer Organization & Architecture', 'Programming & Data Structures'] },
      { topicName: 'Database Management Systems', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Engineering & Discrete Mathematics'] },
      { topicName: 'Computer Networks', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Operating Systems'] },
      { topicName: 'Theory of Computation', importanceWeightage: 7, importanceLabel: 'medium', estimatedHours: 14, prerequisites: ['Engineering & Discrete Mathematics'] },
      { topicName: 'Compiler Design', importanceWeightage: 6, importanceLabel: 'medium', estimatedHours: 12, prerequisites: ['Theory of Computation'] },
      { topicName: 'General Aptitude', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 10, prerequisites: [] },
    ];
  } else if (g.includes('python')) {
    topics = [
      { topicName: 'Python Syntax, Variables & Types', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 6, prerequisites: [] },
      { topicName: 'Control Flow & Loops', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 6, prerequisites: ['Python Syntax, Variables & Types'] },
      { topicName: 'Functions, Scope & Modules', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 8, prerequisites: ['Control Flow & Loops'] },
      { topicName: 'Lists, Tuples, Sets & Dictionaries', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 10, prerequisites: ['Control Flow & Loops'] },
      { topicName: 'Strings, File I/O & Exception Handling', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 8, prerequisites: ['Functions, Scope & Modules'] },
      { topicName: 'Object-Oriented Programming in Python', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 10, prerequisites: ['Functions, Scope & Modules'] },
      { topicName: 'NumPy & Vectorized Arrays', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 8, prerequisites: ['Lists, Tuples, Sets & Dictionaries'] },
      { topicName: 'Pandas DataFrames & Data Cleaning', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 12, prerequisites: ['NumPy & Vectorized Arrays'] },
      { topicName: 'Data Visualization & Exploratory Analysis', importanceWeightage: 7, importanceLabel: 'medium', estimatedHours: 8, prerequisites: ['Pandas DataFrames & Data Cleaning'] },
      { topicName: 'APIs, Testing & Applied Project Workflow', importanceWeightage: 7, importanceLabel: 'medium', estimatedHours: 10, prerequisites: ['Object-Oriented Programming in Python', 'Strings, File I/O & Exception Handling'] },
    ];
  } else if (g.includes('jee')) {
    topics = [
      { topicName: 'Algebra & Quadratic Foundations', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 16, prerequisites: [] },
      { topicName: 'Calculus (Limits, Derivatives & Integrals)', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 22, prerequisites: ['Algebra & Quadratic Foundations'] },
      { topicName: 'Coordinate Geometry & Vectors', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 16, prerequisites: ['Algebra & Quadratic Foundations'] },
      { topicName: 'Mechanics & Laws of Motion', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 20, prerequisites: ['Calculus (Limits, Derivatives & Integrals)'] },
      { topicName: 'Thermodynamics & Kinetic Theory', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Mechanics & Laws of Motion'] },
      { topicName: 'Electrostatics, Current & Magnetism', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 20, prerequisites: ['Mechanics & Laws of Motion'] },
      { topicName: 'Optics & Modern Physics', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Electrostatics, Current & Magnetism'] },
      { topicName: 'Atomic Structure & Chemical Bonding', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 14, prerequisites: [] },
      { topicName: 'Physical & Equilibrium Chemistry', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 16, prerequisites: ['Atomic Structure & Chemical Bonding'] },
      { topicName: 'Organic Reaction Mechanisms', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 18, prerequisites: ['Atomic Structure & Chemical Bonding'] },
    ];
  } else if (g.includes('neet')) {
    topics = [
      { topicName: 'Cell Biology & Biomolecules', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 14, prerequisites: [] },
      { topicName: 'Genetics & Molecular Inheritance', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 18, prerequisites: ['Cell Biology & Biomolecules'] },
      { topicName: 'Human Physiology', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 20, prerequisites: ['Cell Biology & Biomolecules'] },
      { topicName: 'Plant Physiology & Ecology', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Cell Biology & Biomolecules'] },
      { topicName: 'Basic Physics Mechanics & Motion', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: [] },
      { topicName: 'Electricity, Magnetism & Optics', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 16, prerequisites: ['Basic Physics Mechanics & Motion'] },
      { topicName: 'Chemical Bonding & Thermodynamics', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 14, prerequisites: [] },
      { topicName: 'Organic Chemistry & Coordination Compounds', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 16, prerequisites: ['Chemical Bonding & Thermodynamics'] },
    ];
  } else if (g.includes('placement') || g.includes('interview')) {
    topics = [
      { topicName: 'Time Complexity & Core Problem Solving', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 8, prerequisites: [] },
      { topicName: 'Arrays, Strings & Sliding Window', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 12, prerequisites: ['Time Complexity & Core Problem Solving'] },
      { topicName: 'Linked Lists, Stacks & Queues', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 10, prerequisites: ['Arrays, Strings & Sliding Window'] },
      { topicName: 'Trees, Binary Search & Heaps', importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 14, prerequisites: ['Linked Lists, Stacks & Queues'] },
      { topicName: 'Graphs & Dynamic Programming', importanceWeightage: 10, importanceLabel: 'high', estimatedHours: 18, prerequisites: ['Trees, Binary Search & Heaps'] },
      { topicName: 'DBMS, SQL & Operating Systems Core', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 12, prerequisites: [] },
      { topicName: 'Object-Oriented Design & System Architecture', importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 12, prerequisites: ['DBMS, SQL & Operating Systems Core'] },
      { topicName: 'Quantitative Aptitude & Behavioral Interviews', importanceWeightage: 7, importanceLabel: 'medium', estimatedHours: 8, prerequisites: [] },
    ];
  } else {
    topics = [
      { topicName: `${goalDisplay}: Core Foundations & Terminology`, importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 8, prerequisites: [] },
      { topicName: `${goalDisplay}: Essential Building Blocks`, importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 10, prerequisites: [`${goalDisplay}: Core Foundations & Terminology`] },
      { topicName: `${goalDisplay}: Core Methods & Workflows`, importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 10, prerequisites: [`${goalDisplay}: Essential Building Blocks`] },
      { topicName: `${goalDisplay}: Applied Problem Solving`, importanceWeightage: 9, importanceLabel: 'high', estimatedHours: 12, prerequisites: [`${goalDisplay}: Core Methods & Workflows`] },
      { topicName: `${goalDisplay}: Intermediate Analysis & Edge Cases`, importanceWeightage: 7, importanceLabel: 'medium', estimatedHours: 10, prerequisites: [`${goalDisplay}: Applied Problem Solving`] },
      { topicName: `${goalDisplay}: System Integration & Optimization`, importanceWeightage: 7, importanceLabel: 'medium', estimatedHours: 10, prerequisites: [`${goalDisplay}: Intermediate Analysis & Edge Cases`] },
      { topicName: `${goalDisplay}: High-Weightage Practice Drills`, importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 12, prerequisites: [`${goalDisplay}: Applied Problem Solving`] },
      { topicName: `${goalDisplay}: Capstone Synthesis & Timed Review`, importanceWeightage: 8, importanceLabel: 'high', estimatedHours: 10, prerequisites: [`${goalDisplay}: System Integration & Optimization`] },
    ];
  }

  return topics.slice(0, Math.max(4, Math.min(topics.length, targetCount)));
}

export async function researchGoalSyllabus(params: {
  goalName: string;
  variant?: string;
  knowledgeLevel?: KnowledgeLevel;
  totalDays: number;
}): Promise<{
  topics: GoalTopicItem[];
  searchVerified: boolean;
  searchNotice: string;
  citations: Array<{ url: string; title?: string }>;
}> {
  const goalDisplay = params.variant
    ? `${params.goalName} (${params.variant})`
    : params.goalName;
  const targetTopicCount =
    params.totalDays <= 10 ? 6 : params.totalDays <= 25 ? 8 : params.totalDays <= 60 ? 10 : 12;

  const ai = getGenAIClient(12000);
  if (ai) {
    // 1. Try web-grounded search first to retrieve official syllabus / curriculum + weightages
    const searchPrompt = `Search the web for the official syllabus, curriculum, or standard learning roadmap and topic-wise exam weightage / importance for: "${goalDisplay}".
Student knowledge level: ${params.knowledgeLevel || 'intermediate'}. Target duration: ${params.totalDays} days.
Return ONLY valid JSON (no prose outside JSON) with shape:
{
  "topics": [
    {
      "topicName": "Specific real syllabus topic name",
      "importanceWeightage": 1-10,
      "estimatedHours": number,
      "prerequisites": ["Exact topicName of prerequisite if any"],
      "subtopics": ["key subtopic 1", "key subtopic 2"]
    }
  ]
}
Include ${targetTopicCount} distinct, authoritative syllabus/curriculum topics ordered logically from prerequisites to advanced topics.`;

    try {
      const interaction = await runWithTimeout(
        ai.interactions.create({
          model: PRIMARY_MODEL,
          input: searchPrompt,
          tools: [{ type: 'google_search' }],
          store: false,
        } as Parameters<typeof ai.interactions.create>[0]),
        9000,
      );

      if (interaction && 'output_text' in interaction) {
        const parsed = extractJsonObject(interaction.output_text ?? '');
        const rawTopics = Array.isArray(parsed?.topics) ? parsed.topics : [];
        const topics = sanitizeTopics(rawTopics);
        const citations = extractCitations(
          interaction as Parameters<typeof extractCitations>[0],
        );
        if (topics.length >= 4) {
          return {
            topics,
            searchVerified: citations.length > 0,
            searchNotice:
              citations.length > 0
                ? `Syllabus & topic weightages verified via live web search (${citations.length} source${citations.length > 1 ? 's' : ''}).`
                : 'Syllabus researched via Gemini; explicit web source links were limited, so verify critical exam dates.',
            citations,
          };
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`Goal research google_search (${PRIMARY_MODEL}) failed:`, msg);
    }

    // 2. Search unavailable/timed out -> structured model-knowledge fallback (explicitly marked unverified!)
    const fallbackPrompt = `Build an authoritative ${targetTopicCount}-topic syllabus/curriculum for "${goalDisplay}" (student level: ${params.knowledgeLevel || 'intermediate'}, ${params.totalDays} days).
Return JSON with "topics": [{"topicName": "...", "importanceWeightage": 1..10, "estimatedHours": number, "prerequisites": ["..."], "subtopics": ["..."]}].`;

    const unverifiedRes = await createInteractionResilientDetailed(
      ai,
      {
        input: fallbackPrompt,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              topics: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    topicName: { type: 'string' },
                    importanceWeightage: { type: 'integer' },
                    estimatedHours: { type: 'number' },
                    prerequisites: { type: 'array', items: { type: 'string' } },
                    subtopics: { type: 'array', items: { type: 'string' } },
                  },
                  required: ['topicName', 'importanceWeightage', 'estimatedHours', 'prerequisites'],
                },
              },
            },
            required: ['topics'],
          },
        } as unknown as Record<string, unknown>,
      },
      7000,
    );

    if (unverifiedRes.interaction && 'output_text' in unverifiedRes.interaction) {
      const parsed = extractJsonObject(unverifiedRes.interaction.output_text ?? '');
      const rawTopics = Array.isArray(parsed?.topics) ? parsed.topics : [];
      const topics = sanitizeTopics(rawTopics);
      if (topics.length >= 4) {
        return {
          topics,
          searchVerified: false,
          searchNotice:
            'Online syllabus search was unavailable, so this topic list uses AI knowledge and is NOT web-verified.',
          citations: [],
        };
      }
    }
  }

  return {
    topics: buildBaselineSyllabusFallback(goalDisplay, targetTopicCount),
    searchVerified: false,
    searchNotice:
      'Online syllabus search was unavailable, so this topic list uses an unverified baseline curriculum and is NOT web-verified.',
    citations: [],
  };
}

function buildDeterministicTopicQuestions(params: {
  goalDisplay: string;
  topic: GoalTopicItem;
  count: number;
  excludeSet: Set<string>;
  seedOffset: number;
}): AssignmentQuestionItem[] {
  const { goalDisplay, topic, count, excludeSet, seedOffset } = params;
  const sub = topic.subtopics?.[0] || topic.topicName;
  const sub2 = topic.subtopics?.[1] || `${topic.topicName} principles`;
  const results: AssignmentQuestionItem[] = [];

  const bank: Array<{
    difficulty: 'easy' | 'medium' | 'hard';
    stem: (variantTag: string) => string;
    options: [string, string, string, string];
    correctIndex: number;
    explanation: string;
  }> = [
    {
      difficulty: 'easy',
      stem: (v) =>
        `[${goalDisplay}] What is the primary foundational principle tested in "${topic.topicName}"${v}?`,
      options: [
        `Understanding governing definitions, assumptions, and core relationships of ${sub}`,
        `Memorizing final answers without checking preconditions`,
        `Ignoring units, domain limits, and boundary inputs`,
        `Skipping foundational prerequisites before solving problems`,
      ],
      correctIndex: 0,
      explanation: `Strong mastery of ${topic.topicName} begins with its governing definitions and validity assumptions.`,
    },
    {
      difficulty: 'easy',
      stem: (v) =>
        `[${goalDisplay}] Before applying a standard formula or technique in "${topic.topicName}"${v}, what must you check first?`,
      options: [
        `Whether the problem satisfies the required boundary conditions and constraints`,
        `Whether the question contains the longest word count`,
        `Only the last numerical value in the prompt`,
        `None — every rule applies identically to all edge cases`,
      ],
      correctIndex: 0,
      explanation: `Checking constraints and preconditions prevents classic exam traps in ${topic.topicName}.`,
    },
    {
      difficulty: 'easy',
      stem: (v) =>
        `[${goalDisplay}] Which statement accurately describes how "${topic.topicName}" connects to real ${goalDisplay} problems${v}?`,
      options: [
        `It serves as a reusable analytical building block in ${sub2}`,
        `It is strictly isolated and never appears alongside other topics`,
        `It only matters for definitions and never in applied scenarios`,
        `It contradicts prerequisite fundamentals`,
      ],
      correctIndex: 0,
      explanation: `${topic.topicName} connects directly to applied problem solving and downstream topics.`,
    },
    {
      difficulty: 'medium',
      stem: (v) =>
        `[${goalDisplay}] Consider a typical ${goalDisplay} scenario involving "${sub}"${v}: if a key input parameter doubles while constraints hold, what is the best first diagnostic step?`,
      options: [
        `Trace the exact dependency law (linear, inverse, exponential, or conditional) relating input to output`,
        `Assume output always halves regardless of the governing law`,
        `Drop all intermediate terms immediately`,
        `Replace the analytical model with guesswork`,
      ],
      correctIndex: 0,
      explanation: `Tracing the governing dependency law lets you predict scaling accurately in ${topic.topicName}.`,
    },
    {
      difficulty: 'medium',
      stem: (v) =>
        `[${goalDisplay}] When solving a multi-step "${topic.topicName}" problem under timed conditions${v}, which verification check catches the most errors?`,
      options: [
        `Checking dimensional/type consistency, limiting cases, and boundary values`,
        `Re-reading the first line without checking intermediate steps`,
        `Choosing the numerically largest option`,
        `Avoiding step-by-step decomposition`,
      ],
      correctIndex: 0,
      explanation: `Limiting-case and consistency checks rapidly expose algebraic or logic slips in ${topic.topicName}.`,
    },
    {
      difficulty: 'medium',
      stem: (v) =>
        `[${goalDisplay}] In "${topic.topicName}"${v}, why do students commonly lose marks on medium-difficulty questions?`,
      options: [
        `Misapplying a special-case shortcut outside its valid assumptions`,
        `Writing down the known inputs and constraints clearly`,
        `Testing the result against a simple base case`,
        `Reviewing prerequisite relationships before solving`,
      ],
      correctIndex: 0,
      explanation: `Special-case shortcuts only hold under strict assumptions; always verify them first.`,
    },
    {
      difficulty: 'medium',
      stem: (v) =>
        `[${goalDisplay}] Which approach best handles an unfamiliar twist on "${sub2}" during an assessment${v}?`,
      options: [
        `Break the problem into sub-components grounded in first principles of ${topic.topicName}`,
        `Abandon first principles and rely solely on pattern memory`,
        `Assume two unrelated variables are always equal`,
        `Skip checking the final output against problem constraints`,
      ],
      correctIndex: 0,
      explanation: `Decomposing an unfamiliar problem into first-principle sub-steps reliably unlocks the solution.`,
    },
    {
      difficulty: 'hard',
      stem: (v) =>
        `[${goalDisplay}] An advanced question combines "${topic.topicName}" with edge-case constraints${v}. Which conclusion is guaranteed to be sound?`,
      options: [
        `Only a solution satisfying both the core invariant of ${topic.topicName} and every boundary constraint is valid`,
        `An approximate guess that violates one boundary constraint is still exact`,
        `Edge-case behavior can always be ignored in high-weightage questions`,
        `Prerequisite assumptions cease to apply in combined problems`,
      ],
      correctIndex: 0,
      explanation: `In combined/hard questions, both the core invariant and every boundary constraint must hold simultaneously.`,
    },
    {
      difficulty: 'hard',
      stem: (v) =>
        `[${goalDisplay}] Suppose two candidate methods appear to solve a hard "${topic.topicName}" problem differently${v}. What is the rigorous way to resolve the discrepancy?`,
      options: [
        `Verify which method preserves domain validity and test both on a small concrete counterexample`,
        `Pick whichever method took fewer lines without checking validity`,
        `Average the two incompatible answers`,
        `Ignore the domain restriction and keep both answers`,
      ],
      correctIndex: 0,
      explanation: `Testing on a small concrete case and checking domain validity immediately reveals hidden invalid assumptions.`,
    },
    {
      difficulty: 'hard',
      stem: (v) =>
        `[${goalDisplay}] Which diagnostic insight best strengthens long-term accuracy on high-weightage "${topic.topicName}" problems${v}?`,
      options: [
        `Comparing why wrong distractors fail (off-by-one, sign flip, violated constraint) during post-problem review`,
        `Doing only easy questions repeatedly without feedback`,
        `Avoiding timed mixed-difficulty practice`,
        `Never revisiting missed questions after a week`,
      ],
      correctIndex: 0,
      explanation: `Analyzing distractor failure modes builds sharp error-detection habits for tough ${goalDisplay} questions.`,
    },
  ];

  let attemptRound = 0;
  while (results.length < count && attemptRound < 6) {
    for (let i = 0; i < bank.length && results.length < count; i++) {
      const tpl = bank[i];
      const tag = attemptRound === 0 && seedOffset === 0 ? '' : ` (Set #${seedOffset + attemptRound + 1})`;
      const questionText = tpl.stem(tag);
      const qHash = hashQuestionPrompt(topic.topicName, questionText);
      if (excludeSet.has(qHash)) continue;
      excludeSet.add(qHash);

      // Deterministic option rotation so correctIndex isn't always 0
      const shift = (i + seedOffset + attemptRound) % 4;
      const rotated = [0, 1, 2, 3].map((idx) => tpl.options[(idx - shift + 4) % 4]) as [
        string,
        string,
        string,
        string,
      ];
      const correctIndex = (tpl.correctIndex + shift) % 4;

      results.push({
        id: `q-${qHash}-${results.length + 1}`,
        topicName: topic.topicName,
        difficulty: tpl.difficulty,
        questionText,
        options: rotated,
        correctIndex,
        explanation: tpl.explanation,
        questionHash: qHash,
      });
    }
    attemptRound++;
  }

  return results;
}

export async function generateTopicQuestionsBatch(params: {
  goalName: string;
  variant?: string;
  knowledgeLevel?: KnowledgeLevel;
  topic: GoalTopicItem;
  count: number;
  excludeHashes: Set<string>;
  seedOffset?: number;
}): Promise<AssignmentQuestionItem[]> {
  const goalDisplay = params.variant
    ? `${params.goalName} (${params.variant})`
    : params.goalName;
  const count = Math.max(1, Math.min(12, params.count));
  const ai = getGenAIClient(15000);
  const collected: AssignmentQuestionItem[] = [];

  if (ai) {
    const easyCount = Math.max(1, Math.round(count * 0.3));
    const hardCount = Math.max(1, Math.round(count * 0.3));
    const medCount = Math.max(0, count - easyCount - hardCount);

    const prompt = `Create exactly ${count} authentic, non-trivial multiple-choice questions for the goal "${goalDisplay}" specifically on the topic "${params.topic.topicName}"${
      params.topic.subtopics?.length
        ? ` (covering subtopics: ${params.topic.subtopics.join(', ')})`
        : ''
    }.
Match the exact exam/skill question style of "${goalDisplay}" (e.g., numerical/conceptual reasoning for engineering/science exams, code tracing/debugging for programming, analytical case questions for aptitude/civil exams).
Difficulty mix: ${easyCount} easy, ${medCount} medium, ${hardCount} hard.
Student knowledge level: ${params.knowledgeLevel || 'intermediate'}.
${params.seedOffset ? `Generate a fresh variation set (#${params.seedOffset + 1}) completely distinct from standard intro questions.` : ''}
Return ONLY JSON with shape:
{
  "questions": [
    {
      "difficulty": "easy" | "medium" | "hard",
      "questionText": "...",
      "options": ["Option A", "Option B", "Option C", "Option D"],
      "correctIndex": 0,
      "explanation": "Concise explanation of why the correct option works and why key traps fail."
    }
  ]
}`;

    const res = await createInteractionResilientDetailed(
      ai,
      {
        input: prompt,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              questions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    difficulty: { type: 'string' },
                    questionText: { type: 'string' },
                    options: { type: 'array', items: { type: 'string' } },
                    correctIndex: { type: 'integer' },
                    explanation: { type: 'string' },
                  },
                  required: ['difficulty', 'questionText', 'options', 'correctIndex', 'explanation'],
                },
              },
            },
            required: ['questions'],
          },
        } as unknown as Record<string, unknown>,
      },
      14000,
    );

    if (res.interaction && 'output_text' in res.interaction) {
      const parsed = extractJsonObject(res.interaction.output_text ?? '');
      const rawQs = Array.isArray(parsed?.questions) ? parsed.questions : [];
      for (const item of rawQs) {
        if (collected.length >= count) break;
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const qText = String(obj.questionText || '').trim();
        const opts = Array.isArray(obj.options) ? obj.options.map((o) => String(o).trim()).slice(0, 4) : [];
        if (!qText || opts.length !== 4 || opts.some((o) => !o)) continue;

        const qHash = hashQuestionPrompt(params.topic.topicName, qText);
        if (params.excludeHashes.has(qHash)) continue;
        params.excludeHashes.add(qHash);

        const diffRaw = String(obj.difficulty || 'medium').toLowerCase();
        const difficulty: 'easy' | 'medium' | 'hard' =
          diffRaw === 'easy' || diffRaw === 'hard' ? diffRaw : 'medium';

        collected.push({
          id: `q-${qHash}-${collected.length + 1}`,
          topicName: params.topic.topicName,
          difficulty,
          questionText: qText,
          options: [opts[0], opts[1], opts[2], opts[3]],
          correctIndex: Math.max(0, Math.min(3, Number(obj.correctIndex) || 0)),
          explanation: String(obj.explanation || 'Review the core concept and constraints.'),
          questionHash: qHash,
        });
      }
    }
  }

  // Top up with deterministic non-repeating fallback questions if any were skipped or AI quota failed
  if (collected.length < count) {
    const needed = count - collected.length;
    const extra = buildDeterministicTopicQuestions({
      goalDisplay,
      topic: params.topic,
      count: needed,
      excludeSet: params.excludeHashes,
      seedOffset: params.seedOffset ?? 0,
    });
    collected.push(...extra);
  }

  return collected.slice(0, count);
}

export async function generateQuestionsForTopics(params: {
  goalName: string;
  variant?: string;
  knowledgeLevel?: KnowledgeLevel;
  topicCounts: Array<{ topic: GoalTopicItem; count: number }>;
  existingHashes: string[];
  seedOffset?: number;
}): Promise<{
  questions: AssignmentQuestionItem[];
  newHashes: string[];
}> {
  const excludeSet = new Set<string>(params.existingHashes);
  const allQuestions: AssignmentQuestionItem[] = [];
  const newHashes: string[] = [];

  // Process up to 3 topics concurrently to stay fast and avoid rate-limit spikes
  const concurrency = 3;
  for (let i = 0; i < params.topicCounts.length; i += concurrency) {
    const chunk = params.topicCounts.slice(i, i + concurrency);
    const batches = await Promise.all(
      chunk.map((tc) =>
        generateTopicQuestionsBatch({
          goalName: params.goalName,
          variant: params.variant,
          knowledgeLevel: params.knowledgeLevel,
          topic: tc.topic,
          count: tc.count,
          excludeHashes: excludeSet,
          seedOffset: params.seedOffset,
        }),
      ),
    );
    for (const batch of batches) {
      for (const q of batch) {
        allQuestions.push(q);
        newHashes.push(q.questionHash);
      }
    }
  }

  return { questions: allQuestions, newHashes };
}
