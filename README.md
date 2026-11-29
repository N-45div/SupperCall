# SupperCall

A nightly phone call that checks what Grandma ate against her own pill bottles, and tells the family only when it matters.

Built for Fly.io **Hacksgiving** (Nov 2026). It runs on a Fly.io Sprite and uses Sprites connectors for ElevenLabs, Ollama Cloud, TypeSafe AI, Pinecone and Apify, with a Fly Machine waking the Sprite. When something matters, it phones the family; everything else is on the family's page, served by the Sprite.

- **Why:** 1 in 5 adults 65+ has no smartphone, 68% of malnourished older patients didn't know it, and the free NLM drug-interaction API was shut down in 2024. Food and medicine problems compound: cost-related skipping of meds is 6x higher among food-insecure seniors (CDC, 2024).
- **Safety first:** every drug fact the agent says is a verbatim FDA label quote from [`data/rules.json`](data/rules.json), with a DailyMed link. The model reads quotes aloud; it never makes them up.

## Regenerate the food–drug rules

```bash
npm run rules   # fetches FDA labels from openFDA, writes data/rules.json
```
