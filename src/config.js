/**
 * @fileoverview Runtime configuration loaded and validated from environment variables.
 * Never logs or exposes secret values such as GEMINI_API_KEY.
 */

const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
const DEFAULT_PORT = 3000;
const DEFAULT_RATE_LIMIT_PER_MIN = 10;

/**
 * Parse and validate an integer environment variable within inclusive bounds.
 * @param {string | undefined} raw
 * @param {number} fallback
 * @param {string} name
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function parseBoundedInt(raw, fallback, name, min, max) {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid configuration for ${name}: expected an integer.`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid configuration for ${name}: expected integer between ${min} and ${max}.`);
  }
  return parsed;
}

/**
 * Load and validate application configuration from the given environment map.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{
 *   geminiApiKey: string,
 *   hasApiKey: boolean,
 *   geminiModel: string,
 *   port: number,
 *   rateLimitPerMin: number,
 *   isVercel: boolean
 * }}
 */
export function loadConfig(env = process.env) {
  const geminiApiKey = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  const geminiModel =
    typeof env.GEMINI_MODEL === 'string' && env.GEMINI_MODEL.trim()
      ? env.GEMINI_MODEL.trim()
      : DEFAULT_GEMINI_MODEL;

  return {
    geminiApiKey,
    hasApiKey: geminiApiKey.length > 0,
    geminiModel,
    port: parseBoundedInt(env.PORT, DEFAULT_PORT, 'PORT', 1, 65535),
    rateLimitPerMin: parseBoundedInt(
      env.RATE_LIMIT_PER_MIN,
      DEFAULT_RATE_LIMIT_PER_MIN,
      'RATE_LIMIT_PER_MIN',
      1,
      1000
    ),
    isVercel: env.VERCEL === '1' || env.VERCEL === 'true',
  };
}
