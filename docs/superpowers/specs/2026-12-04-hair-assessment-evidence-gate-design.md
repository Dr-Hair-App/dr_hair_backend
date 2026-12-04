# Hair Assessment Evidence Gate Design

## Intent

Make every released AI hair assessment demonstrably use the patient's submitted questionnaire and all five required scalp photos. Do not present a completed report when a photo is missing, unreadable, rejected, or omitted from model input. Prevent report text and app routines from claiming patient-specific findings without evidence in the submitted answers or visible photos.

## Current findings

- The Flutter assessment requires front, crown/top, left temple, right temple, and back photos, and uploads/verifies them before final submission.
- The backend tries to download private photos for the multimodal report request, but silently continues if any image cannot be loaded. It can therefore produce a questionnaire-only report.
- The model prompt asks for photo verification, but only validates that a score, stage string, and summary exist. It does not require evidence references or reject unsupported claims.
- The backend discards model-generated regimen content, while the Flutter report can still turn generic, hard-coded scalp washing, topical, and massage suggestions into daily routine tasks.
- Existing tests mock model output. They check request structure and photo status normalization; they do not establish clinical accuracy.

## Goals

- Require all five selected angle photos to be attached to the same AI report request and returned as readable scalp/hair photos before releasing a completed AI report.
- Hold the report and ask for retakes for only the failed angles when a photo cannot be loaded, is missing from the model request, is not a scalp photo, or is too unclear.
- Preserve the completed questionnaire and accepted photos while retaking failed angles. A resubmission creates a new assessment reference; the prior record remains available with its retake-required status.
- Require every generated summary, possible factor, and recommendation to reference valid questionnaire field IDs. Keep photo findings tied to a named angle and limit them to visible, non-diagnostic observations such as coverage appearance and image clarity.
- Display answer-derived and photo-derived observations with their source labels in the Flutter report. Omit unsupported claims rather than filling gaps with generic assumptions.
- Remove fixed Flutter advice from the “personalized” routine action. Only offer structured advice returned by the evidence-checked assessment/routine API; show no routine action when no supported steps exist.
- Keep the report non-diagnostic. Do not infer a condition or Norwood/Ludwig stage from photos, and do not frame catalog matches as treatment efficacy.

## Non-goals and limits

- This change does not prove medical accuracy. It can enforce input inclusion, valid source references, cautious language, and fail-closed behavior; model correctness still requires a clinician-adjudicated benchmark.
- It does not add a clinical diagnosis, medical prescription, or validated hair-loss score. Until a clinically reviewed scoring method exists, hide the generated numeric score from new evidence-gated reports.
- It does not change image compression, WebP conversion, upload storage, R2 layout, or the existing per-photo upload flow.

## Approaches

1. **Strict evidence gate (chosen):** bind each report claim to answer-field IDs and photo-angle observations; release only after every required photo is present, model-readable, and visually accepted. This directly prevents questionnaire-only reports and makes unsupported output rejectable.
2. **Prompt tightening only:** ask the model to consider the images and avoid guessing. This leaves the current silent image-loss path and does not make source claims checkable.
3. **Clinician review for every report:** hold all results for human review. This adds a service workflow and substantial delay, and is outside the requested AI assessment behavior.

## Report and API behavior

- The backend constructs an explicit five-angle input manifest. It must confirm that every manifest angle has one image part in the multimodal model request. Any read, conversion, or attachment failure stops report generation.
- The model must return one visual check for each angle. Only `hairDetected` with adequate clarity is accepted. `notHair`, `lowClarity`, `verificationUnavailable`, missing entries, duplicate entries, or invalid angle/source IDs put the assessment in `needs_photo_retake`.
- A retake-required result contains only per-angle statuses, safe retake instructions, and the report status. It contains no score, stage, summary, causes, routine, products, or other AI findings.
- A successful result includes structured answer observations, photo observations by angle, and report claims with source references. References are validated against the submitted fields and the five-angle manifest. Empty or invalidly sourced output is treated as unavailable rather than shown.
- Questionnaire answers may support possible factors and next-step advice. Photos may support only visible observations and image quality; they cannot support diagnosis or treatment claims. If the evidence does not support a conclusion, the model must say that there is not enough information.
- Add `needs_photo_retake` to persisted/API AI status values. Preserve existing assessment ownership checks. The status response includes failed angle(s) and localized-safe reason keys for Flutter rendering.
- Retaking preserves answers and already accepted photos, unlocks only flagged angles, and submits a new reference after replacements are accepted. Existing historical records remain intact.

## Flutter behavior

- Treat `needs_photo_retake` as a distinct incomplete state; never parse it as an available report.
- Hide score, overview, findings, product suggestions, PDF/share, and personalized routine controls while a photo retake is required.
- Show each failed angle, its safe reason (unavailable, not scalp, or unclear), and a direct action to replace that photo. Keep answers and accepted photo uploads when entering the retake flow.
- In a completed report, render evidence-backed observations/claims with compact source labels such as “Your answer: duration” and “Photo: crown/top”. Keep photo language descriptive, not diagnostic.
- Do not synthesize daily tasks from local hard-coded heuristics. If the evidence-checked routine endpoint returns no steps, do not label generic tasks as personalized or AI-generated.

## Verification

- Backend unit tests cover all five images included, one-image fetch failure, omitted/duplicate/invalid photo verdicts, non-scalp and low-clarity verdicts, fabricated answer IDs, and unsupported/empty model output. Every failure must produce `needs_photo_retake` or unavailable with no report claims.
- Flutter model/state tests cover `needs_photo_retake` as not available, failed-angle mapping, preservation of answers/accepted photos for replacement, and hiding report-only actions until a valid result exists.
- Widget tests cover the retake-required screen and verify there is no score, report PDF/share action, product CTA, or generated routine in that state.
- Update the OpenAPI contract and keep all tests offline with synthetic data. Passing these checks verifies the evidence gate and status behavior only; it does not certify clinical correctness.

## Approval boundary

This document is the proposed implementation design. No application code or API contract has been changed yet. Implementation begins after this design is approved.
