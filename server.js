require('dotenv').config();

// ─── Environment Validation ────────────────────────────────────
// Clean JWT secret once at startup (remove accidental quotes/whitespace)
if (process.env.JWT_SECRET) {
  process.env.JWT_SECRET = process.env.JWT_SECRET.replace(/['"]+/g, '').trim();
} else {
  console.error('❌ CRITICAL: JWT_SECRET is not defined in .env — authentication will fail');
  process.exit(1);
}

const dns = require('dns');
// Force Node to use Google Public DNS to resolve MongoDB SRV records
dns.setServers(['8.8.8.8', '8.8.4.4']);

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const logger = require('./utils/logger');
const connectDB = require('./config/db');

// Import Routes
const authRoutes = require('./routes/authRoutes');
const productRoutes = require('./routes/productRoutes');
const cartRoutes = require('./routes/cartRoutes');
const sellerRoutes = require('./routes/sellerRoutes');
const adminRoutes = require('./routes/adminRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const reportRoutes = require('./routes/reportRoutes');
const userRoutes = require('./routes/userRoutes');
const orderRoutes = require('./routes/orderRoutes');
const wishlistRoutes = require('./routes/wishlistRoutes');
const reviewRoutes = require('./routes/reviewRoutes');
const sellerController = require('./controllers/sellerController');
const { protect } = require('./middleware/authMiddleware');

// Import Models for Admin auto-creation
const User = require('./models/User');

const app = express();

// Enable trust proxy for cloud deployments (Render, Heroku, etc.)
// This ensures that express-rate-limit uses the real user's IP address.
app.set('trust proxy', 1);

// ─── 1. CORS & Security ───────────────────────────────────────
const allowedOrigins = [
  'https://grocomart.netlify.app',
  'https://grocery-grocery.vercel.app',
  'https://front-grocery.vercel.app',
  'https://grocery-store-1-sgws.onrender.com',
  'http://localhost:5173',
  'http://localhost:5174'
];

app.use(cors({
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);
    if (!process.env.NODE_ENV || process.env.NODE_ENV === 'development' || allowedOrigins.indexOf(origin) !== -1) {
      return callback(null, true);
    } else {
      logger.warn(`CORS blocked: ${origin}`);
      return callback(new Error('CORS not allowed'), false);
    }
  },
  credentials: true
}));

app.use(helmet({
  crossOriginOpenerPolicy: { policy: "unsafe-none" },
  crossOriginResourcePolicy: { policy: "cross-origin" }, // Required for image loading from CDN
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      imgSrc: ["'self'", "data:", "https://res.cloudinary.com"],
      connectSrc: ["'self'", "https://grocery-store-ue2n.onrender.com", ...allowedOrigins]
    }
  }
}));

app.use(compression()); // Gzip compression

// Dev logging — only request line, NOT body (morgan-body removed for security)
if (process.env.NODE_ENV !== 'production') {
  app.use(morgan('dev'));
} else {
  // Production: concise logging via winston stream
  app.use(morgan('combined', {
    stream: { write: (message) => logger.info(message.trim()) }
  }));
}

// ─── 2. Body Parsers (MUST be before rate limiters that read req.body) ──
app.use(express.json({ limit: '10kb' })); // Prevent payload flooding
app.use(express.urlencoded({ extended: true, limit: '10kb' }));
app.use(cookieParser());

// ─── 3. Rate Limiting ─────────────────────────────────────────
// Default rate limiter
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, 
  max: 1000,
  message: { error: "Too many requests, please try again later." }
});

// Key generator for IP + Email tracking (body is now parsed at this point)
const authKeyGenerator = (req) => {
  const email = req.body?.email || req.query?.email || "anonymous";
  return `${req.ip}-${email}`;
};

// Auth rate limit (Login) - 10 requests per 10 minutes
const authLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 10,
    keyGenerator: authKeyGenerator,
    validate: { default: false },
    message: { error: "Too many login attempts. Please wait 10 minutes." },
    standardHeaders: true,
    legacyHeaders: false,
});

// OTP rate limit (Verify, Reset, Forgot) - 5 requests per 10 minutes
const otpLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 5,
    keyGenerator: authKeyGenerator,
    validate: { default: false },
    message: { error: "Too many OTP attempts. Please wait 10 minutes." },
    standardHeaders: true,
    legacyHeaders: false,
});

app.use(limiter);

// Apply strict limits to sensitive auth endpoints
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/verify-otp', otpLimiter);
app.use('/api/auth/forgot-password', otpLimiter);
app.use('/api/auth/reset-password', otpLimiter);
app.use('/api/auth/signup', authLimiter);

// ─── 4. Database Connection ───────────────────────────────────
connectDB();

// ─── 5. Admin Auto-Creation ───────────────────────────────────
const ensureAdminExists = async () => {
    try {
        const adminEmail = process.env.ADMIN_EMAIL;
        const adminPassword = process.env.ADMIN_PASSWORD;
        
        if (!adminEmail) {
            logger.warn('ADMIN_EMAIL not set — skipping admin auto-creation');
            return;
        }

        let admin = await User.findOne({ email: adminEmail });

        if (!admin) {
            // Create new admin with hashed password
            const hashedPassword = adminPassword 
                ? await bcrypt.hash(adminPassword, 10) 
                : undefined;

            admin = await User.create({
                name: process.env.ADMIN_NAME || 'Admin',
                email: adminEmail,
                password: hashedPassword,
                is_admin: true,
                role: 'admin',
                sellerStatus: 'ACTIVE',
                is_verified: true,
            });
            console.log('🛠️ Admin account created successfully!');
        } else {
            // Upgrade existing user to admin
            admin.is_admin = true;
            admin.role = 'admin';
            admin.sellerStatus = 'ACTIVE';
            admin.is_verified = true;
            if (!admin.password && adminPassword) {
                admin.password = await bcrypt.hash(adminPassword, 10);
            }
            await admin.save();
            console.log(`✅ Admin permissions verified for: ${adminEmail}`);
        }
    } catch (error) {
        logger.error('❌ Error ensuring admin setup:', error);
    }
};
ensureAdminExists();

// ─── 6. Routes Integration ────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/coupons', require('./routes/couponRoutes'));
app.use('/api/cart', cartRoutes);
app.use('/api/seller', sellerRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/payments', paymentRoutes);   // Single mount point (removed duplicate)
app.use('/api/reports', reportRoutes);
app.use('/api/user', userRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/growth', require('./routes/growthRoutes'));
app.use('/api/wishlist', wishlistRoutes);
app.use('/api/reviews', reviewRoutes);

// Global Profile Route (Secure)
app.get('/api/profile/me', protect, sellerController.getProfile); 

// Base route
app.get('/', (req, res) => {
  res.json({ message: "Welcome to GreenCart API (Node.js)" });
});

// Health check endpoint for production monitoring
app.get('/health', (req, res) => {
  const mongoose = require('mongoose');
  res.status(200).json({ 
    status: mongoose.connection.readyState === 1 ? 'UP' : 'DEGRADED', 
    timestamp: new Date().toISOString(),
    uptime: Math.floor(process.uptime()),
    dbState: ['disconnected', 'connected', 'connecting', 'disconnecting'][mongoose.connection.readyState]
  });
});

// ─── 7. 404 Handler ───────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: `Route ${req.method} ${req.originalUrl} not found` });
});

// ─── 8. Global Error Handler (Production-Hardened) ────────────
app.use((err, req, res, next) => {
  const isProduction = process.env.NODE_ENV === 'production';
  
  // Log the full stack trace internally for debugging
  logger.error(`${req.method} ${req.originalUrl} — ${err.message}`, { stack: err.stack });

  // Handle specific error types
  if (err.name === 'ValidationError') {
    const messages = Object.values(err.errors).map(e => e.message).join(', ');
    return res.status(400).json({ error: 'Validation failed', message: messages });
  }

  if (err.name === 'CastError') {
    return res.status(400).json({ error: 'Invalid ID format', message: `Invalid ${err.path}: ${err.value}` });
  }

  if (err.code === 11000) {
    const field = Object.keys(err.keyValue).join(', ');
    return res.status(409).json({ error: 'Duplicate entry', message: `${field} already exists` });
  }

  if (err.message === 'CORS not allowed') {
    return res.status(403).json({ error: 'CORS policy violation' });
  }

  res.status(err.statusCode || 500).json({ 
    error: 'An internal server error occurred',
    message: isProduction ? 'Something went wrong on our end.' : err.message,
    stack: isProduction ? undefined : err.stack 
  });
});

// ─── 9. Start Server ──────────────────────────────────────────
const PORT = process.env.PORT || 5000;
const server = app.listen(PORT, () => {
  console.log(`🚀 Server running in ${process.env.NODE_ENV || 'development'} mode on port ${PORT}`);
});

// ─── 10. Graceful Shutdown ────────────────────────────────────
const shutdown = (signal) => {
  console.log(`\n🛑 Received ${signal}. Shutting down gracefully...`);
  server.close(() => {
    console.log('HTTP server closed.');
    const mongoose = require('mongoose');
    mongoose.connection.close().then(() => {
      console.log('MongoDB connection closed.');
      process.exit(0);
    }).catch((err) => {
      console.error('Error closing MongoDB:', err);
      process.exit(1);
    });
  });

  // Force shutdown after 10 seconds if it hasn't finished
  setTimeout(() => {
    console.error('Could not close connections in time, forcefully shutting down');
    process.exit(1);
  }, 10000);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Catch unhandled errors at the process level
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Promise Rejection:', reason);
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception:', error);
  shutdown('uncaughtException');
});
