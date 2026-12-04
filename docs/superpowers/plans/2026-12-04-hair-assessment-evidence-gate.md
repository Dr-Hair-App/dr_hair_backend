# Photo-Grounded Assessment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Release an AI hair assessment only when all five submitted scalp photos were included and accepted, and every displayed AI claim has valid questionnaire/photo evidence.

**Architecture:** Backend builds a five-angle manifest, fails closed on missing/unreadable/rejected photos, validates model claim references, and persists `needs_photo_retake` without report content. Flutter parses the evidence contract, hides incomplete/unsupported report content, lets the patient replace only failed photos while preserving answers and accepted images, and renders source labels for completed claims. Static Flutter advice and the generated score are not presented as personalized/validated output.

**Tech Stack:** Cloudflare Worker JavaScript, Node.js test runner, Flutter/Dart, flutter_bloc, Dio, OpenAPI YAML.

**Spec:** `backend/docs/superpowers/specs/2026-12-04-hair-assessment-evidence-gate-design.md`

## Global Constraints

- All five angles are required: `front`, `top`, `left`, `right`, `back`.
- Any photo read/optimization/attachment failure, rejected image, missing/duplicate verdict, or invalid evidence reference must withhold the completed report.
- A photo may support only visible, non-diagnostic observations; possible factors and recommendations must cite nonempty questionnaire fields.
- New reports do not expose a numeric score until a clinician-reviewed scoring rule exists.
- Retakes preserve the answers and accepted photos, replace only failed angles, and submit a new assessment reference.
- Keep patient authorization/ownership checks and private R2 handling intact. Tests stay synthetic and offline.
- Do not deploy the Worker or change production resources.

## Review Focus

- A single R2 read or image conversion failure must not produce a questionnaire-only report.
- Missing, duplicate, mismatched, or non-accepted photo verdicts must not be treated as success.
- Empty, fabricated, or invalid answer-field references must not reach the report UI/PDF.
- Cached and legacy result payloads must not interpret `needs_photo_retake` as an available report.
- Retake must preserve answers/accepted image references, replace flagged angles only, and use a fresh submission key/reference.

---

### Task 1: Fail closed and validate evidence in the AI service

**Files:**
- Modify: `backend/src/modules/ai/infrastructure/GeminiAiService.js`
- Test: `backend/test/gemini-ai.test.js`

**Interfaces:**
- Input: existing `patientData` fields plus `scalp_photos` records and private-image binding.
- Output: existing AI result shape plus `evidence_schema_version: 1`, `grounded_claims`, and either a complete result, `ai_status: 'needs_photo_retake'` with per-angle verification only, or `ai_status: 'unavailable'` with no claims when model output/evidence structure is invalid.
- Evidence claim fields: `kind`, `text`, `answer_fields`, and `photo_angles`. `combined_summary` requires at least one submitted answer field and photo angle; `photo_observation` requires photo angles only; `reported_observation`, `possible_factor`, and `recommendation` require answer fields only.

- [ ] **Step 1: Write failing backend tests**
  - `requires_all_five_photo_parts_before_a_result_is_available`: assert all five image parts and questionnaire answers are sent in one Gemini request, successful claims are returned, references are whitelisted, and score is `null`.
  - `returns_needs_photo_retake_without_report_claims_when_a_photo_cannot_be_loaded`: fail one private image download, assert Gemini is not called and the result contains only per-angle status/reason data.
  - `returns_needs_photo_retake_for_non_scalp_blurry_or_missing_photo_verdicts`: assert each failure withholds score, summary, factors, recommendations, and products.
  - `rejects_duplicate_angles_and_unknown_answer_or_photo_references`: assert invalid structured output never becomes an available result.
  - Keep the API-key/provider outage case as `unavailable`, since retrying a photo cannot fix a provider outage.
- [ ] **Step 2: Run `node --test test/gemini-ai.test.js` in `backend` and confirm the new tests fail for the missing strict gate.**
- [ ] **Step 3: Implement the five-angle manifest and fail-closed image preparation.** Missing slots, download/optimization failures, over-budget omitted images, and non-`hairDetected` verdicts return `needs_photo_retake`; do not call Gemini when any required image part is absent.
- [ ] **Step 4: Add the structured claim schema and validator.** Derive allowed answer field IDs only from nonempty submitted fields; require a `combined_summary` and at least one photo observation; validate each claim's kind and exact references; return no model prose when validation fails.
- [ ] **Step 5: Run the focused test file and confirm all new assertions pass.**

### Task 2: Persist retake status and publish the API contract

**Files:**
- Modify: `backend/src/modules/hair_test/infrastructure/HairTestRepository.js`
- Modify: `backend/src/modules/hair_test/application/SubmitHairTestUseCase.js`
- Modify: `backend/src/modules/hair_test/application/ProcessQueuedAiAssessmentUseCase.js`
- Modify: `backend/src/modules/hair_test/application/GenerateHairTestAiAssessmentUseCase.js`
- Modify: `backend/src/modules/hair_test/application/GenerateAssessmentRoutineUseCase.js`
- Modify: `backend/src/modules/hair_test/application/GenerateAssessmentDietPlanUseCase.js`
- Modify: `backend/src/modules/hair_test/application/AssessmentProductAvailabilityService.js`
- Modify: `backend/src/modules/hair_test/domain/HairTest.js`
- Modify: `backend/docs/openapi.yaml`
- Test: `backend/test/scalp-photo-verification.test.js`
- Test: `backend/test/assessment-background.test.js`
- Test: `backend/test/process_queued_ai_assessment.test.js`
- Test: `backend/test/hair-test-routine.test.js`
- Test: `backend/test/patient-diet-suggestions.test.js`

**Interfaces:**
- Persisted job state: `queued | processing | ready | needs_photo_retake | unavailable | failed`.
- Submission and status responses return `ai_assessment_status: needs_photo_retake` with the safe per-angle result; no retry endpoint is needed because a replacement submission gets a new reference.

- [ ] **Step 1: Write failing tests** proving synchronous and queued assessments persist `needs_photo_retake`, keep per-angle statuses, do not notify “report ready”, remain retrievable by the authenticated owner, and cannot generate a diet/routine or catalog matches until the photo gate passes.
- [ ] **Step 2: Run the three focused Node test files and confirm they fail on status mapping/persistence.**
- [ ] **Step 3: Update repository and AI use-case status mapping** so only a validated available result is `ready`; retake-required results remain terminal `needs_photo_retake`; provider failures remain `unavailable`/`failed` as appropriate; ready notifications and diet/routine/product enrichment are skipped until the evidence gate passes.
- [ ] **Step 4: Update `openapi.yaml`** with status enum, evidence claim schema, nullable/omitted score semantics, and safe per-angle retake reasons.
- [ ] **Step 5: Run the three focused Node test files and confirm they pass.**

### Task 3: Parse evidence claims and implement the Flutter retake state

**Files:**
- Modify: `flutter_app/lib/features/hair_test/domain/models/ai_assessment_model.dart`
- Modify: `flutter_app/lib/features/hair_test/presentation/viewmodels/hair_test_state.dart`
- Modify: `flutter_app/lib/features/hair_test/presentation/viewmodels/hair_test_cubit.dart`
- Modify: `flutter_app/lib/features/hair_test/presentation/views/assessment_report_view.dart`
- Create: `flutter_app/test/features/hair_test/ai_assessment_evidence_test.dart`
- Modify: `flutter_app/test/features/hair_test/hair_test_cubit_test.dart`
- Modify: `flutter_app/test/features/hair_test/assessment_report_view_test.dart`

**Interfaces:**
- Model: `AiEvidenceClaim(kind, text, answerFields, photoAngles)` and `AiAssessmentModel.evidenceSchemaVersion`, `.groundedClaims`, `.needsPhotoRetake`.
- State: `photoRetakeAngles`, a list of canonical labels (`Front Hairline`, `Crown / Top`, `Left Side / Temple`, `Right Side / Temple`, `Back Scalp`).
- Cubit action: `startPhotoRetake()` opens the photo step with the same answers and accepted photo references, flags only failed angles, clears the previous submission key, and retains the prior report for cancellation/history.

- [ ] **Step 1: Write failing model/state tests** for evidence parsing, answer/photo source mapping, `needs_photo_retake` not being available, hiding generated score for evidence schema 1, and retake preservation of answers/accepted photos.
- [ ] **Step 2: Run `flutter test test/features/hair_test/ai_assessment_evidence_test.dart test/features/hair_test/hair_test_cubit_test.dart` in `flutter_app` and confirm failures are due to missing behavior.**
- [ ] **Step 3: Implement the typed evidence model and explicit retake status parsing.** Unknown/invalid claim shapes do not become displayable claims.
- [ ] **Step 4: Implement `startPhotoRetake()` and submission-state handling.** Keep answers and accepted photos, require all five after replacement, and ensure the new submission uses a fresh idempotency key.
- [ ] **Step 5: Update the report view.** In the retake state show flagged angles and a direct retake action; hide overview/results, score, products, PDF/share, and routine actions. Disable the retake action while a submission is in progress.
- [ ] **Step 6: Add widget assertions** that retake reasons/angles appear and no generated report action or score leaks into the incomplete state.
- [ ] **Step 7: Run focused model, cubit, and report widget tests.**

### Task 4: Render only sourced claims and remove fixed personalized advice

**Files:**
- Modify: `flutter_app/lib/features/hair_test/presentation/widgets/ai_assessment_cards.dart`
- Modify: `flutter_app/lib/features/hair_test/presentation/widgets/assessment_actionable_suggestions.dart`
- Modify: `flutter_app/lib/features/hair_test/presentation/widgets/assessment_summary_card.dart`
- Modify: `flutter_app/lib/features/hair_test/data/services/assessment_pdf_generator.dart`
- Modify: `flutter_app/lib/features/home/domain/models/home_action_card.dart` if it exposes report score
- Test: `flutter_app/test/features/hair_test/ai_assessment_cards_test.dart`
- Test: `flutter_app/test/features/hair_test/assessment_pdf_generator_test.dart`
- Test: `flutter_app/test/features/hair_test/assessment_actionable_routine_reminders_test.dart`

**Interfaces:**
- Evidence schema 1 screens and PDFs render `grounded_claims` only, with localized-friendly labels for answer fields and photo angles.
- Existing legacy report parsing remains readable, but no new result shows an unvalidated numeric score.
- Routine action may add only returned structured steps. If there are no such steps, it is absent/disabled and no generic tasks are created.

- [ ] **Step 1: Write failing tests** for visible source labels, absent score in report/PDF/home summaries, absence of unsourced legacy prose in evidence schema 1, and zero auto-created generic wash/massage/topical tasks when the structured regimen is empty.
- [ ] **Step 2: Run the three focused Flutter test files and confirm failures.**
- [ ] **Step 3: Render evidence claims** in the report cards and exported PDF; map known answer IDs and angles to readable labels without exposing internal media keys.
- [ ] **Step 4: Remove hard-coded scalp-wash, DHT topical, cortisol, and massage routine tasks.** Only map nonempty validated structured steps into the care routine.
- [ ] **Step 5: Run the three focused Flutter test files and confirm they pass.**

### Task 5: Verify end-to-end compatibility

**Files:**
- Review: all files changed above; no additional code planned.

**Interfaces:**
- The backend's `needs_photo_retake` and `grounded_claims` JSON must round-trip through Flutter cache/status polling without becoming `ready` or displaying stale claims.

- [ ] **Step 1: Run `npm test` in `backend`.**
- [ ] **Step 2: Run `flutter analyze` in `flutter_app`.**
- [ ] **Step 3: Run `flutter test` in `flutter_app`.**
- [ ] **Step 4: Review the complete diff and OpenAPI status values against the design acceptance criteria.**
- [ ] **Step 5: Report test output and the clinical-accuracy limit clearly.** Automated tests establish input/evidence gating, not clinical accuracy; no production deployment is included.
