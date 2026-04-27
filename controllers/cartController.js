const Cart = require('../models/Cart');
const User = require('../models/User');
const asyncHandler = require('../middleware/asyncHandler');

// Lazy-load queue to prevent crash if Redis is down
let emailQueue;
try {
  emailQueue = require('../services/queueService').emailQueue;
} catch (err) {
  console.warn('⚠️ Queue service unavailable:', err.message);
}

/**
 * Fetch a user's cart
 */
exports.getUserCart = asyncHandler(async (req, res) => {
  const { email } = req.params;
  const user = await User.findOne({ email: email.toLowerCase().trim() }).select('_id').lean();
  if (!user) return res.status(404).json({ error: "User not found" });

  let cart = await Cart.findOne({ userId: user._id }).populate('items.productId');
  if (!cart) {
    cart = await Cart.create({ userId: user._id, items: [] });
  }

  res.status(200).json({ cart: cart.items });
});

/**
 * Update the current user's cart
 */
exports.updateUserCart = asyncHandler(async (req, res) => {
  const { cart } = req.body;
  const cartItems = cart || req.body.cartItems || [];
  
  if (!Array.isArray(cartItems)) {
    return res.status(400).json({ error: "Cart items must be an array" });
  }

  const mappedItems = cartItems.map(item => ({
    productId: item._id || item.productId,
    name: item.name,
    price: item.price,
    quantity: Math.max(1, item.quantity || 1),
    image: item.image || (item.images && item.images[0])
  }));

  // Upsert: create if not exists, update if exists (single DB call)
  await Cart.findOneAndUpdate(
    { userId: req.user._id },
    { $set: { items: mappedItems } },
    { upsert: true, new: true }
  );

  // 🛒 Schedule Abandoned Cart Recovery (non-blocking)
  if (emailQueue && mappedItems.length > 0) {
    try {
      await emailQueue.removeJobs(`abandoned-${req.user._id}`).catch(() => {});
      await emailQueue.add({
        type: 'ABANDONED_CART',
        data: { userId: req.user._id }
      }, { 
        jobId: `abandoned-${req.user._id}`,
        delay: 24 * 60 * 60 * 1000 // 24 Hours
      }).catch(() => {});
    } catch (queueError) {
      // Silently fail queue operations to prioritize user response
    }
  }

  res.status(200).json({ message: "Cart synced successfully" });
});
