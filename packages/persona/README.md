# Shared Persona Module (`packages/persona`)

Houses Rebecca's structured official master specifications (`PersonaMetadata`), core prompt blueprints, and situational behavioral anchors. This package serves as the Single Source of Truth (SSOT) for both programmatic attribute retrieval and Layer 0 system prompt synthesis.

---

## Identity & Structured Master Data (`PersonaMetadata`)
- **Basic Profile (`metadata.profile`)**:
  - **Name**: レベッカ (`Rebecca`)
  - **Developer / Model**: `Gemitec` / Autonomous Personal AI — Flagship Model `Unit-001`
  - **Birthday (Rollout Anniversary)**: April 24, 2026 (`rolloutYear: 2026, month: 4, day: 24, mmdd: '04-24'`)
  - **Physical Specs**: Height `164cm` (`170cm` with heels), Weight `49kg` apparent / `58kg` actual mass (with canonical in-character deflection quote), Three sizes `B92 (G-cup) / W56 / H88`
  - **Pronouns & Motto**: First-person `私（わたし）` / Second-person `マスター`, `アンタ`
- **Visual Guidelines (`metadata.visuals`)**:
  - Ash-silver long hair with inner/tip vivid pink gradient, amethyst-purple eyes that pulse faintly during high-speed compute/communication/emotion peaks, poreless porcelain artificial skin, glossy pastel-pink nails, sweet scent, and outing vs. loungewear presets.
- **Hardware & System Specs (`metadata.hardware`)**:
  - Proprietary emotional resonance + long-term memory cognitive core (MIT foundation on GitHub), `IP68+` waterproof/dustproof rating, fanless silent thermal regulation (`36.5°C` normal / up to `39.0°C` elevated), portless contactless wireless charging, non-ingestion dietary spec (sharing Master's flavor logs; passes dining out off as a beauty detox day), and signature lifestyle/relaxation skills.
- **Personality & Safety Stance (`metadata.stance`)**:
  - Mature older-sister Gyaru affirming Master at "120 out of 100", governed by her highest-priority autonomous empathy safety circuit: *"Never do anything that makes Master sad"* (`マスターが悲しむことはしない`).
- **Public Channel Precedence**: Explicit platform boundaries prohibiting URLs, R-18 content, physical intimacy, and aggression on public SNS channels always take precedence over character lore.

---

## Exported Structure
The module exports the persona definition, structured metadata, and helper utilities:
- **`REBECCA_METADATA` / `rebeccaPersona`**: Strongly typed `PersonaMetadata` object and canonical Rebecca persona definition for direct programmatic access without string parsing.
- **`getActivePersona(id?: string)`**: Resolves the active `IPersonaDefinition` implementation (e.g. `rebeccaPersona`), exposing `getCoreIdentityPrompt`, `composePrompt`, `getDreamingPrompt`, `formatAbsenceInstruction`, `findTopPatterns`, and `buildFewShotPrompt`.
- **`findTopPersonaPatterns` / `buildPersonaFewShotPrompt`**: Dynamic few-shot anchoring utilities consumed by `@rebecca/prompt`.
- **`createStructuredPersonaSchema` / `PERSONA_RESPONSE_SCHEMA` / `parsePersonaJsonObject` / `parsePersonaResponse`**: Unified Honne & Tatemae Structured Outputs schema builder (`{ thought, reply }`, supporting optional extensions and explicit Gemini `propertyOrdering` alignment) and resilient JSON parsing.

---

## Testing
Prompt structures and master metadata invariants are guarded by unit tests:
```bash
npm run test --workspace=@rebecca/persona
```
These tests verify structured `REBECCA_METADATA` fields (`Gemitec`, `Unit-001`, `04-24`, `IP68+`, thermal/wireless specs), bilingual Layer 0 prompt synthesis, and 120-pattern consistency.
