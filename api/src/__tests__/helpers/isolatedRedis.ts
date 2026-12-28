const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * Require an explicitly selected, isolated local Redis listener for destructive
 * BullMQ integration tests. The returned logical DB is owned by the suite.
 */
export function resolveIsolatedRedisUrl(
  database: 14 | 15,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = env.P1_ISOLATED_REDIS_URL?.trim();
  if (!raw) {
    throw new Error('P1_ISOLATED_REDIS_URL is required for the opt-in Redis integration suite.');
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('P1_ISOLATED_REDIS_URL must be a valid Redis URL.');
  }

  if (url.protocol !== 'redis:') {
    throw new Error('P1_ISOLATED_REDIS_URL must use the redis:// protocol.');
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error('P1_ISOLATED_REDIS_URL must target a loopback host.');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('P1_ISOLATED_REDIS_URL must not include credentials or extra connection options.');
  }

  const port = Number(url.port);
  if (!url.port || !Number.isInteger(port) || port < 1024 || port > 65535 || port === 6379) {
    throw new Error('P1_ISOLATED_REDIS_URL must use an explicit, isolated non-default port.');
  }
  if (!['', '/', '/0'].includes(url.pathname)) {
    throw new Error('P1_ISOLATED_REDIS_URL must identify only the isolated Redis server, not a logical DB.');
  }

  return `redis://${url.hostname}:${port}/${database}`;
}
