const Redis = require('ioredis');
const logger = require('./logger');

/**
 * Redis Connection Configuration
 * Uses Upstash or Local Redis depending on REDIS_URL.
 * Designed to be fully resilient — server runs fine without Redis.
 */
let redis;

try {
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  redis = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    connectTimeout: 5000,
    lazyConnect: true,
    enableReadyCheck: true,
    retryStrategy: (times) => {
      if (times > 10) {
        logger.warn('Redis: Max reconnection attempts reached. Stopping retries.');
        return null; // Stop retrying
      }
      return Math.min(times * 200, 5000);
    }
  });

  redis.connect().catch(() => {
    // Silent catch, let error event handle logging
  });

  let hasLoggedConnect = false;
  redis.on('connect', () => {
    if (!hasLoggedConnect) {
      logger.info('✅ Redis Connected');
      hasLoggedConnect = true;
    }
  });

  redis.on('ready', () => {
    // Silenced — 'connect' log is sufficient
  });

  redis.on('error', (err) => {
    if (err.code !== 'ECONNRESET' && err.code !== 'ECONNREFUSED' && err.code !== 'ENOTFOUND') {
      logger.error('Redis Error:', err.message);
    }
  });

  redis.on('close', () => {
    // Silenced — Upstash free tier cycles connections frequently
  });

} catch (err) {
  logger.error('Redis Init Error:', err.message);
  redis = null;
}

module.exports = redis;
