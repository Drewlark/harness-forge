/**
 * Secret detection and redaction.
 *
 * Evidence (research/07 §4.5): secret scanning/redaction components in the wild are
 * PostToolUse output redaction (`updatedToolOutput`), AfterModel/processOutputStream
 * redaction, LangChain PIIMiddleware (redact|mask|hash|block), subprocess env scrubbing
 * (Claude Code `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`), and auto mode blocking "printing a
 * live credential into the transcript". Credential masking at an egress proxy is the
 * stronger primitive; this module is the cheap in-process layer.
 *
 *  redactSecrets / redactString  pattern + exact-value redaction for any text (journals, logs)
 *  secretRedactor                plugin: redacts `tool.result` content and `model.response`
 *                                text parts (never tool_call inputs, never thinking blocks,
 *                                whose signatures must round-trip)
 *  subprocessEnvScrub            copy of an env without secret-looking variables
 *
 * Redactions look like `[REDACTED:github-token]` / `[REDACTED:env:OPENAI_API_KEY]`.
 * Exact-value redaction covers env values ≥ 8 chars whose NAME matches
 * /KEY|TOKEN|SECRET|PASSWORD|…/ — the highest-precision signal available.
 * Limits: stream deltas (`model.delta` events) are emitted before model.response hooks
 * run, and encoded/split secrets (base64, char-by-char) are not detected.
 */
import { hook } from '../core/hooks.ts';
import type { HarnessPlugin, HookRegistration, ModelResponse, ToolResult } from '../core/types.ts';
import { emitCustom } from './ledger.ts';

export interface SecretPattern {
  id: string;
  /** Must be global. */
  re: RegExp;
  /** Redact only this capture group (keeps e.g. the variable name visible). */
  group?: number;
  validate?: (value: string) => boolean;
}

export function shannonEntropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

const looksRandom = (v: string) => shannonEntropy(v) >= 3.5 && /[0-9]/.test(v) && /[A-Za-z]/.test(v) && !/^[\/.]/.test(v);

export const DEFAULT_SECRET_PATTERNS: SecretPattern[] = [
  { id: 'private-key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g },
  { id: 'aws-access-key-id', re: /\b(?:AKIA|ASIA|ABIA|ACCA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|APKA)[A-Z0-9]{16}\b/g },
  { id: 'aws-secret-access-key', re: /\baws_?secret_?(?:access_?)?key\b["']?\s*[:=]\s*["']?([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi, group: 1 },
  { id: 'github-token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,255}\b/g },
  { id: 'github-pat', re: /\bgithub_pat_[A-Za-z0-9_]{22,255}\b/g },
  { id: 'anthropic-api-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: 'openai-api-key', re: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g },
  { id: 'stripe-key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
  { id: 'slack-token', re: /\bxox[abposre]-[A-Za-z0-9-]{10,}/g },
  { id: 'slack-webhook', re: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_/-]+/g },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: 'huggingface-token', re: /\bhf_[A-Za-z0-9]{30,}\b/g },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  // `scheme://[user]:password@host`: the password runs to the LAST `@` of the authority (passwords
  // contain `@`), and the user is optional (`redis://:pass@cache`).
  { id: 'url-credentials', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#@:]*:([^\s/?#]{3,})@/gi, group: 1 },
  { id: 'bearer-token', re: /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/g, group: 1 },
  {
    id: 'generic-secret',
    // The value class includes the punctuation generated passwords use (& ! # $ % @): with only
    // base64-ish characters, one `&` early in a password cut the match below 16 and nothing was
    // redacted. Parentheses stay out so code (`token = getToken(x1)`) is not eaten.
    re: /\b[A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|pwd|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential|auth)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["']?([A-Za-z0-9/+_.~=&!#$%@-]{16,})/gi,
    group: 1,
    validate: looksRandom,
  },
];

/** Env var names whose values are redacted verbatim wherever they appear. */
export const SECRET_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/i;
/** Broader name pattern used when scrubbing subprocess environments. */
export const SCRUB_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|AUTH|COOKIE|SESSION|DSN|CONN(ECTION)?_?STR/i;

export interface RedactOptions {
  /** Exact values to redact (e.g. from envSecretValues()). */
  values?: Array<string | { name: string; value: string }>;
  patterns?: SecretPattern[];
  /** Ignore exact values shorter than this. Default 8. */
  minValueLength?: number;
}

export interface RedactionFinding {
  id: string;
  count: number;
}

/** Collect `{name, value}` for env vars whose name looks secret. `names` restricts to specific variables. */
export function envSecretValues(env: Record<string, string | undefined> = process.env, opts: { names?: string[]; namePattern?: RegExp; minLength?: number } = {}): Array<{ name: string; value: string }> {
  const min = opts.minLength ?? 8;
  const pattern = opts.namePattern ?? SECRET_ENV_NAME;
  return Object.entries(env)
    .filter(([k, v]) => typeof v === 'string' && v.length >= min && (opts.names ? opts.names.includes(k) : pattern.test(k)))
    .map(([name, value]) => ({ name, value: value! }));
}

function applyPattern(text: string, p: SecretPattern, hit: (id: string) => void): string {
  const flags = p.re.flags.includes('d') ? p.re.flags : p.re.flags + 'd';
  const re = new RegExp(p.re.source, flags.includes('g') ? flags : flags + 'g');
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    const span = m.indices?.[p.group ?? 0];
    if (!span) continue;
    const [s, e] = span;
    if (s < last || e === s) continue;
    const value = text.slice(s, e);
    if (value.startsWith('[REDACTED:') || (p.validate && !p.validate(value))) continue;
    out += text.slice(last, s) + `[REDACTED:${p.id}]`;
    last = e;
    hit(p.id);
  }
  return last === 0 ? text : out + text.slice(last);
}

export function redactSecrets(text: string, opts: RedactOptions = {}): { text: string; findings: RedactionFinding[] } {
  const counts = new Map<string, number>();
  const hit = (id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);
  let out = text;
  const min = opts.minValueLength ?? 8;
  const values = (opts.values ?? [])
    .map((v, i) => (typeof v === 'string' ? { name: `value${i + 1}`, value: v } : v))
    .filter((v) => v.value.length >= min)
    .sort((a, b) => b.value.length - a.value.length);
  for (const { name, value } of values) {
    if (!out.includes(value)) continue;
    const parts = out.split(value);
    out = parts.join(`[REDACTED:env:${name}]`);
    for (let i = 1; i < parts.length; i++) hit(`env:${name}`);
  }
  for (const p of opts.patterns ?? DEFAULT_SECRET_PATTERNS) out = applyPattern(out, p, hit);
  return { text: out, findings: [...counts].map(([id, count]) => ({ id, count })) };
}

export function redactString(text: string, opts: RedactOptions = {}): string {
  return redactSecrets(text, opts).text;
}

export function detectSecrets(text: string, opts: RedactOptions = {}): RedactionFinding[] {
  return redactSecrets(text, opts).findings;
}

export interface SecretRedactorOptions {
  /** Where to redact. Default ['tool.result', 'model.response']. */
  scope?: Array<'tool.result' | 'model.response'>;
  /** Env vars whose exact values are redacted: names (read from process.env) or an env record filtered by `envNamePattern`. */
  envVars?: string[] | Record<string, string | undefined>;
  envNamePattern?: RegExp;
  /** Extra exact values to redact. */
  secretValues?: string[];
  /** Replace the default pattern list. */
  patterns?: SecretPattern[];
  /** Added to the default (or given) pattern list. */
  extraPatterns?: SecretPattern[];
  minValueLength?: number;
  priority?: number;
}

export function secretRedactor(opts: SecretRedactorOptions = {}): HarnessPlugin {
  const scope = new Set(opts.scope ?? ['tool.result', 'model.response']);
  const envValues = Array.isArray(opts.envVars)
    ? envSecretValues(process.env, { names: opts.envVars, minLength: opts.minValueLength })
    : opts.envVars
      ? envSecretValues(opts.envVars, { namePattern: opts.envNamePattern, minLength: opts.minValueLength })
      : [];
  const redactOpts: RedactOptions = {
    values: [...envValues, ...(opts.secretValues ?? [])],
    patterns: [...(opts.patterns ?? DEFAULT_SECRET_PATTERNS), ...(opts.extraPatterns ?? [])],
    minValueLength: opts.minValueLength,
  };
  const hooks: HookRegistration<any>[] = [];
  if (scope.has('tool.result')) {
    hooks.push(
      hook(
        'tool.result',
        ({ payload, session }) => {
        const r = payload.result;
        const findings: RedactionFinding[] = [];
        const red = (t: string) => {
          const x = redactSecrets(t, redactOpts);
          findings.push(...x.findings);
          return x.text;
        };
        const content: ToolResult['content'] = typeof r.content === 'string' ? red(r.content) : r.content.map((p) => (p.type === 'text' ? { ...p, text: red(p.text) } : p));
        if (!findings.length) return;
        emitCustom(session, 'guardrails.secrets-redacted', { where: 'tool.result', callId: payload.call.id, tool: payload.call.name, findings });
        return { updatedResult: { ...r, content, meta: { ...r.meta, redactedSecrets: findings } } };
        },
        { name: 'secret-redactor:tool-result', tier: 'transform', priority: opts.priority ?? 750 },
      ),
    );
  }
  if (scope.has('model.response')) {
    hooks.push(
      hook(
        'model.response',
        ({ payload, session }) => {
        const findings: RedactionFinding[] = [];
        const content = payload.response.content.map((p) => {
          if (p.type !== 'text') return p;
          const x = redactSecrets(p.text, redactOpts);
          findings.push(...x.findings);
          return x.findings.length ? { ...p, text: x.text } : p;
        });
        if (!findings.length) return;
        emitCustom(session, 'guardrails.secrets-redacted', { where: 'model.response', purpose: payload.purpose, findings });
        const updatedResponse: ModelResponse = { ...payload.response, content };
        return { updatedResponse };
        },
        { name: 'secret-redactor:model-response', tier: 'transform', priority: opts.priority ?? 750 },
      ),
    );
  }
  return { name: 'secret-redactor', hooks };
}

const ENV_KEEP = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|TERM|TMPDIR|TMP|TEMP|PWD|OLDPWD|TZ|LC_[A-Z_]+|COLORTERM|EDITOR|PAGER|NODE_ENV|CI|XDG_[A-Z_]+_(HOME|DIRS|DIR))$/;
const ENV_DROP_EXACT = new Set(['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'NPM_TOKEN', 'DATABASE_URL', 'REDIS_URL', 'OTEL_EXPORTER_OTLP_HEADERS', 'SSH_AUTH_SOCK', 'GOOGLE_APPLICATION_CREDENTIALS', 'KUBECONFIG', 'VAULT_TOKEN']);

/**
 * Copy of `env` without secret-looking variables, for spawned commands (hooks,
 * verifiers, tool subprocesses). Removes known credential names, names matching
 * SCRUB_ENV_NAME, and values that match a secret pattern or embed URL credentials.
 */
export function subprocessEnvScrub(env: Record<string, string | undefined> = process.env, opts: { keep?: string[]; namePattern?: RegExp } = {}): Record<string, string> {
  const keep = new Set(opts.keep ?? []);
  const pattern = opts.namePattern ?? SCRUB_ENV_NAME;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== 'string') continue;
    if (!keep.has(k) && !ENV_KEEP.test(k)) {
      if (ENV_DROP_EXACT.has(k) || pattern.test(k)) continue;
      if (detectSecrets(v).length) continue;
    }
    out[k] = v;
  }
  return out;
}
