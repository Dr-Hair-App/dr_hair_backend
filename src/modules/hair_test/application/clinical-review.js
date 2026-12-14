const isEnabled = (value) => value === true || value === 1 || value === 'true';

export function requiresClinicianReview(assessment = {}) {
  const recommendation = assessment.next_step_recommendation || assessment;
  const recommendationType = String(recommendation.type || '').toLowerCase();
  return isEnabled(assessment.requires_clinician)
    || isEnabled(assessment.is_critical)
    || isEnabled(assessment.in_person_consultation)
    || assessment.ai_status === 'clinician_review_required'
    || isEnabled(recommendation.is_critical)
    || ['doctor_appointment', 'in_person_consultation'].includes(recommendationType);
}
