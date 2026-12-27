// One small client for any OpenAI-compatible API. Tries Gemini, then Groq.
// A provider that is rate limited or failing is skipped for a while.
const config = require('./config');

const providers = [
  config.geminiKey && {
    name: 'gemini', key: config.geminiKey, model: config.geminiModel,
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
  },
  config.groqKey && {
    name: 'groq', key: config.groqKey, model: config.groqModel,
    url: 'https://api.groq.com/openai/v1/chat/completions',
    extra: config.groqModel.includes('gpt-oss') ? { reasoning_effort: 'low' } : {},
  },
].filter(Boolean);

const cooldownUntil = new Map();

// Returns the reply text, or null when no provider could answer. Callers always
// have a non-AI fallback, so this never throws.
async function complete(system, user, { timeoutMs = 6000 } = {}) {
  for (const p of providers) {
    if ((cooldownUntil.get(p.name) || 0) > Date.now()) continue;
    try {
      const res = await fetch(p.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${p.key}` },
        body: JSON.stringify({
          model: p.model,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          temperature: 0.4,
          max_tokens: 1200,
          ...p.extra,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        cooldownUntil.set(p.name, Date.now() + (res.status === 429 ? 60000 : 30000));
        console.warn(`llm ${p.name} returned ${res.status}`);
        continue;
      }
      const text = (await res.json()).choices?.[0]?.message?.content?.trim();
      if (text) return text;
    } catch (err) {
      cooldownUntil.set(p.name, Date.now() + 15000);
      console.warn(`llm ${p.name} failed: ${err.message}`);
    }
  }
  return null;
}

function parseJson(text) {
  if (!text) return null;
  const match = text.match(/[[{][\s\S]*[\]}]/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}

module.exports = { complete, parseJson, enabled: () => providers.length > 0 };
