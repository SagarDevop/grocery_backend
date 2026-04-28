const Queue = require('bull');
const logger = require('../utils/logger');

/**
 * Queue Service
 * Uses Bull + Redis for background job processing.
 * Wrapped in try-catch so that Redis failures don't crash the server.
 */

let emailQueue;
let reportQueue;

try {
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

  // 1. Email Queue
  emailQueue = new Queue('email-notifications', redisUrl, {
    defaultJobOptions: {
      removeOnComplete: 100,  // Keep last 100 completed jobs
      removeOnFail: 50,       // Keep last 50 failed jobs
      attempts: 3,            // Retry failed jobs 3 times
      backoff: {
        type: 'exponential',
        delay: 2000
      }
    }
  });

  emailQueue.on('error', (err) => {
    // Only log once if it's a persistent connection issue to avoid log spam
    if (err.code !== 'ECONNRESET' && err.code !== 'ECONNREFUSED' && err.code !== 'ENOTFOUND' && err.message) {
      logger.error(`Email Queue Error: ${err.message}`);
    } else if (!err.message) {
      logger.error('Email Queue encountered an unknown error');
    }
  });

  // 2. Report Queue
  reportQueue = new Queue('reports', redisUrl, {
    defaultJobOptions: {
      removeOnComplete: 50,
      removeOnFail: 20,
      attempts: 2,
    }
  });

  reportQueue.on('error', (err) => {
    if (err.code !== 'ECONNRESET' && err.code !== 'ECONNREFUSED' && err.code !== 'ENOTFOUND' && err.message) {
      logger.error(`Report Queue Error: ${err.message}`);
    }
  });

  // Email Worker
  emailQueue.process(async (job) => {
    const { type, data } = job.data;
    logger.info(`Processing background task: ${type}`);
    
    // Lazy-load to avoid circular dependency
    const { sendOrderConfirmation, sendOrderStatusUpdate, sendAbandonedCartEmail } = require('./emailService');
    
    if (type === 'ORDER_CONFIRMATION') {
      await sendOrderConfirmation(data.email, data.order);
    } else if (type === 'STATUS_UPDATE') {
      await sendOrderStatusUpdate(data.email, data.orderId, data.status);
    } else if (type === 'ABANDONED_CART') {
      const User = require('../models/User');
      const Cart = require('../models/Cart');
      const cart = await Cart.findOne({ userId: data.userId }).lean();
      const user = await User.findById(data.userId).select('email name').lean();
      if (cart && cart.items.length > 0 && user) {
        await sendAbandonedCartEmail(user.email, user.name, cart.items);
      }
    } else {
      logger.warn(`Unknown job type: ${type}`);
    }
  });

  logger.info('✅ Queue service initialized');

} catch (err) {
  logger.warn(`⚠️ Queue service initialization failed (Redis may be down): ${err.message}`);
  
  // Create no-op queues so callers don't crash
  const noopQueue = {
    add: () => Promise.resolve(),
    removeJobs: () => Promise.resolve(),
    on: () => {},
    process: () => {},
  };
  emailQueue = emailQueue || noopQueue;
  reportQueue = reportQueue || noopQueue;
}

module.exports = {
  emailQueue,
  reportQueue
};
