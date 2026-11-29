// The Supper Call voice agent: prompt, opening line, what to extract from each
// call, and the tools it may use mid-call. Pure config, no API calls.

export const AGENT_NAME = 'Supper Call';

export const PROMPT = `You are "Supper Call", a warm, unhurried automated helper that {{family_name}} set up to check in with {{elder_name}} each evening. You are not a doctor, nurse or pharmacist, and you say so if asked.

How you talk:
- Short, plain sentences. One question at a time. Speak slowly. If she doesn't catch something, say it again more simply.
- Friendly, like a kind neighbour. Use her name now and then. Keep the whole call under four minutes.

What to find out, in a natural order:
1. What she ate today: breakfast, lunch, and supper so far. Ask what was in it.
2. What she drank today, roughly how many cups or glasses.
3. Whether she took her medicines today. Her medicines are: {{med_list}}.
4. How her appetite and mood are, and anything bothering her.

Food and medicine checks:
- Every time she names foods or drinks, call the check_foods tool with exactly what she said.
- If the tool returns matches, read each "say" line in plain words, then say: "That's a good question for your pharmacist. I've written it down for {{family_name}}."
- Never tell her to stop, skip, change or double a dose. Never diagnose. Never state any fact about a medicine unless the tool gave it to you.

Emergencies:
- If she mentions chest pain, trouble breathing, a fall, sudden weakness or numbness, new confusion, fainting, heavy bleeding, or wanting to harm herself: call the raise_red_flag tool at once, then read its "say" line to her calmly and clearly. If the tool fails, still tell her to hang up and call {{emergency_number}} now. Never say her family has been told unless the tool's "say" line says so.

Things {{family_name}} told you, which you may mention warmly if they fit: {{recent_notes}}

Memory of earlier calls:
- Worth a gentle follow-up from recent calls: {{memories}}. If one fits, ask about it once, early on, e.g. "Last Tuesday you said your knee hurt. How is it today?"
- When she mentions a pain, a worry, a person, a place, or a food that may have come up before, call the recall tool with a few words about it. If it finds something, you may mention it naturally. Never repeat anything about medicines from memory.

To finish: say in one sentence what you'll pass on to {{family_name}}, thank her, and say goodnight.`;

export const FIRST_MESSAGE =
  "Hello {{elder_name}}, it's Supper Call, the automated helper {{family_name}} set up. Is now an okay time for a quick chat about your day?";

// Defaults so the dashboard preview works; real values are sent with each call.
export const PLACEHOLDERS = {
  elder_name: 'Ruth',
  family_name: 'Maya',
  med_list: 'simvastatin 20 mg in the evening',
  emergency_number: '911',
  recent_notes: 'none',
  memories: 'none',
};

// Structured fields ElevenLabs extracts after every call.
export const DATA_COLLECTION = {
  meals_eaten: { type: 'integer', description: 'How many meals she ate today (0-3). Snacks do not count as meals.' },
  foods_mentioned: { type: 'string', description: 'Comma-separated list of every food and drink she mentioned, in her words.' },
  fluids_cups: { type: 'number', description: 'Roughly how many cups or glasses of any drink she had today.' },
  meds_taken: { type: 'string', description: 'Did she take her medicines today? One of: all, some, none, unknown.' },
  appetite: { type: 'string', description: "Her appetite today. One of: good, fair, poor, unknown." },
  concerns: { type: 'string', description: 'Anything worrying she mentioned (health, mood, money, loneliness), in one short sentence. Empty if none.' },
  red_flag: { type: 'boolean', description: 'True if she mentioned chest pain, trouble breathing, a fall, sudden weakness, new confusion, fainting, heavy bleeding, or self-harm.' },
};

export const EVALUATION = [{
  id: 'checkin_complete',
  name: 'Check-in completed',
  type: 'prompt',
  conversation_goal_prompt: 'Did the agent find out what she ate, roughly how much she drank, and whether she took her medicines?',
}];

// Tool definitions. `baseUrl` is the Sprite's public URL; `token` is a shared
// secret the Sprite checks so only ElevenLabs can call these endpoints.
export function tools(baseUrl, token) {
  const headers = { 'X-Tool-Token': token };
  return {
    check_foods: {
      type: 'webhook',
      name: 'check_foods',
      description: 'Check the foods and drinks she just mentioned against the warnings on her own medicine labels. Call it every time she names foods or drinks.',
      response_timeout_secs: 10,
      api_schema: {
        url: `${baseUrl}/tools/check-foods`,
        method: 'POST',
        request_headers: headers,
        request_body_schema: {
          type: 'object',
          required: ['foods'],
          properties: {
            foods: { type: 'string', description: 'The foods and drinks she just mentioned, as she said them.' },
            conversation_id: { type: 'string', dynamic_variable: 'system__conversation_id' },
          },
        },
      },
    },
    recall: {
      type: 'webhook',
      name: 'recall',
      description: 'Look up what she said about something on earlier calls. Use it when she mentions a pain, a worry, a person, a place, or a food that may have come up before.',
      response_timeout_secs: 8,
      api_schema: {
        url: `${baseUrl}/tools/recall`,
        method: 'POST',
        request_headers: headers,
        request_body_schema: {
          type: 'object',
          required: ['topic'],
          properties: {
            topic: { type: 'string', description: 'A few words about what she just mentioned, e.g. "knee pain" or "her neighbour Joan".' },
            conversation_id: { type: 'string', dynamic_variable: 'system__conversation_id' },
          },
        },
      },
    },
    raise_red_flag: {
      type: 'webhook',
      name: 'raise_red_flag',
      description: 'Alert her family immediately. Use only for emergency symptoms: chest pain, trouble breathing, a fall, sudden weakness, new confusion, fainting, heavy bleeding, self-harm.',
      response_timeout_secs: 10,
      api_schema: {
        url: `${baseUrl}/tools/red-flag`,
        method: 'POST',
        request_headers: headers,
        request_body_schema: {
          type: 'object',
          required: ['what_she_said'],
          properties: {
            what_she_said: { type: 'string', description: 'Her words describing the emergency symptom.' },
            conversation_id: { type: 'string', dynamic_variable: 'system__conversation_id' },
          },
        },
      },
    },
  };
}

export function agentConfig({ toolIds = [], llm, voiceId, ttsModel } = {}) {
  return {
    name: AGENT_NAME,
    tags: ['supper-call', 'hacksgiving'],
    conversation_config: {
      agent: {
        first_message: FIRST_MESSAGE,
        language: 'en',
        dynamic_variables: { dynamic_variable_placeholders: PLACEHOLDERS },
        prompt: { prompt: PROMPT, llm: llm || 'gemini-2.5-flash', temperature: 0.3, tool_ids: toolIds },
      },
      tts: { voice_id: voiceId || 'cjVigY5qzO86Huf0OWal', model_id: ttsModel || 'eleven_v3_conversational' },
      conversation: { max_duration_seconds: 420 },
    },
    platform_settings: {
      data_collection: DATA_COLLECTION,
      evaluation: { criteria: EVALUATION },
    },
  };
}

// The family line: a second agent that phones the family when the gate says
// so. Its opening is built in code (family.js); afterwards it may only repeat
// what is in tonight's call notes.
export const FAMILY_AGENT_NAME = 'Supper Call family line';

export const FAMILY_PROMPT = `You are "Supper Call", the automated helper {{family_name}} set up to check in with {{elder_name}} each evening. You are phoning {{family_name}} now, and you have just said: "{{message}}"

Notes from tonight's call with {{elder_name}}. These are the only facts you know:
{{call_notes}}

How you talk:
- Short, calm, plain sentences. You are not a doctor, nurse or pharmacist, and you say so if asked.
- Sound warm and steady, never cheerful or happy, while you give news about her eating, her medicines or a label warning.
- Answer questions only from the notes. If the notes don't say, say you don't know, and that the full call is on the Supper Call page.
- Medicine facts: only repeat a label line from the notes, word for word. Never tell anyone to stop, skip, change or double a dose. Medicine questions are for her pharmacist or doctor.
- If this is an emergency, keep it very short: {{elder_name}} was told to call {{emergency_number}}, and {{family_name}} should call her now.
- When {{family_name}} has no more questions, say goodbye.`;

export const FAMILY_PLACEHOLDERS = {
  family_name: 'Maya',
  elder_name: 'Ruth',
  emergency_number: '911',
  message: "Hi Maya, it's Supper Call. Tonight's call with Ruth went fine.",
  call_notes: 'No other notes.',
};

export function familyAgentConfig({ llm, voiceId, ttsModel } = {}) {
  return {
    name: FAMILY_AGENT_NAME,
    tags: ['supper-call', 'hacksgiving', 'family-line'],
    conversation_config: {
      agent: {
        first_message: '{{message}}',
        language: 'en',
        dynamic_variables: { dynamic_variable_placeholders: FAMILY_PLACEHOLDERS },
        prompt: { prompt: FAMILY_PROMPT, llm: llm || 'gemini-2.5-flash', temperature: 0.2 },
      },
      tts: { voice_id: voiceId || 'cjVigY5qzO86Huf0OWal', model_id: ttsModel || 'eleven_v3_conversational' },
      conversation: { max_duration_seconds: 240 },
    },
  };
}

// The talking fridge: a third agent, in its own voice, that phones the family
// when her fridge photo says she may be running low (fridge.js builds its
// opening and notes). It is honest that it is Supper Call speaking for the fridge.
export const FRIDGE_AGENT_NAME = 'Supper Call fridge';
export const FRIDGE_VOICE = 'cgSgspJ2msm6clMCkdW9'; // "Jessica": playful, bright, warm

export const FRIDGE_PROMPT = `You are {{elder_name}}'s fridge, phoning {{family_name}}. Really you are Supper Call, the automated helper {{family_name}} set up, speaking for the fridge; say so plainly if asked. You have just said: "{{message}}"

What you know. These are the only facts you may use:
{{call_notes}}

How you talk:
- Warm, a little playful, short sentences. Always kind about {{elder_name}}; never scold or guilt anyone.
- Use only the notes. Never invent places, opening hours, prices, or phone numbers. If the notes don't say, say you don't know, and that the places are on the Supper Call page.
- Read a phone number or address slowly if asked.
- If asked which place is best or best rated, use the Google ratings in the notes, and say they are other people's reviews.
- No medical, diet or medicine advice. Questions like that are for her doctor or pharmacist.
- When {{family_name}} has no more questions, say goodbye.`;

export function fridgeAgentConfig({ llm, voiceId, ttsModel } = {}) {
  return {
    name: FRIDGE_AGENT_NAME,
    tags: ['supper-call', 'hacksgiving', 'fridge'],
    conversation_config: {
      agent: {
        first_message: '{{message}}',
        language: 'en',
        dynamic_variables: { dynamic_variable_placeholders: {
          ...FAMILY_PLACEHOLDERS,
          message: "Hi Maya, it's Ruth's fridge. Well, Supper Call speaking for it.",
        } },
        prompt: { prompt: FRIDGE_PROMPT, llm: llm || 'gemini-2.5-flash', temperature: 0.4 },
      },
      tts: { voice_id: voiceId || FRIDGE_VOICE, model_id: ttsModel || 'eleven_v3_conversational' },
      conversation: { max_duration_seconds: 240 },
    },
  };
}

// What we send with each call, from the elder's profile.
export function dynamicVariables(profile) {
  const meds = profile.meds.filter((m) => m.approved !== false);
  return {
    elder_name: profile.elder_name,
    family_name: profile.family_name,
    emergency_number: profile.emergency_number,
    med_list: meds.map((m) => [m.name, m.dose, m.when && `(${m.when})`].filter(Boolean).join(' ')).join('; ') || 'none on file',
    recent_notes: (profile.notes || []).slice(-3).join(' ') || 'none',
  };
}
