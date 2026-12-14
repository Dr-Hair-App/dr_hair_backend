import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GenerateAssessmentRoutineUseCase } from '../src/modules/hair_test/application/GenerateAssessmentRoutineUseCase.js';
import { GenerateAssessmentDietPlanUseCase } from '../src/modules/hair_test/application/GenerateAssessmentDietPlanUseCase.js';

const reviewSignals = [
  ['requires_clinician', { requires_clinician: true }],
  ['critical assessment', { is_critical: true }],
  ['in-person assessment', { in_person_consultation: true }],
  ['critical recommendation', { next_step_recommendation: { type: 'self_care', is_critical: true } }],
  ['doctor appointment recommendation', { next_step_recommendation: { type: 'doctor_appointment' } }],
  ['in-person recommendation', { next_step_recommendation: { type: 'in_person_consultation' } }],
  ['clinician review status', { ai_status: 'clinician_review_required' }],
];

function buildUseCase(kind, signal) {
  let generationCalls = 0;
  const assessment = { ai_status: 'available', ...signal };
  const hairTestRepository = {
    findByReferenceNo: async () => ({ reference_no: 'HT-SAFE-1', userId: 42, ai_assessment: assessment }),
    findByUserId: async () => [],
    saveAiAssessment: async () => assert.fail('clinical review must block before persistence'),
  };
  const treatmentRepository = { findByUserId: async () => [] };
  const progressCheckInRepository = { listByUserId: async () => [] };
  const geminiAiService = {
    getConservativeNextStepRecommendation: () => ({ type: 'self_care' }),
    generatePersonalizedRoutine: async () => { generationCalls += 1; return { steps: [{ title: 'Routine step' }] }; },
    generatePersonalizedDietPlan: async () => { generationCalls += 1; return { meals: [] }; },
  };
  const useCase = kind === 'routine'
    ? new GenerateAssessmentRoutineUseCase({ hairTestRepository, treatmentRepository, geminiAiService })
    : new GenerateAssessmentDietPlanUseCase({ hairTestRepository, treatmentRepository, progressCheckInRepository, geminiAiService });
  return { useCase, getGenerationCalls: () => generationCalls };
}

describe('clinical review gates for assessment care generation', () => {
  for (const [signalName, signal] of reviewSignals) {
    for (const kind of ['routine', 'diet plan']) {
      it(`blocks ${kind} generation when ${signalName} requires clinician review`, async () => {
        const { useCase, getGenerationCalls } = buildUseCase(kind, signal);
        await assert.rejects(
          useCase.execute({ userId: 42, referenceNo: 'HT-SAFE-1' }),
          /speak with a clinician/i,
        );
        assert.equal(getGenerationCalls(), 0);
      });
    }
  }
});
