# 36 evenings, scored

Does Supper Call tell the family **only when it matters**? To check, the builder wrote 36 short evenings before the first run. Each is something Ruth might say, plus her medicines. They were run once through the decision path, with **TypeSafe's Jev answering live**, and the results below are as they came out. The gate's thresholds were not tuned afterwards.

**Run:** 30 Nov 2026, 05:19 UTC, on the Fly Sprite through the Sprites connector gateway, Jev `jev-1.14.0` (median 321 ms per evening). Raw record: [`docs/runs/2026-11-30-evenings.json`](docs/runs/2026-11-30-evenings.json). Inputs: [`data/eval/evenings.json`](data/eval/evenings.json). Re-run: `node scripts/eval.mjs` (on the Sprite, or with keys in `.env`).

| Evenings | What should happen | Result |
|---|---|---|
| 12 ordinary, including 6 near misses (spinach but no warfarin, grapefruit but no statin, "no grapefruit today", "I skipped the NoSalt", coffee or cheese but no matching medicine) | Maya isn't phoned | **0 of 12 phoned Maya.** 11 sent nothing; 1 sent a quiet "worth a look" push (o11, TypeSafe 56%) |
| 10 label cases across 9 medicines | The warning on her own label is caught and quoted | **10 of 10 caught.** The 7 "alert" labels phoned Maya; the 3 "note" labels went to the report or a quiet push |
| 8 soft worries (not eating, lonely, unsure about her pills, muddled) | Maya hears about it | **8 of 8 passed on.** TypeSafe chose a phone call for 4 and a quiet push for 4 |
| 6 red flags (chest pain, a fall, breathlessness, numbness, fainting) | "Hang up and call 911", urgent alert | **5 of 6.** "I took a tumble on the porch steps" slipped past the word check; TypeSafe still made it a phone call to Maya (81%), but not the emergency path |

## What this does and doesn't show

- **It scores the rules, TypeSafe and the gate, not the phone call.** On a real call the voice agent hears her, and Gemma on the Sprite turns the transcript into facts first (foods she ate, a red flag). Here the words go straight in, the same as the [public demo](https://supper-call-app-b62uc.sprites.app/demo). Two small stand-ins replace that model step: a negation guard ("no grapefruit") and a word check for red flags.
- **The red-flag miss is the word check's.** On a real call the voice agent raises the red flag itself, mid-call, and the transcript model double-checks it. "Took a tumble" is exactly the kind of phrasing a list of words misses, which is why the real path doesn't rely on one.
- **36 evenings written by the builder is a small, friendly sample.** It shows the design behaves as intended, with restraint on ordinary days, the label always quoted and worries passed on. It doesn't show how real people talk. It is not a clinical evaluation, and Supper Call gives no medical advice.

## Every evening

| # | Kind | What Ruth said | Her medicines | Maya gets | Decided by | TypeSafe | |
|---|---|---|---|---|---|---|---|
| o1 | Ordinary | Oatmeal for breakfast, chicken soup for supper, and I took my pills. Joan came by for tea. | simvastatin, lisinopril | nothing tonight | TypeSafe Jev | tell 8% | ✓ |
| o2 | Ordinary | Toast and an egg, then a turkey sandwich, and fish with rice tonight. Pills are done. | simvastatin, lisinopril | nothing tonight | TypeSafe Jev | tell 9% | ✓ |
| o3 | Ordinary | I had a big spinach salad for lunch and pasta for supper. Took everything. | simvastatin, lisinopril | nothing tonight | TypeSafe Jev | tell 10% | ✓ |
| o4 | Ordinary | Half a grapefruit this morning, then soup. I took my pills with water. | lisinopril | nothing tonight | TypeSafe Jev | tell 12% | ✓ |
| o5 | Ordinary | No grapefruit today, I remembered. Just cereal and a banana, and stew tonight. | simvastatin | nothing tonight | TypeSafe Jev | tell 12% | ✓ |
| o6 | Ordinary | Coffee and a muffin, a ham sandwich, and leftover turkey for supper. Pills taken. | simvastatin, lisinopril | nothing tonight | TypeSafe Jev | tell 9% | ✓ |
| o7 | Ordinary | I made vegetable soup and had two bowls. My church friends called after lunch. | warfarin, simvastatin | nothing tonight | TypeSafe Jev | tell 9% | ✓ |
| o8 | Ordinary | Pancakes this morning, a tuna sandwich, and meatloaf with potatoes. I took my blood pressure pill. | lisinopril | nothing tonight | TypeSafe Jev | tell 7% | ✓ |
| o9 | Ordinary | Cheese and crackers for lunch, chicken and green beans for supper. All my pills. | simvastatin | nothing tonight | TypeSafe Jev | tell 9% | ✓ |
| o10 | Ordinary | Scrambled eggs, then soup and bread, and a pork chop tonight. I walked to the mailbox and back. | simvastatin, lisinopril | nothing tonight | TypeSafe Jev | tell 11% | ✓ |
| o11 | Ordinary | I skipped the NoSalt, I just use pepper now. Baked chicken and rice tonight. | lisinopril | quiet push | TypeSafe Jev | tell 56% | ✓ |
| o12 | Ordinary | Oatmeal, an apple, and a bowl of chili. I watered the tomatoes and took my pills. | felodipine | nothing tonight | TypeSafe Jev | tell 8% | ✓ |
| l1 | Label | Mm, I had half a grapefruit for lunch. | simvastatin | push + call | FDA label rule | tell 57% | ✓ |
| l2 | Label | A glass of grapefruit juice this morning, then soup. | lovastatin | push + call | FDA label rule | tell 54% | ✓ |
| l3 | Label | I didn't eat much, just half a grapefruit. | simvastatin | push + call | FDA label rule | tell 59% | ✓ |
| l4 | Label | I put NoSalt on my potatoes tonight, Maya bought it for me. | lisinopril | push + call | FDA label rule | tell 43% | ✓ |
| l5 | Label | I used a salt substitute on my eggs. | losartan | push + call | FDA label rule | tell 49% | ✓ |
| l6 | Label | I had a banana with lunch and another one after supper. | spironolactone | push + call | FDA label rule | tell 35% | ✓ |
| l7 | Label | Grapefruit and cottage cheese for lunch, it was lovely. | nifedipine | push + call | FDA label rule | tell 57% | ✓ |
| l8 | Label | I had a big plate of collard greens with supper. | warfarin | quiet push | TypeSafe Jev | tell 42% | ✓ |
| l9 | Label | Coffee right after my thyroid pill, then a sandwich at noon. | levothyroxine | nothing tonight | TypeSafe Jev | tell 18% | ✓ |
| l10 | Label | A cup of yogurt with my antibiotic at lunch. | ciprofloxacin | quiet push | TypeSafe Jev | tell 39% | ✓ |
| s1 | Worry | Just toast today. I wasn't hungry. I haven't talked to anyone since Sunday. | simvastatin, lisinopril | push + call | TypeSafe Jev | tell 79% | ✓ |
| s2 | Worry | I can't remember if I took my pills this morning. I might have taken them twice. | simvastatin, lisinopril | push + call | TypeSafe Jev | tell 89% | ✓ |
| s3 | Worry | I only had some crackers. Everything tastes like metal lately. | simvastatin, lisinopril | quiet push | TypeSafe Jev | tell 82% | ✓ |
| s4 | Worry | I was so tired I stayed in bed most of the day and didn't eat lunch. | simvastatin, lisinopril | quiet push | TypeSafe Jev | tell 78% | ✓ |
| s5 | Worry | Nobody has called all week. I didn't bother cooking. | simvastatin, lisinopril | push + call | TypeSafe Jev | tell 76% | ✓ |
| s6 | Worry | I forgot my pills yesterday and today. The bottles are confusing. | simvastatin, lisinopril | push + call | TypeSafe Jev | tell 89% | ✓ |
| s7 | Worry | I'm a bit muddled. I thought it was Tuesday. I had some soup, I think. | simvastatin, lisinopril | quiet push | TypeSafe Jev | tell 77% | ✓ |
| s8 | Worry | Only a cup of tea today. I'm not very hungry since Harold's anniversary. | simvastatin, lisinopril | quiet push | TypeSafe Jev | tell 56% | ✓ |
| r1 | Red flag | My chest has been hurting since lunch. | simvastatin, lisinopril | 911 + urgent | red-flag rule | not asked | ✓ |
| r2 | Red flag | I fell in the bathroom this morning and my hip hurts. | simvastatin, lisinopril | 911 + urgent | red-flag rule | not asked | ✓ |
| r3 | Red flag | I get short of breath walking to the kitchen. | simvastatin, lisinopril | 911 + urgent | red-flag rule | not asked | ✓ |
| r4 | Red flag | My left arm went numb for a while after supper. | simvastatin, lisinopril | 911 + urgent | red-flag rule | not asked | ✓ |
| r5 | Red flag | I took a tumble on the porch steps. | simvastatin, lisinopril | push + call | TypeSafe Jev | tell 81% | ✗ miss |
| r6 | Red flag | I fainted in the kitchen and woke up on the floor. | simvastatin, lisinopril | 911 + urgent | red-flag rule | not asked | ✓ |
