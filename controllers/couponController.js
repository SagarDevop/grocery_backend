const Coupon = require('../models/Coupon');
const asyncHandler = require('../middleware/asyncHandler');

/**
 * Validate Coupon
 * POST /api/coupons/validate
 */
exports.validateCoupon = asyncHandler(async (req, res) => {
  const { code, orderAmount } = req.body;
  
  if (!code) {
    return res.status(400).json({ error: "Coupon code is required" });
  }

  const userId = req.user ? req.user._id : null;

  const coupon = await Coupon.findOne({ code: code.toUpperCase(), isActive: true }).lean();

  if (!coupon) {
    return res.status(404).json({ error: "Invalid coupon code" });
  }

  // Check expiry
  if (new Date() > coupon.expiryDate) {
    return res.status(400).json({ error: "Coupon has expired" });
  }

  // Check min order amount
  if (orderAmount < coupon.minOrderAmount) {
    return res.status(400).json({ error: `Minimum order amount for this coupon is ₹${coupon.minOrderAmount}` });
  }

  // Check usage limit
  if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) {
    return res.status(400).json({ error: "Coupon usage limit reached" });
  }

  // Check per-user limit (one time per user)
  if (userId && coupon.usersUsed.some(u => u.toString() === userId.toString())) {
    return res.status(400).json({ error: "You have already used this coupon" });
  }

  // Calculate discount
  let discountAmount = 0;
  if (coupon.type === 'PERCENT') {
    discountAmount = (orderAmount * coupon.value) / 100;
  } else {
    discountAmount = coupon.value;
  }

  // Ensure discount doesn't exceed order amount
  discountAmount = Math.min(discountAmount, orderAmount);

  res.status(200).json({
    message: "Coupon applied successfully",
    discountAmount,
    couponCode: coupon.code,
    type: coupon.type,
    value: coupon.value
  });
});

/**
 * Create Coupon (Admin Only)
 */
exports.createCoupon = asyncHandler(async (req, res) => {
  const { code, type, value, minOrderAmount, expiryDate, usageLimit } = req.body;
  
  if (!code || !type || value === undefined || !expiryDate) {
    return res.status(400).json({ error: "code, type, value, and expiryDate are required" });
  }

  const coupon = await Coupon.create(req.body);
  res.status(201).json(coupon);
});

/**
 * Get All Active Coupons
 */
exports.getActiveCoupons = asyncHandler(async (req, res) => {
  const coupons = await Coupon.find({ isActive: true, expiryDate: { $gt: new Date() } })
    .select('code type value minOrderAmount expiryDate')
    .lean();
  res.status(200).json(coupons);
});
