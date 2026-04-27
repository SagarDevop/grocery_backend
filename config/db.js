const mongoose = require('mongoose');
const logger = require('../utils/logger');

/**
 * Connects to MongoDB with production-grade settings.
 * - Connection pooling (maxPoolSize)
 * - Auto-retry with exponential backoff
 * - Server selection timeout for faster failover
 * - Heartbeat monitoring for replica sets
 */
const connectDB = async (retries = 5) => {
  const options = {
    maxPoolSize: 10,              // Max concurrent connections
    minPoolSize: 2,               // Keep minimum alive for warm starts
    serverSelectionTimeoutMS: 5000, // Fail fast if no server available
    socketTimeoutMS: 45000,       // Close sockets after 45s inactivity
    heartbeatFrequencyMS: 10000,  // Check server health every 10s
    retryWrites: true,
    retryReads: true,
  };

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const conn = await mongoose.connect(process.env.MONGO_URI, options);
      console.log(`✅ MongoDB Connected: ${conn.connection.host}`);

      // Monitor connection events
      mongoose.connection.on('error', (err) => {
        logger.error('MongoDB runtime error:', err);
      });

      mongoose.connection.on('disconnected', () => {
        logger.warn('MongoDB disconnected. Attempting reconnect...');
      });

      return; // Success — exit the retry loop
    } catch (error) {
      logger.error(`❌ MongoDB connection attempt ${attempt}/${retries} failed: ${error.message}`);
      
      if (attempt === retries) {
        logger.error('❌ All MongoDB connection attempts exhausted. Exiting.');
        process.exit(1);
      }

      // Exponential backoff: 1s, 2s, 4s, 8s, 16s
      const delay = Math.pow(2, attempt) * 1000;
      console.log(`⏳ Retrying in ${delay / 1000}s...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
};

module.exports = connectDB;
