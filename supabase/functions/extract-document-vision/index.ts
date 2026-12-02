// Supabase Edge Function: extract-document-vision
//
// Sends a broker-uploaded image to Anthropic's vision-capable Claude models for layout-aware
// structured extraction, and returns the result as JSON. This function exists ONLY because a
// secret API key can never live in the RenewalIQ frontend (a Vite app ships everything it's given
// straight to the browser) — this Edge Function is the one place that key is allowed to exist,
// read from an Edge Function secret (never a VITE_-prefixed variable, never committed).
//
// Auth: Supabase verifies the caller's JWT before this function body runs (the default for every
// Edge Function unless deployed with --no-verify-jwt, which this one deliberately is NOT) — so an
// anonymous request never reaches here, and never reaches the metered Anthropic API. Deploy and
// invoke this normally; do not add --no-verify-jwt.
//
// Deployed automatically (GitHub Action .github/workflows/deploy-extract-document-vision.yml) whenever this
// folder changes on the production branch. Manual deployment, if ever needed:
//   supabase functions deploy extract-document-vision
//   supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
//   (optional) supabase secrets set ANTHROPIC_VISION_MODEL=claude-sonnet-5
//   (optional) supabase secrets set ANTHROPIC_EMAIL_MODEL=...   (the Email Assistant; else the vision model)
//   (optional) supabase secrets set ANTHROPIC_SUMMARY_MODEL=... (account notes summaries; else the email model)
//
// Every read is kept (ai_read_cache, migration 0046) and reused — the same page is paid for once —
// and every request is logged with its token counts and cost (ai_usage_events; prices in pricing.ts).

import { handleRead, type ModelCallResult } from './handler.ts';
import { restStore, sanitizeContext, userIdFromJwt } from './store.ts';
import { EMAIL_MAX_TOKENS, EMAIL_PROMPT, EMAIL_TOOL, emailModel, emailUserMessage, validateEmailRequest } from './email.ts';
import { SUMMARY_MAX_TOKENS, SUMMARY_PROMPT, SUMMARY_TOOL, notesUserMessage, summaryFrom, summaryModel, validateNotesRequest } from './summary.ts';
import { DIRECTORY_MAX_TOKENS, DIRECTORY_PROMPT, DIRECTORY_TOOL, directoryFrom, directoryModel, directoryUserMessage, validateDirectoryRequest } from './directory.ts';
import { STATEMENT_MAX_TOKENS, STATEMENT_PROMPT, STATEMENT_TOOL, statementFrom, statementModel, statementUserMessage, validateStatementRequest } from './statement.ts';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MODEL = 'claude-sonnet-5';
// A full schedule page (30+ rows) needs room; transcription of a dense page too.
const MAX_TOKENS = 8192;

// ~4MB of base64 (≈3MB raw image) — comfortably above what the client ever sends (images are
// resized client-side before upload) while still bounding request size/cost per call.
const MAX_BASE64_LENGTH = 4_000_000;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const DOCUMENT_TYPES = [
  'application',
  'loss_run',
  'vehicle_schedule',
  'driver_schedule',
  'financials',
  'driver_license',
  'vehicle_registration',
  'insurance_id_card',
  'insurance_declarations',
  'other',
] as const;

const SCALAR_FIELD_PATHS = [
  'business.namedInsured',
  'business.legalEntity',
  'business.dba',
  'business.fein',
  'business.address',
  'business.city',
  'business.state',
  'business.zip',
  'business.yearsInBusiness',
  'business.annualRevenue',
  'business.descriptionOfOperations',
  'transportation.dotNumber',
  'transportation.mcNumber',
  'transportation.fleetSize',
  'transportation.vehicleTypes',
  'transportation.statesOfOperation',
  'transportation.operatingRadius',
  'transportation.commoditiesHauled',
  'transportation.driverCount',
  'transportation.minDriverAge',
  'transportation.minDriverExperienceYears',
  'transportation.telematics',
  'transportation.dashcams',
  'coverageLine',
  'coverage.auto_liability.requestedLimit',
  'coverage.auto_liability.currentLimit',
  'coverage.motor_truck_cargo.requestedLimit',
  'coverage.motor_truck_cargo.currentLimit',
  'coverage.physical_damage.requestedLimit',
  'coverage.physical_damage.currentLimit',
  'coverage.general_liability.requestedLimit',
  'coverage.general_liability.currentLimit',
  'coverage.warehouse_legal_liability.requestedLimit',
  'coverage.warehouse_legal_liability.currentLimit',
] as const;

const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;

const DRIVER_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    dob: { type: 'string', description: 'As printed, e.g. MM/DD/YYYY' },
    address: { type: 'string' },
    licenseState: { type: 'string' },
    licenseNumber: { type: 'string' },
    licenseClass: { type: 'string' },
    isCDL: { type: 'boolean' },
    issueDate: { type: 'string' },
    expirationDate: { type: 'string' },
    cdlOriginalIssueDate: { type: 'string', description: 'Only when explicitly labeled as the ORIGINAL / first CDL issue date (MVRs, driver schedules) — never the current license issue date.' },
    hireDate: { type: 'string', description: 'Date of hire, when listed.' },
    restrictions: { type: 'string' },
    endorsements: { type: 'string' },
    violations: { type: 'string', description: 'Violations/accidents listed for this driver, as printed.' },
    fieldConfidence: { type: 'object', description: 'Per-field confidence, keyed by the sub-field name above (e.g. {"expirationDate":"low"}).' },
  },
};

const VEHICLE_SCHEMA = {
  type: 'object',
  properties: {
    vin: { type: 'string' },
    make: { type: 'string' },
    model: { type: 'string' },
    year: { type: 'number' },
    plate: { type: 'string' },
    value: { type: 'number', description: 'Stated value / cost new, when listed.' },
    fieldConfidence: { type: 'object' },
  },
};

// Kept in sync by hand with src/services/ingestion/visionExtraction.ts's VisionExtractionResult —
// this is the contract between the two. The client independently re-validates every field against
// its own format rules (dates, VINs, state codes, ...) before trusting any of it, so this schema
// only needs to constrain shape/enums, not full business-rule correctness.
const RESPONSE_TOOL = {
  name: 'extracted_submission_data',
  description: 'Structured data read directly from an insurance-submission-related image (a driver license, vehicle registration, insurance card, declarations page, loss run, driver/vehicle schedule, W-9, application, screenshot, or other document).',
  input_schema: {
    type: 'object',
    properties: {
      documentType: { type: 'string', enum: DOCUMENT_TYPES },
      documentTypeConfidence: { type: 'string', enum: CONFIDENCE_LEVELS },
      scalarFields: {
        type: 'array',
        description: 'Business/transportation/coverage fields with a defined home in the risk profile. Only include a field you can actually read — never invent a value for a fieldPath just because it exists in this list.',
        items: {
          type: 'object',
          properties: {
            fieldPath: { type: 'string', enum: SCALAR_FIELD_PATHS },
            value: { description: 'string, number, boolean, or array of strings depending on the field' },
            confidence: { type: 'string', enum: CONFIDENCE_LEVELS },
          },
          required: ['fieldPath', 'value', 'confidence'],
        },
      },
      driver: {
        ...DRIVER_SCHEMA,
        description: "Only for a document about ONE driver: a driver's license/CDL, an MVR, or a single driver-identity section. Omit any sub-field you cannot clearly read — never guess. A list or schedule of drivers goes in drivers instead.",
      },
      drivers: {
        type: 'array',
        description: 'Every driver listed on a driver schedule, driver list, application driver section or roster on this page — one entry per driver row. Omit when the page is about one driver (use driver).',
        items: DRIVER_SCHEMA,
      },
      vehicle: {
        ...VEHICLE_SCHEMA,
        description: 'Only for a document about ONE vehicle: a vehicle registration, title or single vehicle-identity section. A list or schedule of vehicles goes in vehicles instead.',
      },
      vehicles: {
        type: 'array',
        description: 'Every vehicle/trailer listed on a vehicle schedule, auto ID card, declarations schedule or application vehicle section on this page — one entry per row. Omit when the page is about one vehicle (use vehicle).',
        items: VEHICLE_SCHEMA,
      },
      lossRuns: {
        type: 'array',
        description: 'Present only if the page is (part of) a loss run / claims history report: one entry per policy (policy number + period) the report covers on this page, with what the report itself states. Omit a value that is not printed — never compute or guess one.',
        items: {
          type: 'object',
          properties: {
            carrier: { type: 'string', description: 'The insurance company that issued the report, as printed.' },
            policyNumber: { type: 'string' },
            reportDate: { type: 'string', description: 'When the report was run / valued (valuation date, "as of", printed date).' },
            coverageStart: { type: 'string', description: 'Policy period start.' },
            coverageEnd: { type: 'string', description: 'Policy period end.' },
            claimCount: { type: 'number', description: 'Number of claims the report states for this policy.' },
            totalPaid: { type: 'number' },
            totalReserve: { type: 'number' },
            totalIncurred: { type: 'number' },
            noLosses: { type: 'boolean', description: 'True ONLY if the report explicitly says there were no losses/claims for this policy (e.g. "No losses reported", "No claims").' },
          },
        },
      },
      lossEntries: {
        type: 'array',
        description: 'Every claim listed, if the page shows a loss run / claims history.',
        items: {
          type: 'object',
          properties: {
            lossDate: { type: 'string' },
            claimType: { type: 'string' },
            paid: { type: 'number' },
            reserved: { type: 'number' },
            incurred: { type: 'number' },
            status: { type: 'string', enum: ['open', 'closed'] },
            claimNumber: { type: 'string' },
            description: { type: 'string' },
            policyNumber: { type: 'string', description: 'The policy number this claim is listed under, when the report shows more than one policy.' },
            confidence: { type: 'string', enum: CONFIDENCE_LEVELS },
          },
        },
      },
      candidateNotes: {
        type: 'string',
        description: "Anything else clearly readable that doesn't fit a field above (e.g. the document doesn't match a known template) — a company name, DOT number, city/state, phone number, etc. Never leave a readable document at zero extracted information just because it isn't a recognized template.",
      },
    },
    required: ['documentType', 'documentTypeConfidence', 'scalarFields'],
  },
};

const SYSTEM_PROMPT = `You are the image-understanding step of Renewal IQ, a commercial trucking insurance submission tool. Brokers upload photos, screenshots and scanned PDF pages of driver's licenses, vehicle registrations, insurance ID cards, declarations pages, loss runs, driver/vehicle schedules, W-9s, applications, and email/text screenshots — often phone photos with imperfect angle, lighting, or resolution.

Read the image and call the extracted_submission_data tool with what you can actually see. Rules that matter more than completeness:

1. NEVER guess or hallucinate a character, digit, or word you cannot clearly read. If part of a field is legible and part isn't, omit the whole field rather than filling in a plausible-looking guess — a wrong value is worse than a missing one. This applies especially to identifiers (license numbers, VINs, DOT/MC numbers) and dates, where a single wrong character is a real, harmful error.
2. Classify the document type as best you can from what's visible — do not rely on or ask about any filename.
3. If the document doesn't match a known template (documentType "other"), still extract any clearly readable business-identifying information (company name, DOT number, address, phone) into scalarFields, and note anything else readable in candidateNotes. A document not matching a template is never a reason to return nothing.
4. If the image is only partially readable (glare, blur, cropping, an unclear field), extract every field that IS legible and simply omit the ones that aren't — never discard the whole document because one part is unclear.
5. Give each field's own confidence rather than one confidence for the whole document — a name read with total certainty and a smudged expiration date should not share a confidence level.
6. A driver's own personal fields (name, DOB, address, license info) belong ONLY in the driver / drivers objects, never in scalarFields' business.* paths — a driver's license is not the submission's business information.
7. business.dba: ONLY include this if the document explicitly labels a value as a DBA, "d/b/a", trade name, assumed name, or fictitious business name (e.g. a W-9's "Business name/disregarded entity name, if different from above" line, or an application's "DBA:" field). Never infer a DBA from the named insured, a nickname mentioned in passing, or any other unlabeled text. Leave this out entirely if the document has no such explicit label — it is genuinely optional and a missing DBA is not a gap.
8. business.fein: ONLY include this if the value is clearly labeled FEIN, EIN, "Employer Identification Number", "Federal Tax ID", or (on a W-9) the "Employer identification number" box specifically — never the adjacent "Social Security Number" box on the same form, even though both are 9 digits. It must read as exactly 9 digits (formatted either XX-XXXXXXX or as 9 plain digits); if you cannot clearly read all 9 digits or the label is ambiguous, omit the field rather than guessing. Never copy a DOT number, MC number, phone number, or any other digit string into this field just because it is 9 digits long.
9. coverage.*.currentLimit / coverage.*.requestedLimit: a split limit (per occurrence / aggregate, e.g. "$1,000,000/$2,000,000" or "1M/2M") must be returned as a string exactly as shown, keeping the "/" between the amounts — never as one number, and never with the amounts run together.
10. Lists: read EVERY row of a driver, vehicle or claims table on the page — do not stop after the first few, and never merge two rows. A row you cannot read clearly still goes in with only the cells you can read.
11. Loss runs: put what the report states about each policy (carrier, policy number, period, valuation date, stated totals/claim count) in lossRuns, and each claim in lossEntries. Never report "no losses" unless the page explicitly says so.`;

// --------------------------------------------------------------------------------------------
// mode: "transcribe" — the document preview's "select text on the photo". Plain transcription of
// every printed line with its position; nothing here is extracted into the account.
// --------------------------------------------------------------------------------------------
const TRANSCRIBE_TOOL = {
  name: 'transcribed_text',
  description: 'Every line of printed text visible in the image, in reading order, each with its bounding box.',
  input_schema: {
    type: 'object',
    properties: {
      lines: {
        type: 'array',
        description: 'One entry per printed line of text, top to bottom, left to right.',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'The line exactly as printed.' },
            box: {
              type: 'array',
              description: 'Bounding box [x0, y0, x1, y1] of this line, in thousandths of the image width (x) and height (y): 0 is the left/top edge, 1000 the right/bottom edge.',
              items: { type: 'number' },
              minItems: 4,
              maxItems: 4,
            },
          },
          required: ['text', 'box'],
        },
      },
    },
    required: ['lines'],
  },
} as const;

const TRANSCRIBE_PROMPT = `You transcribe the printed text in a photo or scan of a document (often a driver's license, ID card, registration, declarations page or loss run, photographed with a phone).

Call the transcribed_text tool with every line of printed text you can read, in reading order (top to bottom, then left to right). Rules:
1. Copy each line exactly as printed — same characters, digits, punctuation, capitalization and spacing. Do not correct, reformat, expand abbreviations or translate. Field labels printed on the card (e.g. "4d DLN", "3 DOB") are part of the line.
2. Never guess. If a character or word can't be read with confidence, leave that word out of the line; if the whole line is unreadable, leave the line out.
3. Text that sits side by side on one visual row but in clearly separate columns is separate lines.
4. Skip signatures, handwriting that is only a scribble, and decorative background patterns.
5. For each line give its bounding box as [x0, y0, x1, y1] in thousandths of the image width and height (0 = left/top edge, 1000 = right/bottom edge), tight around the line's text.`;

// One Anthropic call that must answer with the given tool. Error bodies (which can carry account or
// billing detail) are logged here only, never relayed to the browser.
async function callAnthropic(apiKey: string, payload: Record<string, unknown>, fallbackModel: string): Promise<ModelCallResult> {
  let anthropicRes: Response;
  try {
    anthropicRes = await fetch(ANTHROPIC_API_URL, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.error('extract-document-vision: network error calling Anthropic', err);
    return { ok: false, status: 0 };
  }
  if (!anthropicRes.ok) {
    const errText = await anthropicRes.text().catch(() => '');
    console.error(`extract-document-vision: Anthropic API returned ${anthropicRes.status}`, errText.slice(0, 2000));
    return { ok: false, status: anthropicRes.status };
  }
  const data = await anthropicRes.json();
  const toolUse = Array.isArray(data?.content) ? data.content.find((block: { type?: string }) => block?.type === 'tool_use') : null;
  if (!toolUse?.input) console.error('extract-document-vision: no tool_use block in Anthropic response');
  // The model that actually answered and the token counts Anthropic reports — what it is billed on.
  return { ok: true, status: anthropicRes.status, output: toolUse?.input, model: typeof data?.model === 'string' ? data.model : fallbackModel, usage: data?.usage ?? null };
}

function corsHeaders(): HeadersInit {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(), 'Content-Type': 'application/json' } });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders() });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) {
    // Deliberately vague to the client (never confirm/deny internal config specifics beyond this),
    // but explicit enough server-side (via the Supabase function logs) to diagnose quickly.
    console.error('extract-document-vision: ANTHROPIC_API_KEY is not set');
    return jsonResponse({ error: 'Vision extraction is not configured on this project yet.' }, 503);
  }

  let body: { imageBase64?: string; mimeType?: string; fileName?: string; mode?: string; context?: unknown; emailText?: unknown; notesText?: unknown; directoryText?: unknown; statementText?: unknown };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  // Without these (only outside Supabase), reads still work — just uncached and unlogged.
  const store = supabaseUrl && serviceKey ? restStore(supabaseUrl, serviceKey) : null;

  if (body.mode === 'email') {
    // Signed-in agents only: a request with just the public anon key never reaches the paid API.
    const userId = userIdFromJwt(req.headers.get('Authorization'));
    if (!userId) return jsonResponse({ error: 'Sign in to use the Email Assistant’s AI reading.' }, 401);
    const checked = validateEmailRequest(body);
    if (!checked.ok) return jsonResponse({ error: checked.error }, 400);
    const model = emailModel((n) => Deno.env.get(n), DEFAULT_MODEL);
    const result = await handleRead(
      {
        operation: 'email_extraction',
        content: checked.text,
        fileName: null,
        context: sanitizeContext(body.context),
        userId,
      },
      {
        store,
        configuredModel: model,
        callModel: () =>
          callAnthropic(
            apiKey,
            { model, max_tokens: EMAIL_MAX_TOKENS, system: EMAIL_PROMPT, tools: [EMAIL_TOOL], tool_choice: { type: 'tool', name: EMAIL_TOOL.name }, messages: [{ role: 'user', content: emailUserMessage(checked.text) }] },
            model
          ),
      }
    );
    // The model that answered goes back with the answer, so the app records which one read the email.
    return result.status === 200 && 'fromCache' in result ? jsonResponse({ extraction: result.body, model: result.model, fromCache: result.fromCache }, 200) : jsonResponse(result.body, result.status);
  }

  if (body.mode === 'notes_summary') {
    // The account card's Summarize button (0082): signed-in agents only.
    const userId = userIdFromJwt(req.headers.get('Authorization'));
    if (!userId) return jsonResponse({ error: 'Sign in to summarize notes.' }, 401);
    const checked = validateNotesRequest(body);
    if (!checked.ok) return jsonResponse({ error: checked.error }, 400);
    const model = summaryModel((n) => Deno.env.get(n), DEFAULT_MODEL);
    const result = await handleRead(
      { operation: 'notes_summary', content: checked.text, fileName: null, context: sanitizeContext(body.context), userId },
      {
        store,
        configuredModel: model,
        callModel: () =>
          callAnthropic(
            apiKey,
            { model, max_tokens: SUMMARY_MAX_TOKENS, system: SUMMARY_PROMPT, tools: [SUMMARY_TOOL], tool_choice: { type: 'tool', name: SUMMARY_TOOL.name }, messages: [{ role: 'user', content: notesUserMessage(checked.text) }] },
            model
          ),
      }
    );
    if (result.status !== 200 || !('fromCache' in result)) return jsonResponse(result.body, result.status);
    const summary = summaryFrom(result.body);
    return summary ? jsonResponse({ summary, model: result.model, fromCache: result.fromCache }, 200) : jsonResponse({ error: 'The model did not return a summary.' }, 502);
  }

  if (body.mode === 'market_directory') {
    // Market Directory → Import of a PDF / Word / text market list: signed-in users only (the app limits it to admins).
    const userId = userIdFromJwt(req.headers.get('Authorization'));
    if (!userId) return jsonResponse({ error: 'Sign in to read a market list.' }, 401);
    const checked = validateDirectoryRequest(body);
    if (!checked.ok) return jsonResponse({ error: checked.error }, 400);
    const model = directoryModel((n) => Deno.env.get(n), DEFAULT_MODEL);
    const result = await handleRead(
      { operation: 'market_directory', content: checked.text, fileName: null, context: sanitizeContext(body.context), userId },
      {
        store,
        configuredModel: model,
        callModel: () =>
          callAnthropic(
            apiKey,
            { model, max_tokens: DIRECTORY_MAX_TOKENS, system: DIRECTORY_PROMPT, tools: [DIRECTORY_TOOL], tool_choice: { type: 'tool', name: DIRECTORY_TOOL.name }, messages: [{ role: 'user', content: directoryUserMessage(checked.text) }] },
            model
          ),
      }
    );
    if (result.status !== 200 || !('fromCache' in result)) return jsonResponse(result.body, result.status);
    const markets = directoryFrom(result.body);
    return markets ? jsonResponse({ markets, model: result.model, fromCache: result.fromCache }, 200) : jsonResponse({ error: 'No markets were found in this file.' }, 502);
  }

  if (body.mode === 'money_statement') {
    // Income & expenses → Import statement → "Read with AI" (the admin clicks it): signed-in users only.
    const userId = userIdFromJwt(req.headers.get('Authorization'));
    if (!userId) return jsonResponse({ error: 'Sign in to read a statement.' }, 401);
    const checked = validateStatementRequest(body);
    if (!checked.ok) return jsonResponse({ error: checked.error }, 400);
    const model = statementModel((n) => Deno.env.get(n), DEFAULT_MODEL);
    const result = await handleRead(
      { operation: 'money_statement', content: checked.text, fileName: null, context: sanitizeContext(body.context), userId },
      {
        store,
        configuredModel: model,
        callModel: () =>
          callAnthropic(
            apiKey,
            { model, max_tokens: STATEMENT_MAX_TOKENS, system: STATEMENT_PROMPT, tools: [STATEMENT_TOOL], tool_choice: { type: 'tool', name: STATEMENT_TOOL.name }, messages: [{ role: 'user', content: statementUserMessage(checked.text) }] },
            model
          ),
      }
    );
    if (result.status !== 200 || !('fromCache' in result)) return jsonResponse(result.body, result.status);
    const statement = statementFrom(result.body);
    return statement ? jsonResponse({ statement, model: result.model, fromCache: result.fromCache }, 200) : jsonResponse({ error: 'No income or expense lines were found in this file.' }, 502);
  }

  const { imageBase64, mimeType, fileName } = body;
  const transcribe = body.mode === 'transcribe';
  if (!imageBase64 || typeof imageBase64 !== 'string') return jsonResponse({ error: 'imageBase64 is required' }, 400);
  if (imageBase64.length > MAX_BASE64_LENGTH) return jsonResponse({ error: 'Image is too large' }, 400);
  if (!mimeType || !ALLOWED_MIME_TYPES.has(mimeType)) return jsonResponse({ error: 'Unsupported image type' }, 400);

  const model = Deno.env.get('ANTHROPIC_VISION_MODEL') || DEFAULT_MODEL;

  const callModel = (): Promise<ModelCallResult> =>
    callAnthropic(
      apiKey,
      {
        model,
        max_tokens: MAX_TOKENS,
        system: transcribe ? TRANSCRIBE_PROMPT : SYSTEM_PROMPT,
        tools: [transcribe ? TRANSCRIBE_TOOL : RESPONSE_TOOL],
        tool_choice: { type: 'tool', name: transcribe ? TRANSCRIBE_TOOL.name : RESPONSE_TOOL.name },
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: mimeType, data: imageBase64 } },
              {
                type: 'text',
                text: transcribe
                  ? 'Transcribe every line of printed text in this image, with its bounding box.'
                  : `Extract everything you can read from this image${fileName ? ` (uploaded as "${fileName}" — do not use the filename to infer document type, only what's visibly on the image)` : ''}.`,
              },
            ],
          },
        ],
      },
      model
    );

  const result = await handleRead(
    {
      operation: transcribe ? 'transcription' : 'structured_extraction',
      content: imageBase64,
      fileName: typeof fileName === 'string' ? fileName : null,
      context: sanitizeContext(body.context),
      userId: userIdFromJwt(req.headers.get('Authorization')),
    },
    { store, callModel, configuredModel: model }
  );
  return jsonResponse(result.body, result.status);
});
