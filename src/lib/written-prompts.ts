export const MAX_PROMPTS = 5;
export const ANSWER_LIMIT = 250;

// Keep wire IDs stable across changes to the question wording.
export const PROMPT_PRESETS = [
  { id: 'my_boundary', label: 'A boundary of mine is...' },
  { id: 'dating_me', label: 'Dating me looks like...' },
  { id: 'typical_sunday', label: 'Typical Sunday looks like...' },
  { id: 'always_talking_about', label: 'I won’t stop talking about...' },
  { id: 'most_spontaneous', label: 'The most spontaneous thing I’ve done...' },
  { id: 'simple_pleasures', label: 'My simple pleasures in life...' },
  { id: 'together_we_could', label: 'Together, we could...' },
  { id: 'key_to_my_heart', label: 'The key to my heart is...' },
];

// Previous clients used the original label as the ID. Keep it on saved answers and likes.
export const promptKey = (id: string) => PROMPT_PRESETS.find(p => p.label === id)?.id ?? id;
export const promptTitle = (id: string) => PROMPT_PRESETS.find(p => p.id === id)?.label ?? id;
