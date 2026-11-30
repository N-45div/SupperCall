# Supper Call

[![tests](https://github.com/N-45div/SupperCall/actions/workflows/test.yml/badge.svg)](https://github.com/N-45div/SupperCall/actions/workflows/test.yml) [![live demo](https://img.shields.io/badge/live_demo-try_it,_no_login-c2562b)](https://supper-call-app-b62uc.sprites.app/demo) [![license: MIT](https://img.shields.io/badge/license-MIT-3a2a35)](LICENSE)

**Every evening it phones Ruth, who lives alone. It asks what she ate and took, checks her answers against the food warnings on her own medicine labels, word for word, and phones her family only when it matters. Her fridge can phone them too.**

One Fly.io **Sprite** that sleeps between calls, built for Fly.io **Hacksgiving** (Nov 2026). Six **Sprites connectors** (TypeSafe, Pinecone, Apify, Ollama, ElevenLabs, Pushover), so no provider API key is on the machine. Any phone works; she needs no app.

**[Try it, no login](https://supper-call-app-b62uc.sprites.app/demo)** · [Film (1:46)](https://supper-call-app-b62uc.sprites.app/demo) · [36 evenings, scored](EVAL.md) · [Every claim, with its evidence](#every-claim-with-its-evidence)

> **36 scripted evenings, live TypeSafe:** ordinary evenings that phoned the family **0 of 12** · label warnings caught **10 of 10** · worries passed on **8 of 8** · emergencies **5 of 6** (the miss is explained in [EVAL.md](EVAL.md)). Raw run: [`docs/runs/2026-11-30-evenings.json`](docs/runs/2026-11-30-evenings.json)

## For judges: try it in a minute, no phone and no login

**[supper-call-app-b62uc.sprites.app/demo](https://supper-call-app-b62uc.sprites.app/demo)** (if the Sprite is asleep, the first load takes about 20 seconds)

1. **Watch the film** (1:46) at the top. Its call audio is real.
2. **Be Ruth for a minute.** Type what she ate, tick her medicines, press *Check it*. The Sprite runs the same label rules, **TypeSafe Jev** questions (live) and decision as a real call; only the step where the model reads the transcript is skipped. It shows the label word for word and exactly what Maya would get. Click **An ordinary day**: nothing is sent. Nothing is ever phoned from the demo.
3. **Hear the real calls**, placed by this Sprite on 30 Nov 2026: Ruth's evening call, the family line reading her simvastatin label to Maya, and her fridge phoning Maya with the best-rated lunch program nearby.
4. **Ask her memory**: type what Ruth mentions ("my leg is sore") and Pinecone finds last week's knee, by meaning, from made-up notes in their own namespace. Below it, **Her week, from memory** reads one diet checkpoint per evening back from Pinecone (Mon 3 meals … Sun 1) with the "week so far" note the Sprite rewrites after every call.
5. **Live from this Sprite**: which connectors are connected right now, the model running on it, and the call count.

![The family page, with sample data](docs/family-page.jpg)

## What it does

**Every evening, Supper Call phones Ruth.** Any phone works, landline included; she needs no app. A warm voice agent (ElevenLabs + Twilio) asks about breakfast, lunch and supper, what she drank, and whether she took her medicines. When she names a food, the agent checks it against her medicines on the spot. If her simvastatin label warns about grapefruit, it reads her the FDA label line, word for word, and says: "That's a good question for your pharmacist. I've written it down for Maya."

**After the call, the Sprite decides whether Maya, her daughter, should hear about it tonight.**

| What happened | Maya gets |
|---|---|
| Ruth mentions chest pain, a fall, trouble breathing… | During the call: "hang up and call 911", then an urgent Pushover alert and a phone call to Maya at once |
| A food or eating pattern that her own medicine label warns about | A Pushover note quoting the label, and a phone call |
| TypeSafe is confident it can't wait (she sounded confused, ate almost nothing…) | A Pushover note and a phone call |
| TypeSafe is unsure | A quiet Pushover note: "worth a look" |
| Ruth didn't answer, twice | A Pushover note and a phone call |
| An ordinary day | Nothing tonight; it goes in the weekly report |

When Maya picks up, the **family line** (a second voice agent) tells her what happened and answers her questions, but only from tonight's call notes.

**It remembers.** After each call a few short notes go to Pinecone: what she ate, and what she said was bothering her. The next evening, Supper Call follows up: *"Last Thursday you said Joan was away. Is she back yet?"* Mid-call, when Ruth says her leg is sore, the agent's recall tool searches those notes by meaning and finds "my knee hurt after gardening" from five days ago.

**The family page**, served by the Sprite, is where Maya keeps things up to date:
- **Her medicines.** Snap the pill bottle. The label is read on the Sprite, the name is checked against RxNorm, and it waits as a draft. Supper Call ignores it until Maya presses Approve.
- **Her calls.** What she ate, the label quotes, the question for her pharmacist, and how each decision was made.
- **Her fridge.** Snap the inside of Ruth's fridge. If it looks bare, TypeSafe weighs that together with her recent calls. Apify then finds senior lunch programs and food banks near her, and **her fridge phones Maya**, in its own voice: *"Hi Maya, it's Ruth's fridge. Well, it's Supper Call, the automated helper you set up, speaking for her fridge. I'm looking nearly empty this week…"*

<img src="docs/fridge.png" alt="A fridge check on Maya's phone: nearly empty, just a lemon; TypeSafe says phone the family; places near her from Apify with Google ratings" width="360">

<sub>A screen recording of a real run on Maya's phone: the photo was read on the Sprite, the scores are TypeSafe's, and the places and their Google ratings come from a real Apify search near Oakland. Then her fridge phoned Maya, and when she asked which place was best rated, it answered from those ratings. Photo: "Empty fridge" by matthew098, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/), via [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Empty_fridge.jpg).</sub>

## Why

- 68% of malnourished older patients didn't realise they were malnourished ([NCOA](https://www.ncoa.org/article/malnutrition-may-be-hiding-in-plain-sight/)).
- Among adults 65+, skipping medicines because of cost is six times more common in those who are food insecure ([CDC NCHS, NHSR 209, 2024](https://www.cdc.gov/nchs/data/nhsr/nhsr209.pdf)). Food and medicine problems travel together.
- The free NLM drug-interaction API was retired on 2 Jan 2024 ([RxNav](https://lhncbc.nlm.nih.gov/RxNav/)). Supper Call instead uses a small, checkable rule set quoted from FDA labels.
- A phone call reaches people that an app never will.

## How it works

```
 Fly Machine (curl, always on) ── every 20 min ──▶ Sprite  POST /tick
                                                     │  her call time yet? (her time zone)
                                                     ▼
              ElevenLabs + Twilio voice agent ──────▶ Ruth's phone
                 │  mid-call tools on the Sprite: check_foods (FDA label rules), recall (Pinecone), raise_red_flag
                 ▼  post-call webhook (HMAC-signed), or the next tick polls for it
   Sprite: transcript → Ollama on the Sprite (facts) → 20 FDA label rules → TypeSafe Jev
                 │
     ┌───────────┼──────────────────────┬───────────────────────────┬──────────────────────┐
  weekly report  Pushover note to Maya   family line phones Maya     notes → Pinecone memory
                                         (emergency: both at once, mid-call)

 Family page on the Sprite (/?k=<private key>)
   bottle photo → Ollama on the Sprite → RxNorm → draft → Maya approves
   fridge photo → Ollama on the Sprite → TypeSafe → Apify places → Pushover + the fridge phones Maya
```

### What each tool does

| Tool | Used for |
|---|---|
| **Fly.io Sprite** | Runs everything: the server, the family page, the mid-call tools, and an open model. It sleeps until a request wakes it, and connectors keep every API key off the machine. |
| **Fly Machine** | A 256 MB Machine that runs `curl` every 20 minutes to wake the Sprite and let it decide if a call is due (`scripts/schedule.mjs`). |
| **Ollama** | `gemma4:e2b` runs on the Sprite and reads call transcripts, pill bottles and fridge photos on the machine itself, and it always starts first. If it hasn't answered in 12 s (18 s for a photo), as on a cold start, **Ollama Cloud joins through the Ollama connector** (`gpt-oss:120b`, or `gemma4:31b` for photos) and the first answer wins; it is asked at once if the Sprite's model fails. Each call record says which one did the reading. |
| **TypeSafe (Jev)** | Decides how loudly to tell the family, with calibrated probabilities: after each call (unwell? ate less? lonely?) and for each fridge photo. Hard rules always win over it. |
| **ElevenLabs + Twilio** | Three voice agents: Supper Call (calls Ruth), the family line (calls Maya), and the fridge (calls Maya, in a different voice). |
| **Pushover** | Notes on Maya's phone, with the label line and a link to the family page. |
| **Apify** | A saved Google Maps search task: senior lunch programs and food banks near her. |
| **Pinecone** | Memory across calls. Short notes from each call and fridge check go to an index that embeds the text itself (llama-text-embed-v2). Before a call, her recent worries become follow-ups; during a call, the recall tool searches by meaning. **Diet checkpoints:** each evening's "day" note carries her meals, appetite and drinks, and after every call code reads the week back (a metadata filter: day notes, Monday to today) and rewrites one "week so far" note under the same id, such as "meals a day Mon 3 … Sun 1; eating less over the last three days". So the memory improves as the week fills, and when she is eating less it leads the next call's follow-ups. The index is created through the connector on first use. |
| **NLM RxNorm, openFDA / DailyMed** | Brand and misspelled names → generic ingredient; the label text the rules quote. |

## Safety rules

- **The model never states a drug fact.** Every one comes from [`data/rules.json`](data/rules.json): 20 rules covering 20 common medicines, each quoting its FDA label word for word, with a DailyMed link. The agent may read a quote aloud; it never makes one up.
- **No dose advice, ever.** It never says to stop, skip, change or double a dose. Medicine questions are "for your pharmacist", written down for the family.
- **Red flags win.** Chest pain, a fall, trouble breathing, new confusion and similar → "hang up and call 911", and the family is told at once. The agent only says "I'm letting Maya know" when that is actually set up.
- **Honest about what it is.** Every call opens with "the automated helper your family set up"; the fridge says it is Supper Call speaking for the fridge.
- **Nothing new is used until a person approves it.** A medicine read from a photo is a draft until the family presses Approve.
- **Hard rules are code; the model only judges the soft cases.** A label warning always reaches the family; TypeSafe decides only what the rules can't see.
- **Memory holds her day, not medicine.** Notes say what she ate and what she said; the agent never repeats anything about medicines from memory.

## Privacy and security

- **No provider API keys on the Sprite.** They are stored once as Sprites connectors (`scripts/connect.mjs`), and Fly adds them to requests at the gateway. The Sprite holds only its own shared secrets (webhook, tick and family-page keys) in a git-ignored file.
- **Bottle and fridge photos and transcripts are read by the model on the Sprite first.** Ollama Cloud, through the connector, sees one only when the Sprite's model is slow (over 12 s, such as a cold start) or down.
- **What does leave:** ElevenLabs runs the calls; the transcript goes to TypeSafe for the decision; short notes (what she ate, what she said was bothering her, how her fridge looked) go to Pinecone for memory; only her area goes to Apify.
- **The family page needs a private key.** Mid-call tools need a shared token, `/tick` needs its own token, and post-call webhooks must carry a valid HMAC signature.
- **Her data stays on the Sprite's disk** as JSON files, git-ignored: her profile, calls and photos.

## Every claim, with its evidence

Each test named here is in `test/` and runs in CI on every push.

| Claim | Where in the code | Test | Seen live |
|---|---|---|---|
| A label warning always reaches the family, quoted word for word; the model never states a drug fact | `data/rules.json`, `src/rules.js`, `src/gate.js` | "grapefruit triggers the simvastatin label quote", "the gate: hard rules win, Jev decides the soft cases", 10 label evenings | 10 of 10 in [EVAL.md](EVAL.md); the grapefruit call on 30 Nov |
| An ordinary day doesn't phone the family | `src/gate.js` | "an unsure call gets a quiet push, not a phone call", 12 ordinary evenings | 0 of 12 ordinary evenings phoned ([EVAL.md](EVAL.md)) |
| A red flag means "call 911" and the family at once | `src/agent.js` (`raise_red_flag`), `src/server.js` | "a red flag mid-call pushes and phones the family at once, and only once" | 5 of 6 in [EVAL.md](EVAL.md), where a word check stands in for the voice agent |
| No provider API key on the Sprite | `src/lib/connectors.js`, `scripts/connect.mjs` | `scripts/doctor.mjs` checks every connector from the Sprite | "Live from this Sprite" on [/demo](https://supper-call-app-b62uc.sprites.app/demo) |
| Transcripts and photos are read on the Sprite first; Ollama Cloud joins only when it is slow | `src/ollama.js` | "the model on the Sprite is used first, and nothing goes to the cloud", "a cold Sprite: the cloud joins after the wait and the first answer wins" | the grapefruit call's record: Gemma on the Sprite, 8.4 s |
| A new medicine is used only after the family approves it | `src/meds.js` | "a typed brand name becomes a draft, used on calls only once approved", "unapproved meds and partial words never match" | |
| Memory holds her day, never medicine facts | `src/memory.js` | "a call becomes a few short notes about her day, never medicine facts", "the public demo recalls only its own made-up notes, never hers" | *Ask her memory* on [/demo](https://supper-call-app-b62uc.sprites.app/demo), on made-up notes |
| The public demo can't phone anyone or show her data | `src/demo.js` | "POST /demo/check answers JSON and places no call", "GET /demo needs no key and never shows her phone numbers" | [/demo](https://supper-call-app-b62uc.sprites.app/demo) |
| Webhooks, tools and the family page are locked | `src/server.js` | "webhook with a bad signature is rejected", "check_foods tool requires the shared token", "status page is private without the key" | |
| The calls are real | `scripts/call.mjs`, `src/calls.js`, `src/family.js` | | three recordings on [/demo](https://supper-call-app-b62uc.sprites.app/demo); Status below |

## Set it up

You need Node 22+, the [`sprite` CLI](https://sprites.dev), a Fly.io account with Sprites, and an ElevenLabs account with a Twilio number imported (Agents → Phone Numbers).

**1. Keys.** Put them in a git-ignored `.env` on your laptop:

```bash
SPRITES_TOKEN=...        # Sprites org token (to create connectors)
FLY_API_TOKEN=...        # for the tick Machine
ELEVENLABS_API_KEY=...
TYPESAFE_API_KEY=...
PUSHOVER_APP_TOKEN=...
APIFY_TOKEN=...
OLLAMA_API_KEY=...       # optional: cloud fallback
PINECONE_API_KEY=...     # memory across calls (optional)
```

**2. Turn the keys into Sprites connectors.** They are granted only to Sprites whose name starts with `supper-call`:

```bash
node scripts/connect.mjs
```

**3. Create the Sprite and run the server as a Sprite service** (restarted whenever the Sprite wakes):

```bash
sprite create supper-call-app --skip-console
sprite use supper-call-app
sprite exec -- bash -c 'git clone https://github.com/N-45div/SupperCall.git ~/supper-call'
sprite exec -- bash -c 'cd ~/supper-call && sprite-env services create supper-call --cmd /.sprite/bin/node --args src/server.js --dir /home/sprite/supper-call --http-port 8080'
sprite config update --url-auth public   # ElevenLabs and the family must reach it; every route checks its own key
sprite info                              # shows the URL
```

(In Git Bash on Windows, put `MSYS_NO_PATHCONV=1` before `sprite exec` so `/home/...` paths aren't rewritten.)

**4. The open model on the Sprite** (optional, about 6 GB):

```bash
sprite exec -- bash -c 'cd ~/supper-call && bash scripts/setup-ollama.sh'
```

**5. The voice agents.** Creates Supper Call, the family line, the fridge and the mid-call tools, and prints the family page link:

```bash
sprite exec -- bash -c 'cd ~/supper-call && node scripts/setup-agent.mjs --url https://<your-sprite-url>'
```

The connector doesn't allow ElevenLabs workspace endpoints, so the post-call webhook may need to be added by hand: ElevenLabs → Settings → Webhooks (HMAC), pointing at `https://<your-sprite-url>/webhooks/elevenlabs`. Save its secret as `webhook_secret` in the Sprite's `data/runtime.json`. Until then, the next tick polls ElevenLabs for finished calls instead.

**6. The Apify search task.** The connector can run saved tasks but not create them, so save it once from your laptop:

```bash
node scripts/setup-apify.mjs
```

**7. The tick Machine that wakes the Sprite:**

```bash
npm run schedule
```

**8. About Ruth.** Open the family page, then Settings: Ruth's phone, your phone, the call time, and her area. Her name, your name, her time zone, the emergency number and your Pushover user key (`pushover_user`) live in `data/profile.json` on the Sprite, seeded from [`data/profile.example.json`](data/profile.example.json).

**9. Check everything from the Sprite, then place a test call:**

```bash
sprite exec -- bash -c 'cd ~/supper-call && node scripts/doctor.mjs'
sprite exec -- bash -c 'cd ~/supper-call && node scripts/call.mjs --to +15551234567'
```

To ship changes later, push to GitHub and run `npm run deploy`. The Sprite pulls and restarts.

## Scripts

| Script | Where | What it does |
|---|---|---|
| `scripts/connect.mjs` | laptop | `.env` keys → Sprites connectors |
| `scripts/setup-ollama.sh` | Sprite | Ollama + `gemma4:e2b-it-qat` as a Sprite service |
| `scripts/setup-agent.mjs` | Sprite | The three voice agents, the mid-call tools, the webhook, the private keys |
| `scripts/setup-apify.mjs` | laptop | The Apify senior-meals search task |
| `scripts/schedule.mjs` | laptop | The Fly Machine that pings `/tick` |
| `scripts/doctor.mjs` | Sprite | One cheap, read-only check per connector |
| `scripts/call.mjs` | Sprite | Place a call now, and wait for the result |
| `scripts/report.mjs` | Sprite | Write this week's report now |
| `scripts/build-rules.mjs` | anywhere | Rebuild `data/rules.json` from openFDA labels (`npm run rules`) |
| `scripts/deploy.mjs` | laptop | Pull the latest commit on the Sprite and restart (`npm run deploy`) |

## Code

No dependencies: plain Node 22.

| File | |
|---|---|
| `src/server.js` | HTTP routes: mid-call tools, webhook, tick, the family page's forms and photo uploads, the public demo |
| `src/page.js` | The family page (HTML and CSS, phone first, light and dark) |
| `scripts/eval.mjs`, `data/eval/` | 36 scripted evenings scored through the rules, live TypeSafe and the gate; results in [EVAL.md](EVAL.md) |
| `src/demo.js`, `demo/` | The public `/demo` page: the live label check, the real call recordings and the film. It never phones anyone |
| `src/agent.js` | The three voice agents' prompts and config |
| `src/rules.js`, `data/rules.json` | The FDA label rules and the food matcher |
| `src/extract.js`, `src/ollama.js` | Transcript → facts; Ollama on the Sprite first, cloud second |
| `src/gate.js` | Hard rules + TypeSafe Jev → emergency / alert / review / weekly |
| `src/pipeline.js` | After each call: extract → rules → gate → tell the family |
| `src/notify.js`, `src/family.js` | Pushover notes; phone calls to the family |
| `src/meds.js` | Bottle photo → RxNorm → draft → approve |
| `src/fridge.js`, `src/places.js` | The talking fridge; the Apify search |
| `src/memory.js` | Notes to Pinecone after each call; follow-ups before the next; the recall tool |
| `src/calls.js` | Placing her call; a finished conversation → a call record |
| `src/schedule.js`, `src/report.js` | The tick (call time, retry, no answer twice); the weekly report |
| `src/lib/connectors.js` | One way to call every API: the Sprites gateway on the Sprite, direct keys on a laptop |

```bash
npm test     # 90 tests; every API is stubbed and .env isn't loaded, so nothing touches the network
npm start    # run locally on :8080 (uses the keys in .env directly)
```

## Status (Nov 30)

- **Verified live on the Sprite, with real phone calls:**
  - **a call started by the Fly Machine's tick, with no one pressing anything** (57 s, 30 Nov, 06:03 UTC): the tick woke the Sprite at her call time, the Sprite placed the call, and she said she was fasting. Gemma on the Sprite read 0 meals, her glipizide label's low-intake rule and TypeSafe (low intake 91%) made it an alert, and the push and the family line went out. This test also found the tick Machine stopped after the Sprite moved, so `scripts/schedule.mjs` now starts it;
  - an ordinary evening call (144 s): mid-call food checks, the **signed webhook**, extraction by the model on the Sprite (8 s), TypeSafe, and memory notes saved;
  - a grapefruit call (139 s): the agent caught her simvastatin warning mid-call, the label rule made it an alert, a Pushover note went out, and the **family line phoned** (104 s), read both labels word for word and answered a follow-up question from the notes;
  - the **talking fridge phoning** after a photo, twice: it named the nearest senior center, read out its address and phone number, declined to give diet advice, and, when Maya asked which place was best, named the best-rated one from the Google ratings Apify found (Downtown Oakland Senior Center, 4.8 from 56 reviews);
  - every connector, through `doctor`;
  - TypeSafe answers on calls and fridges;
  - an Apify search near Oakland (4 real places, 27–42 s, $0.02–0.03);
  - a Pushover note received on a phone;
  - bottle photo → RxNorm on the local model (~11 s);
  - transcript extraction on the local model (~8 s once loaded);
  - **the Ollama connector stepping in on a cold start** (30 Nov): with Gemma unloaded, Ollama Cloud (`gpt-oss:120b`) joined at 12 s and answered in 14.7 s, against 43 s for a cold Sprite alone; with Gemma warm, the Sprite answered alone in 6–7 s and nothing went to the cloud. Both read the same meals;
  - a real fridge photo end to end (read → TypeSafe 89% → Apify → Pushover);
  - Pinecone memory through the connector: notes saved in about 1 s; "her leg is sore" recalls the knee note, "Joan" recalls Joan, and "her grandson" (never mentioned) recalls nothing.
- **Limits:**
  - one Gemma reading took 43 s on a cold start (8 s once loaded); the call goes on regardless, since reading happens after it;
  - the rules cover 20 US medicines, and are not a full interaction checker;
  - the small model on the Sprite can miss soft signals ("lonely"), which TypeSafe still reads in the full transcript;
  - recall by meaning is weak for feelings: "feeling lonely" doesn't find "it's been quiet". Names and things she mentioned work well.

**Not medical advice.** Supper Call writes down questions for a pharmacist or doctor; it doesn't answer them.

## License

The code is [MIT](LICENSE). The fridge photo in `docs/` keeps its own license, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) (credited above).
