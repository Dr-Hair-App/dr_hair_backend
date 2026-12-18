import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiAiService } from '../src/modules/ai/infrastructure/GeminiAiService.js';
import { config } from '../src/config/env.js';
import { clearStorageBindings, setStorageBindings } from '../src/shared/storage/runtime.js';

describe('GeminiAiService Unit & Integration Tests', () => {
  it('keeps only allowed product categories for a provider-backed non-priority result', async () => {
    const service = new GeminiAiService({
      apiKey: 'test-fake-key',
      fetchFn: async () => ({
        ok: true,
        json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
          scalp_health_score: 75, stage_classification: 'Reported thinning', summary: 'Reported gradual thinning.',
          next_step_recommendation: { type: 'products' },
          recommended_regimen: { target_products: [{ category: 'Serums' }, { category: 'Medicine' }, { category: 'Serums' }] },
        }) }] } }] }),
      }),
    });
    const result = await service.generateHairTestAssessment({ hair_fall_pattern: 'gradual' });
    assert.equal(result.next_step_recommendation.type, 'products');
    assert.deepEqual(result.recommended_regimen.target_products, [{ category: 'Serums' }]);
    const priority = await service.generateHairTestAssessment({ hair_fall_pattern: 'patchy' });
    assert.equal(priority.next_step_recommendation.type, 'doctor_appointment');
    assert.deepEqual(priority.recommended_regimen.target_products, []);
  });
  it('should not invent a score, stage, or product plan when no API key is provided', async () => {
    const service = new GeminiAiService({ apiKey: '' });
    const result = await service.generateHairTestAssessment({
      gender: 'Male',
      daily_hair_fall: '100+ hairs',
      stress_level: 'High',
      dandruff: 'Moderate',
      protein_intake: 'Low',
    });

    assert.ok(result);
    assert.equal(result.ai_status, 'unavailable');
    assert.equal(result.scalp_health_score, null);
    assert.equal(result.stage_classification, null);
    assert.deepEqual(result.root_causes, []);
    assert.deepEqual(result.recommended_regimen.daily_steps, []);
    assert.deepEqual(result.recommended_regimen.target_products, []);
    assert.equal(result.next_step_recommendation.type, 'unavailable');
    assert.equal(result.generated_by, 'unavailable');
  });

  it('should direct reported rapid or patchy loss to a clinician if AI is unavailable', async () => {
    const service = new GeminiAiService({ apiKey: '' });
    const result = await service.generateHairTestAssessment({
      hair_fall_increasing: 'Yes',
      hair_fall_pattern: 'Patchy hair loss',
    });

    assert.equal(result.ai_status, 'unavailable');
    assert.equal(result.next_step_recommendation.type, 'doctor_appointment');
    assert.match(result.next_step_recommendation.reason, /clinician/i);
  });

  it('keeps unknown answers unknown and leaves diet/routine generation for explicit actions', () => {
    const prompt = new GeminiAiService({ apiKey: 'test-only' })._buildPrompt({ primary_concern: 'Patchy loss' });
    assert.match(prompt, /Unknown \/ not provided/);
    assert.match(prompt, /Patchy loss/);
    assert.doesNotMatch(prompt, /50-100 hairs|Vegetarian|Diffuse thinning/);
    assert.match(prompt, /"diet_plan": \{\}/);
    assert.match(prompt, /"daily_steps": \[\]/);
  });

  it('should classify a scalp image from a mocked Gemini vision response', async () => {
    const service = new GeminiAiService({
      apiKey: 'test-key',
      fetchFn: async (_url, options) => {
        assert.ok(options.signal);
        return {
          ok: true,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    is_hair: true,
                    status: 'hairDetected',
                    confidence: 0.94,
                    message: 'Scalp verified.',
                    details: 'Mocked scalp image response.',
                  }),
                }],
              },
            }],
          }),
        };
      },
    });

    const result = await service.detectHairAndScalpImage({
      base64Data: 'c3ludGhldGljLWltYWdl',
      mimeType: 'image/jpeg',
      label: 'Front Hairline',
    });

    assert.equal(result.status, 'hairDetected');
    assert.equal(result.is_hair, true);
    assert.equal(result.confidence, 0.94);
  });

  it('does not infer identity or send the reference image', async () => {
    let capturedBody;
    const service = new GeminiAiService({
      apiKey: 'test-key',
      fetchFn: async (_url, options) => {
        capturedBody = JSON.parse(options.body);
        return {
          ok: true,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    is_hair: false,
                    status: 'personMismatch',
                    confidence: 0.96,
                    same_person: false,
                    detected_angle: 'Crown / Top',
                    follicle_visibility: 'Clear',
                    message: 'Photos appear to be of different people. Please ensure all 3 photos are of the same person.',
                    details: 'Hair color or scalp tone does not match your reference photo.',
                  }),
                }],
              },
            }],
          }),
        };
      },
    });

    const result = await service.detectHairAndScalpImage({
      base64Data: 'dGFyZ2V0LWltYWdl',
      referenceBase64: 'cmVmZXJlbmNlLWltYWdl',
      label: 'Crown / Top',
    });

    assert.equal(result.status, 'verificationUnavailable');
    assert.equal(result.is_hair, false);
    assert.equal(capturedBody.contents[0].parts.filter((p) => p.inline_data).length, 1);
    assert.ok(!JSON.stringify(capturedBody).includes('cmVmZXJlbmNlLWltYWdl'));
  });

  it('recovers from truncated scalp verification and reads the complete fallback answer', async () => {
    const calls = [];
    const service = new GeminiAiService({
      apiKey: 'test-key',
      model: 'primary',
      fallbackModel: 'fallback',
      logger: {},
      fetchFn: async (url, options) => {
        calls.push(new URL(url).pathname);
        assert.ok(JSON.parse(options.body).generationConfig.maxOutputTokens > 600);
        return Response.json({
          candidates: [calls.length === 1
            ? { finishReason: 'MAX_TOKENS' }
            : {
              finishReason: 'STOP',
              content: { parts: [
                { thought: true, text: 'Working through the input.' },
                { text: '{"status":"hairDetected",' },
                { text: '"is_hair":true}' },
              ] },
            }],
        });
      },
    });

    const result = await service.detectHairAndScalpImage({ imageBuffer: Buffer.from('test-image') });
    assert.equal(result.status, 'hairDetected');
    assert.match(result.source, /fallback/);
    assert.deepEqual(calls, ['/v1beta/models/primary:generateContent', '/v1beta/models/fallback:generateContent']);
  });

  it('should parse valid JSON returned from mocked Gemini API', async () => {
    const mockApiResponse = {
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  scalp_health_score: 82,
                  stage_classification: 'Norwood Stage 2',
                  summary: 'Early hairline recession with good follicular density at crown.',
                  root_causes: [
                    { factor: 'DHT Sensitivity', severity: 'Moderate', explanation: 'Mild temple thinning.' },
                  ],
                  diet_plan: {
                    summary: 'High protein diet',
                    foods_to_eat: ['Eggs', 'Spinach'],
                    foods_to_avoid: ['Sugary soda'],
                    hydration_target: '3L',
                    key_nutrients: ['Biotin', 'Zinc'],
                  },
                  lifestyle_guidance: {
                    summary: 'Gentle scalp care',
                    scalp_care_tips: ['Wash 3x/week'],
                    oiling_rules: ['No overnight oiling'],
                    sleep_and_stress: ['8 hours sleep'],
                  },
                  recommended_regimen: {
                    summary: 'Growth serum + Biotin',
                    daily_steps: [{ step: 'Morning', instruction: 'Apply serum' }],
                    target_products: [{ name: 'Growth Serum', category: 'Serums', reason: 'Strengthens follicles' }],
                  },
                }),
              },
            ],
          },
        },
      ],
    };

    const mockFetch = async () => ({
      ok: true,
      json: async () => mockApiResponse,
    });

    const service = new GeminiAiService({
      apiKey: 'test-fake-key',
      fetchFn: mockFetch,
    });

    const result = await service.generateHairTestAssessment({ gender: 'Male' });
    assert.equal(result.scalp_health_score, 82);
    assert.equal(result.stage_classification, 'Norwood Stage 2');
    assert.ok(result.generated_by.includes('Dr. Hair Assistant'));
    assert.equal(result.ai_status, 'available');
    assert.equal(result.root_causes[0].factor, 'DHT Sensitivity');
    assert.deepEqual(result.diet_plan, {});
    assert.deepEqual(result.recommended_regimen, { summary: '', daily_steps: [], target_products: [] });
  });

  it('should verify up to five optimized private scalp photos in the assessment request', async () => {
    let sentParts = [];
    const service = new GeminiAiService({
      apiKey: 'test-fake-key',
      imageStorage: {
        downloadAuthenticatedImage: async (publicId) => ({
          data: `encoded-${publicId}`,
          mimeType: 'image/jpeg',
        }),
      },
      fetchFn: async (_url, options) => {
        sentParts = JSON.parse(options.body).contents[0].parts;
        return {
          ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({
              scalp_health_score: 81,
              stage_classification: 'Reported thinning pattern',
              summary: 'A non-diagnostic screening summary.',
              scalp_photo_verification: [
                { angle: 'front', status: 'hairDetected', is_hair: true, confidence: 0.9 },
                { angle: 'top', status: 'notHair', is_hair: false, confidence: 0.95 },
                { angle: 'left', status: 'lowClarity', is_hair: false, confidence: 0.75 },
                { angle: 'right', status: 'hairDetected', is_hair: true, confidence: 0.85 },
                { angle: 'back', status: 'hairDetected', is_hair: true, confidence: 0.8 },
              ],
              recommended_regimen: { daily_steps: [] },
            }) }] } }],
          }),
        };
      },
      logger: { warn() {}, error() {} },
    });

    const result = await service.generateHairTestAssessment({
      scalp_photos: [
        { file_name: 'assessment/front', format: 'jpg', angle: 'front', delivery_type: 'authenticated' },
        { file_name: 'assessment/top', format: 'jpg', angle: 'top', delivery_type: 'authenticated' },
        { file_name: 'assessment/left', format: 'jpg', angle: 'left', delivery_type: 'authenticated' },
        { file_name: 'assessment/right', format: 'jpg', angle: 'right', delivery_type: 'authenticated' },
        { file_name: 'assessment/back', format: 'jpg', angle: 'back', delivery_type: 'authenticated' },
      ],
    });

    const imageParts = sentParts.filter((part) => part.inline_data);
    assert.equal(imageParts.length, 5);
    assert.deepEqual(imageParts.map((part) => part.inline_data.data), [
      'encoded-assessment/front',
      'encoded-assessment/top',
      'encoded-assessment/left',
      'encoded-assessment/right',
      'encoded-assessment/back',
    ]);
    assert.deepEqual(result.scalp_photo_verification.map(({ angle, file_name, status }) => ({ angle, file_name, status })), [
      { angle: 'front', file_name: 'assessment/front', status: 'hairDetected' },
      { angle: 'top', file_name: 'assessment/top', status: 'notHair' },
      { angle: 'left', file_name: 'assessment/left', status: 'lowClarity' },
      { angle: 'right', file_name: 'assessment/right', status: 'hairDetected' },
      { angle: 'back', file_name: 'assessment/back', status: 'hairDetected' },
    ]);
    assert.ok(sentParts.some((part) => part.text?.includes('front, top, left, right, back')));
  });

  it('keeps unreturned or uncheckable photo verdicts unavailable and never infers them from fallback', async () => {
    const photos = [
      { file_name: 'assessment/front', format: 'jpg', angle: 'front', delivery_type: 'authenticated' },
      { file_name: 'assessment/top', format: 'jpg', angle: 'top', delivery_type: 'authenticated' },
    ];
    const service = new GeminiAiService({
      apiKey: 'test-key',
      imageStorage: {
        downloadAuthenticatedImage: async (publicId) => {
          if (publicId.endsWith('/top')) throw new Error('synthetic image unavailable');
          return { data: 'aW1hZ2U=', mimeType: 'image/jpeg' };
        },
      },
      fetchFn: async () => ({
        ok: true,
        json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
          scalp_health_score: 80,
          stage_classification: 'Reported pattern',
          summary: 'Screening summary.',
          scalp_photo_verification: [{ angle: 'front', status: 'hairDetected', is_hair: true, confidence: 0.99 }],
          recommended_regimen: { daily_steps: [] },
        }) }] } }] }),
      }),
      logger: { warn() {}, error() {} },
    });

    const result = await service.generateHairTestAssessment({ scalp_photos: photos });
    assert.deepEqual(result.scalp_photo_verification.map(({ angle, file_name, status }) => ({ angle, file_name, status })), [
      { angle: 'front', file_name: 'assessment/front', status: 'hairDetected' },
      { angle: 'top', file_name: 'assessment/top', status: 'verificationUnavailable' },
    ]);

    const fallback = await new GeminiAiService({ apiKey: '' }).generateHairTestAssessment({ scalp_photos: photos });
    assert.ok(fallback.scalp_photo_verification.every((photo) => photo.status === 'verificationUnavailable'));
  });

  it('falls back from an oversized optimized derivative to the original within the 20 MiB source cap', async () => {
    const requested = [];
    const service = new GeminiAiService({
      apiKey: 'test-key',
      imageStorage: {
        downloadAuthenticatedImage: async (fileName, _format, { maxBytes }) => {
          requested.push(fileName);
          assert.equal(maxBytes, 20 * 1024 * 1024);
          if (fileName.endsWith('.webp')) throw new Error('derivative exceeds bounded read');
          return { data: 'aW1hZ2U=', mimeType: 'image/jpeg' };
        },
      },
      fetchFn: async (_url, options) => ({
        ok: true,
        json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
          scalp_health_score: 80,
          stage_classification: 'Reported pattern',
          summary: 'Screening summary.',
          scalp_photo_verification: [{ angle: 'front', status: 'lowClarity', is_hair: false, confidence: 0.6 }],
          recommended_regimen: { daily_steps: [] },
        }) }] } }] }),
      }),
      logger: { warn() {}, error() {} },
    });

    const result = await service.generateHairTestAssessment({ scalp_photos: [{
      file_name: 'assessment/front.jpg',
      optimized_file_name: 'assessment/front.webp',
      format: 'jpg',
      optimized_format: 'webp',
      angle: 'front',
      delivery_type: 'authenticated',
    }] });

    assert.deepEqual(requested, ['assessment/front.webp', 'assessment/front.jpg']);
    assert.equal(result.scalp_photo_verification[0].status, 'lowClarity');
  });

  it('creates a bounded temporary derivative so large private photos reach Gemini', async () => {
    const inputWidths = [];
    const received = [];
    const source = Buffer.alloc(3 * 1024 * 1024, 0x7f).toString('base64');
    const webp = (size) => {
      const bytes = Buffer.alloc(size);
      bytes.write('RIFF', 0);
      bytes.writeUInt32LE(size - 8, 4);
      bytes.write('WEBP', 8);
      return bytes;
    };
    setStorageBindings({
      R2_MEDIA_BUCKET: { async put() {} },
      IMAGES: {
        input() {
          let width = 0;
          return {
            transform(options) { width = options.width; inputWidths.push(width); return this; },
            output() {
              const bytes = webp(width === 2048 ? 2_400_000 : 1_400_000);
              return { response: async () => ({ ok: true, arrayBuffer: async () => bytes }) };
            },
          };
        },
      },
    });

    try {
      const service = new GeminiAiService({
        apiKey: 'test-key',
        imageStorage: {
          async downloadAuthenticatedImage(_fileName, _format, options) {
            assert.equal(options.maxBytes, 20 * 1024 * 1024);
            return { data: source, mimeType: 'image/jpeg' };
          },
        },
        fetchFn: async (_url, options) => {
          received.push(JSON.parse(options.body).contents[0].parts);
          return {
            ok: true,
            json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({
              scalp_health_score: 80,
              stage_classification: 'Reported pattern',
              summary: 'Screening summary.',
              scalp_photo_verification: [{ angle: 'front', status: 'hairDetected', is_hair: true, confidence: 0.9 }],
              recommended_regimen: { daily_steps: [] },
            }) }] } }] }),
          };
        },
        logger: { warn() {}, error() {} },
      });

      const result = await service.generateHairTestAssessment({ scalp_photos: [{
        file_name: 'assessment/front.jpg',
        format: 'jpg',
        angle: 'front',
        delivery_type: 'authenticated',
      }] });

      const imagePart = received[0].find((part) => part.inline_data);
      assert.deepEqual(inputWidths, [2048, 1600]);
      assert.equal(Buffer.from(imagePart.inline_data.data, 'base64').length, 1_400_000);
      assert.equal(imagePart.inline_data.mime_type, 'image/webp');
      assert.equal(result.scalp_photo_verification[0].status, 'hairDetected');
    } finally {
      clearStorageBindings();
    }
  });

  it('should use the configured fallback model when the primary model is unavailable', async () => {
    const models = [];
    const service = new GeminiAiService({
      apiKey: 'test-fake-key',
      model: 'primary-model',
      fallbackModel: 'fallback-model',
      fetchFn: async (url) => {
        const model = decodeURIComponent(url.match(/models\/([^:]+)/)[1]);
        models.push(model);
        if (model === 'primary-model') {
          return { ok: false, status: 404, text: async () => 'not found' };
        }
        return {
          ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({
              scalp_health_score: 81,
              stage_classification: 'Reported thinning pattern',
              summary: 'A non-diagnostic screening summary.',
              recommended_regimen: { daily_steps: [] },
            }) }] } }],
          }),
        };
      },
      logger: { warn() {}, error() {} },
    });

    const result = await service.generateHairTestAssessment({});
    assert.deepEqual(models, ['primary-model', 'fallback-model']);
    assert.equal(result.generated_by, 'Dr. Hair Assistant (fallback-model)');
  });

  it('caps combined transient retry and model fallback attempts at three Gemini calls', async () => {
    const statuses = [429, 404, 503];
    let calls = 0;
    const service = new GeminiAiService({
      apiKey: 'test-fake-key',
      model: 'primary-model',
      fallbackModel: 'fallback-model',
      fetchFn: async () => ({
        ok: false,
        status: statuses[calls++],
        text: async () => 'temporary failure',
      }),
      logger: { warn() {}, error() {} },
    });

    const result = await service.generateHairTestAssessment({});

    assert.equal(calls, 3);
    assert.equal(result.ai_status, 'unavailable');
  });

  it('should return unavailable without fabricated results when Gemini fails', async () => {
    const mockFailingFetch = async () => ({
      ok: false,
      status: 500,
      text: async () => 'Internal Server Error',
    });

    const service = new GeminiAiService({
      apiKey: 'test-fake-key',
      fetchFn: mockFailingFetch,
    });

    const result = await service.generateHairTestAssessment({ gender: 'Female' });
    assert.ok(result);
    assert.equal(result.ai_status, 'unavailable');
    assert.equal(result.scalp_health_score, null);
    assert.equal(result.stage_classification, null);
    assert.deepEqual(result.recommended_regimen.target_products, []);
  });

  // These provider checks incur external API calls and may consume quota. Keep them
  // out of the normal offline test suite; run only with an explicit opt-in.
  if (process.env.RUN_GEMINI_LIVE_TESTS === '1' && config.gemini?.apiKey) {
    it('should successfully call live Gemini API with configured key', async () => {
      const service = new GeminiAiService();
      const result = await service.generateHairTestAssessment({
        age: '29',
        gender: 'Male',
        duration: '1 year',
        hair_fall_pattern: 'Receding hairline & crown',
        daily_hair_fall: '50-100 hairs',
        dandruff: 'Mild',
        scalp_condition: 'Oily',
        stress_level: 'Moderate',
        diet_type: 'Vegetarian',
        protein_intake: 'Low',
      });

      assert.ok(result);
      assert.equal(typeof result.scalp_health_score, 'number');
      assert.ok(result.scalp_health_score >= 10 && result.scalp_health_score <= 100);
      assert.ok(result.root_causes.length > 0);
      assert.ok(result.diet_plan.foods_to_eat.length > 0);
      assert.ok(result.lifestyle_guidance.scalp_care_tips.length > 0);
      assert.ok(result.recommended_regimen.daily_steps.length > 0);
      console.log('Live Gemini Test Result:', {
        score: result.scalp_health_score,
        stage: result.stage_classification,
        generated_by: result.generated_by,
        root_causes_count: result.root_causes.length,
      });
    });

    it('should test detectHairAndScalpImage with Gemini vision', async () => {
      const service = new GeminiAiService();
      const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
      const detection = await service.detectHairAndScalpImage({
        base64Data: tinyPng,
        mimeType: 'image/png',
        label: 'Front Hairline',
      });
      assert.ok(detection);
      assert.equal(typeof detection.is_hair, 'boolean');
      assert.ok(detection.status);
      assert.ok(detection.message);
    });
  }
});

