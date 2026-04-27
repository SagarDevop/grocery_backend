const Product = require('../models/Product');
const User = require('../models/User');
const Order = require('../models/Order');
const asyncHandler = require('../middleware/asyncHandler');

/**
 * Get Personalized Recommendations
 * Returns Recently Viewed and Suggested Products based on user behavior.
 */
exports.getRecommendations = asyncHandler(async (req, res) => {
  const userId = req.user._id;
  const user = await User.findById(userId).populate({
    path: 'recently_viewed',
    select: 'name price images category stock'
  }).lean();

  if (!user) return res.status(404).json({ error: "User not found" });

  // 1. Get Recently Viewed
  const recentlyViewed = user.recently_viewed || [];

  // 2. Get Suggested (Products from categories user has viewed/bought)
  const viewedCategories = [...new Set(recentlyViewed.map(p => p?.category).filter(Boolean))];
  
  let suggested = [];
  if (viewedCategories.length > 0) {
    suggested = await Product.find({
      category: { $in: viewedCategories },
      _id: { $nin: recentlyViewed.map(p => p._id) }
    })
    .limit(8)
    .select('name price images category averageRating')
    .lean();
  }

  // Fallback if no specific suggestions: Get popular products
  if (suggested.length < 4) {
    const existingIds = [...recentlyViewed.map(p => p._id), ...suggested.map(p => p._id)];
    const popular = await Product.find({ _id: { $nin: existingIds } })
      .sort({ totalReviews: -1 })
      .limit(8 - suggested.length)
      .select('name price images category averageRating')
      .lean();
    suggested = [...suggested, ...popular];
  }

  res.status(200).json({ recentlyViewed, suggested });
});

/**
 * Get Quick Reorder Items
 * Fetches items from recent successful orders for one-click repurchase.
 */
exports.getQuickReorder = asyncHandler(async (req, res) => {
  const orders = await Order.find({ user_id: req.user._id, status: 'DELIVERED' })
    .sort({ createdAt: -1 })
    .limit(3)
    .select('items')
    .lean();

  const reorderItems = [];
  const seenProductIds = new Set();

  orders.forEach(order => {
    order.items.forEach(item => {
      const pid = item.product_id?.toString();
      if (pid && !seenProductIds.has(pid)) {
        reorderItems.push(item);
        seenProductIds.add(pid);
      }
    });
  });

  res.status(200).json(reorderItems.slice(0, 10));
});
