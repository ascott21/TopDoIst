// Server settings, from Vercel's environment variables. See "Setup" in the
// README for what each one is.

const MIN_SECRET_LENGTH = 32

// Vercel lets you put a prefix on the names it adds for a connected database,
// so match by ending.
function findByEnding(env, endings) {
  for (const ending of endings) {
    const name = Object.keys(env).find((k) => (k === ending || k.endsWith(`_${ending}`)) && env[k])
    if (name) return env[name]
  }
  return ''
}

export function loadConfig(env = process.env) {
  const config = {
    clientId: (env.TODOIST_CLIENT_ID ?? '').trim(),
    clientSecret: (env.TODOIST_CLIENT_SECRET ?? '').trim(),
    appSecret: (env.APP_SECRET ?? '').trim(),
    allowedEmails: (env.ALLOWED_EMAILS ?? '')
      .split(/[,;\s]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
    redisUrl: findByEnding(env, ['KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL']),
    redisToken: findByEnding(env, ['KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN']),
    // Keeps test deployments from touching the live site's data, though both
    // use the same database.
    keyPrefix: `topdoist:${env.VERCEL_ENV || 'development'}:`,
    // Todoist only sends people back to addresses registered with it, and
    // every deployment also has a throwaway address of its own.
    publicHost:
      (env.VERCEL_ENV === 'production' && env.VERCEL_PROJECT_PRODUCTION_URL) ||
      (env.VERCEL_ENV === 'preview' && env.VERCEL_BRANCH_URL) ||
      '',
    // On a preview, Todoist sends you back by way of the live site, which
    // passes you on to the preview. So only the live site's callback has to
    // be registered with Todoist, not every branch's.
    returnHost:
      (env.VERCEL_ENV === 'preview' && env.VERCEL_BRANCH_URL && env.VERCEL_PROJECT_PRODUCTION_URL) || '',
  }
  const problems = []
  if (!config.clientId) problems.push('TODOIST_CLIENT_ID')
  if (!config.clientSecret) problems.push('TODOIST_CLIENT_SECRET')
  if (config.appSecret.length < MIN_SECRET_LENGTH) problems.push('APP_SECRET')
  if (config.allowedEmails.length === 0) problems.push('ALLOWED_EMAILS')
  if (!config.redisUrl || !config.redisToken) problems.push('DATABASE')
  return { ...config, problems }
}
