import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTeachingSystemInstruction,
  detectExplicitLanguageRequest,
  detectScriptLanguage,
  detectStyleChangeIntent,
  getBcp47ForLanguage,
  mergeLearningPreferences,
  normalizeAdjustmentToMethods,
  sanitizeTextForSpeech,
} from '../src/services/teachingProfile';

test('detectExplicitLanguageRequest recognizes natural language switch prompts', () => {
  assert.equal(detectExplicitLanguageRequest('explain voltage in Telugu'), 'Telugu');
  assert.equal(detectExplicitLanguageRequest('Please answer in Hindi'), 'Hindi');
  assert.equal(detectExplicitLanguageRequest('Switch to Tamil'), 'Tamil');
  assert.equal(detectExplicitLanguageRequest('Telugu lo cheppu'), 'Telugu');
  assert.equal(detectExplicitLanguageRequest('What is Newton second law?'), null);
});

test('detectScriptLanguage identifies non-Latin scripts accurately', () => {
  assert.equal(detectScriptLanguage('వోల్టేజ్ అంటే ఏమిటి?'), 'Telugu');
  assert.equal(detectScriptLanguage('वोल्टेज क्या है?'), 'Hindi');
  assert.equal(detectScriptLanguage('What is current?'), null);
});

test('detectStyleChangeIntent triggers only on style-change requests', () => {
  assert.equal(detectStyleChangeIntent('change my explanation style'), true);
  assert.equal(detectStyleChangeIntent('I want to change my learning style'), true);
  assert.equal(detectStyleChangeIntent('Explain Ohm law step by step'), false);
});

test('getBcp47ForLanguage maps languages to Web Speech BCP-47 locales', () => {
  assert.equal(getBcp47ForLanguage('English'), 'en-US');
  assert.equal(getBcp47ForLanguage('Telugu'), 'te-IN');
  assert.equal(getBcp47ForLanguage('Hindi'), 'hi-IN');
  assert.equal(getBcp47ForLanguage('Tamil'), 'ta-IN');
  assert.equal(getBcp47ForLanguage('Spanish'), 'es-ES');
});

test('mergeLearningPreferences keeps style, language, and deduplicates extraMethods safely', () => {
  const initial = mergeLearningPreferences(null, {
    style: 'Real-life example / analogy',
    language: 'english',
    extraMethods: [],
  });
  assert.equal(initial.style, 'Real-life example / analogy');
  assert.equal(initial.language, 'English');
  assert.deepEqual(initial.extraMethods, []);

  const updated = mergeLearningPreferences(initial, {
    extraMethod: 'A flowchart',
  });
  assert.deepEqual(updated.extraMethods, ['A flowchart']);

  const switchedLang = mergeLearningPreferences(updated, {
    language: 'Telugu',
  });
  assert.equal(switchedLang.language, 'Telugu');
  assert.deepEqual(switchedLang.extraMethods, ['A flowchart']);
});

test('normalizeAdjustmentToMethods separates language switch vs method addition', () => {
  assert.deepEqual(normalizeAdjustmentToMethods('Telugu'), { languageSwitch: 'Telugu' });
  assert.deepEqual(normalizeAdjustmentToMethods('Simpler words'), { extraMethod: 'Simpler words' });
  assert.deepEqual(normalizeAdjustmentToMethods('A flowchart'), { extraMethod: 'A flowchart' });
});

test('buildTeachingSystemInstruction enforces friendly 5-part structure, language, and diagrams', () => {
  const analogyPrompt = buildTeachingSystemInstruction({
    prefs: { style: 'Real-life example / analogy', language: 'Telugu', extraMethods: ['Simpler words'] },
    hasDocs: false,
    activeLanguage: 'Telugu',
    adjustment: 'A flowchart',
  });

  assert.match(analogyPrompt, /Real-Life Analogy First/i);
  assert.match(analogyPrompt, /Simple Definition/i);
  assert.match(analogyPrompt, /Where It's Used in Real Life/i);
  assert.match(analogyPrompt, /Why You Should Learn It/i);
  assert.match(analogyPrompt, /How It Connects to Related Topics/i);
  assert.match(analogyPrompt, /naturally in Telugu/i);
  assert.match(analogyPrompt, /DIAGRAM \/ FLOWCHART RULE/i);

  const filePrompt = buildTeachingSystemInstruction({
    prefs: { style: 'Step-by-step', language: 'English', extraMethods: [] },
    hasDocs: true,
    activeLanguage: 'English',
  });
  assert.match(filePrompt, /FILE-READING RULES/i);
  assert.match(filePrompt, /Do not describe the file or its layout/i);
  assert.match(filePrompt, /Step-by-Step Breakdown/i);
});

test('sanitizeTextForSpeech strips markdown, code diagrams, LaTeX, and box symbols for natural TTS', () => {
  const md = [
    '## Simple Definition',
    '**Voltage** is the *electrical push* `V = I * R`.',
    '```',
    '[Battery] --> [Resistor] --> [LED]',
    '```',
    '- Used in [Electronics](https://example.com)',
  ].join('\n');

  const spoken = sanitizeTextForSpeech(md);
  assert.doesNotMatch(spoken, /[#*`\[\]()]/);
  assert.doesNotMatch(spoken, /https?:\/\//);
  assert.doesNotMatch(spoken, /Battery|Resistor|-->/);
  assert.match(spoken, /Simple Definition/);
  assert.match(spoken, /Voltage is the electrical push/);
});
