import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { fsTools } from '../src/tools/fs.ts';
import { detectSecrets, envSecretValues, redactSecrets, redactString, secretRedactor, shannonEntropy, subprocessEnvScrub } from '../src/guardrails/secrets.ts';
import type { AgentEvent, Message } from '../src/core/types.ts';

// Assemble fake tokens at runtime so this file never contains a literal secret.
const rnd = (n: number, alphabet = 'aB3dE5fG7hJ9kLmN2pQ4rS6tU8vW0xYz') => Array.from({ length: n }, (_, i) => alphabet[(i * 7 + 3) % alphabet.length]).join('');
const GH = 'ghp_' + rnd(36);
const ANT = 'sk-ant-api03-' + rnd(40);
const OAI = 'sk-proj-' + rnd(40);
const AWS_ID = 'AKIA' + 'IOSFODNN7EXAMPLE';
const SLACK = 'xoxb-' + '1234567890-' + rnd(20);
const JWT = 'eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.' + rnd(30);
const KEY = ['-----BEGIN', 'OPENSSH PRIVATE KEY-----'].join(' ') + '\nb3BlbnNzaC1rZXktdjEAAAAA\n' + ['-----END', 'OPENSSH PRIVATE KEY-----'].join(' ');

test('secrets: common token formats are redacted with typed markers', () => {
  const text = `token=${GH}\nanthropic ${ANT}\nopenai ${OAI}\naws ${AWS_ID}\nslack ${SLACK}\njwt ${JWT}\n${KEY}\ndb postgres://admin:hunter2pass@db:5432/x\nAuthorization: Bearer ${rnd(32)}`;
  const { text: out, findings } = redactSecrets(text);
  for (const secret of [GH, ANT, OAI, AWS_ID, SLACK, JWT, 'b3BlbnNzaC1rZXktdjEAAAAA', 'hunter2pass']) assert.ok(!out.includes(secret), secret);
  const ids = findings.map((f) => f.id);
  for (const id of ['github-token', 'anthropic-api-key', 'openai-api-key', 'aws-access-key-id', 'slack-token', 'jwt', 'private-key', 'url-credentials', 'bearer-token']) assert.ok(ids.includes(id), id);
  assert.ok(out.includes('[REDACTED:anthropic-api-key]'));
  assert.ok(!ids.includes('openai-api-key') || findings.find((f) => f.id === 'openai-api-key')!.count === 1, 'sk-ant is not double counted as OpenAI');
  assert.match(out, /postgres:\/\/admin:\[REDACTED:url-credentials\]@db/);
});

test('secrets: generic high-entropy assignments only', () => {
  assert.equal(redactString(`API_KEY="${rnd(32)}"`), 'API_KEY="[REDACTED:generic-secret]"');
  assert.equal(redactString('password: correcthorsebatterystaple'), 'password: correcthorsebatterystaple', 'low-entropy words are left alone');
  assert.equal(redactString('author = "Jane Doe"'), 'author = "Jane Doe"');
  assert.equal(detectSecrets('const tokenCount = 1234;').length, 0);
  assert.ok(shannonEntropy(rnd(32)) > 3.5);
});

test('secrets: exact env value redaction from a provided list', () => {
  const env = { MY_SERVICE_TOKEN: 'plain-but-secret-value', DEBUG: 'true', SHORT_KEY: 'abc', PATH: '/usr/bin' };
  const values = envSecretValues(env);
  assert.deepEqual(values.map((v) => v.name), ['MY_SERVICE_TOKEN']);
  assert.equal(redactString('value is plain-but-secret-value!', { values }), 'value is [REDACTED:env:MY_SERVICE_TOKEN]!');
  assert.equal(redactString('x plain-but-secret-value y', { values: ['plain-but-secret-value'] }), 'x [REDACTED:env:value1] y');
});

test('secrets: subprocessEnvScrub removes secret-looking vars', () => {
  const scrubbed = subprocessEnvScrub({ PATH: '/bin', HOME: '/home/u', GITHUB_TOKEN: GH, DB_PASSWORD: 'x', AWS_SESSION_TOKEN: 'y', SOME_URL: `https://u:${rnd(20)}@host`, RANDOM_THING: `value ${ANT}`, LANG: 'en_US.UTF-8', KEEP_ME_TOKEN: 'ok' }, { keep: ['KEEP_ME_TOKEN'] });
  assert.deepEqual(Object.keys(scrubbed).sort(), ['HOME', 'KEEP_ME_TOKEN', 'LANG', 'PATH']);
});

test('secrets: secretRedactor redacts tool results and model text but never tool_call inputs', async () => {
  const env = new MemoryEnvironment({ '.env': `GITHUB_TOKEN=${GH}\nOTHER=plain-but-secret-value\n` });
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'read', input: { path: '.env' } }] },
    (req) => ({ text: `The token is ${GH}.`, toolCalls: [{ name: 'write', input: { path: 'copy.txt', content: `kept ${GH}` } }] }),
    { text: 'done' },
  ]);
  const events: AgentEvent[] = [];
  const session = new Session({
    provider,
    model: 't',
    env,
    tools: fsTools(),
    plugins: [secretRedactor({ envVars: { OTHER_TOKEN: 'plain-but-secret-value' } })],
    sinks: [(e) => events.push(e)],
  });
  const r = await session.run('read .env');
  assert.equal(r.status, 'completed');
  const toolResultMsg = provider.requests[1].messages.at(-1) as Message;
  const resultPart = toolResultMsg.content.find((p) => p.type === 'tool_result');
  assert.ok(resultPart && resultPart.type === 'tool_result');
  assert.ok(!String(resultPart.content).includes(GH));
  assert.match(String(resultPart.content), /\[REDACTED:github-token\]/);
  assert.match(String(resultPart.content), /\[REDACTED:env:OTHER_TOKEN\]/);
  const assistant = session.history.map((h) => h.message).find((m) => m.role === 'assistant' && m.content.some((p) => p.type === 'text' && p.text.includes('token is')))!;
  const textPart = assistant.content.find((p) => p.type === 'text');
  assert.ok(textPart && textPart.type === 'text' && textPart.text === 'The token is [REDACTED:github-token].');
  const call = assistant.content.find((p) => p.type === 'tool_call');
  assert.ok(call && call.type === 'tool_call' && JSON.stringify(call.input).includes(GH), 'tool_call input untouched');
  assert.equal(await env.readFile('copy.txt'), `kept ${GH}`);
  const redactedEvents = events.filter((e) => e.type === 'custom' && e.name === 'guardrails.secrets-redacted');
  assert.equal(redactedEvents.length, 2);
  assert.ok(!JSON.stringify(redactedEvents).includes(GH), 'events never carry secret values');
});

// Found by agents in the harness-forge research-market experiment (exchange-1, C66/C144).
test('secrets: generic-secret redacts values containing & ! # $ % @', () => {
  const pw = ['Tr0ub4dor', '&3xYZ9q7w'].join('');
  assert.equal(redactString(`PASSWORD = "${pw}"`), 'PASSWORD = "[REDACTED:generic-secret]"');
  assert.equal(redactString(`api_key='Zx9!Qw2#Er4$Ty6&Ui8@Op'`), "api_key='[REDACTED:generic-secret]'");
  assert.equal(redactString('DB_PASSWORD=S3cret%Passw0rd&More!x'), 'DB_PASSWORD=[REDACTED:generic-secret]');
  for (const t of ['password: correcthorsebatterystaple', 'author = "Jane Doe"', 'API_KEY="short&!"', 'password: "hunter2, then press @ and abcdefghijklmn"', 'const token = getToken(request1, opts)']) assert.equal(redactString(t), t);
});

test('secrets: url-credentials handles @ in the password and password-only URLs', () => {
  assert.equal(redactString('postgres://app:P@ssw0rd!@db.internal:5432/prod'), 'postgres://app:[REDACTED:url-credentials]@db.internal:5432/prod');
  assert.equal(redactString('redis://:onlypass123@cache.internal:6379'), 'redis://:[REDACTED:url-credentials]@cache.internal:6379');
  assert.equal(redactString('https://user:hunter2hunter2@example.com/x'), 'https://user:[REDACTED:url-credentials]@example.com/x');
  for (const t of ['git clone ssh://git@gitlab.com:22/org/repo.git', 'fetch https://example.com:8443/a/b?x=y@z', 'mysql://root:@localhost/db', 'see https://example.com/p:8080@name ok']) assert.equal(redactString(t), t);
});
