/**
 * Async Handler Middleware
 * Wraps async route handlers to automatically catch errors
 * and forward them to Express error handling middleware.
 * 
 * Eliminates the need for try/catch in every controller function.
 * Usage: router.get('/', asyncHandler(myControllerFn))
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = asyncHandler;
