const User = require('../models/User');
const Product = require('../models/Product');
const Order = require('../models/Order');
const Transaction = require('../models/Transaction');
const Cart = require('../models/Cart');
const mongoose = require('mongoose');
const { sendSellerEmail, sendAdminNotificationNewSeller } = require('../services/emailService');
const asyncHandler = require('../middleware/asyncHandler');

/**
 * Submit a request to become a seller
 */
exports.registerSeller = asyncHandler(async (req, res) => {
  const { name, phone, email, city, store, products } = req.body;

  if (!name || !phone || !email || !city || !store) {
    return res.status(400).json({ error: "Missing required fields" });
  }

  const user = await User.findOne({ email: email.toLowerCase().trim() });
  if (!user) {
    return res.status(404).json({ error: "User not found. Please sign up first." });
  }

  user.storeName = store;
  user.storeCity = city;
  user.storeDescription = products;
  user.phone = phone;
  user.sellerStatus = 'PENDING';
  await user.save();

  res.status(200).json({ 
    message: "Registration successful. Admin will review soon.",
    user_id: user._id.toString()
  });
});

/**
 * Handle notification for a new seller request
 */
exports.notifyAdminNewSeller = asyncHandler(async (req, res) => {
  await sendAdminNotificationNewSeller(req.body);
  res.status(200).json({ message: "Admin notified" });
});

/**
 * Get all pending seller requests (Admin only)
 */
exports.getPendingSellers = asyncHandler(async (req, res) => {
  const pending = await User.find({ sellerStatus: 'PENDING' })
    .select('name email phone storeName storeCity storeDescription sellerStatus createdAt')
    .lean();
  res.status(200).json(pending);
});

/**
 * Approve a seller (Admin only)
 */
exports.approveSeller = asyncHandler(async (req, res) => {
  const { seller_id } = req.params;

  if (!mongoose.Types.ObjectId.isValid(seller_id)) {
    return res.status(400).json({ error: "Invalid seller ID format" });
  }

  const user = await User.findById(seller_id);
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  user.role = 'seller';
  user.sellerStatus = 'ACTIVE';
  user.sellerApprovedAt = Date.now();
  await user.save();

  // Send email notification (non-blocking)
  sendSellerEmail(user.email, "approved", user.name).catch(() => {});

  res.status(200).json({ message: "Seller approved", seller_id: user._id.toString() });
});

/**
 * Reject a seller request (Admin only)
 */
exports.rejectSeller = asyncHandler(async (req, res) => {
  const { seller_id } = req.params;

  if (!mongoose.Types.ObjectId.isValid(seller_id)) {
    return res.status(400).json({ error: "Invalid seller ID format" });
  }

  const user = await User.findById(seller_id);
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  user.sellerStatus = 'REJECTED';
  await user.save();

  sendSellerEmail(user.email, "rejected", user.name).catch(() => {});

  res.status(200).json({ message: "Seller rejected" });
});


/**
 * Get current authenticated user/seller profile
 */
exports.getProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id)
    .select('name email role is_admin profileImage phone storeName storeCity storeDescription sellerStatus sellerRating')
    .lean();

  if (!user) {
    return res.status(404).json({ error: "Profile not found" });
  }

  // Fetch associated cart
  const userCart = await Cart.findOne({ userId: req.user._id })
    .populate('items.productId')
    .lean();
  
  user.cart = userCart ? userCart.items : [];

  res.status(200).json(user);
});

/**
 * Seller Dashboard Summary
 */
exports.getSellerSummary = asyncHandler(async (req, res) => {
  const sellerId = new mongoose.Types.ObjectId(req.user._id);

  // Run all queries in parallel
  const [totalProducts, earningsResult, ordersCount, pendingOrdersCount, salesTrend] = await Promise.all([
    Product.countDocuments({ seller_id: sellerId }),
    Transaction.aggregate([
      { $match: { seller_id: sellerId, type: 'SALE', status: 'COMPLETED' } },
      { $group: { _id: null, total: { $sum: "$net_amount" } } }
    ]),
    Order.countDocuments({ "items.seller_id": sellerId }),
    Order.countDocuments({ 
      "items.seller_id": sellerId,
      status: { $in: ['PLACED', 'PROCESSING'] }
    }),
    (() => {
      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
      return Transaction.aggregate([
        { 
          $match: { 
            seller_id: sellerId, 
            createdAt: { $gte: sevenDaysAgo },
            type: 'SALE',
            status: 'COMPLETED'
          } 
        },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
            sales: { $sum: "$net_amount" }
          }
        },
        { $sort: { "_id": 1 } }
      ]);
    })()
  ]);

  const earnings = earningsResult[0]?.total || 0;

  const formattedTrend = salesTrend.map(item => ({
    name: item._id.split('-').slice(2).join('/'),
    sales: item.sales
  }));

  const defaultTrend = [
    { name: 'Mon', sales: 0 }, { name: 'Tue', sales: 0 },
    { name: 'Wed', sales: 0 }, { name: 'Thu', sales: 0 },
    { name: 'Fri', sales: 0 }, { name: 'Sat', sales: 0 },
    { name: 'Sun', sales: 0 }
  ];

  res.status(200).json({
    totalProducts,
    orders: ordersCount,
    earnings,
    pendingOrders: pendingOrdersCount,
    notifications: [
      `You have ${totalProducts} active products in catalog.`,
      `Lifetime earnings reached ₹${earnings.toLocaleString()}.`,
      `${ordersCount} total orders processed by your store.`
    ],
    salesTrend: formattedTrend.length > 0 ? formattedTrend : defaultTrend
  });
});

/**
 * Get all products for a specific seller
 */
exports.getSellerProducts = asyncHandler(async (req, res) => {
  const sellerId = req.params.seller_id || req.user._id;
  const products = await Product.find({ seller_id: sellerId })
    .sort({ createdAt: -1 })
    .lean();
  res.status(200).json(products);
});

/**
 * Get all orders containing products from a specific seller
 */
exports.getSellerOrders = asyncHandler(async (req, res) => {
  const sellerId = req.params.seller_id || req.user._id;
  
  const orders = await Order.find({ "items.seller_id": sellerId })
    .populate('user_id', 'name email')
    .sort({ createdAt: -1 })
    .lean();

  res.status(200).json(orders);
});

/**
 * Get all active/verified sellers (Admin/Support only)
 */
exports.getSellers = asyncHandler(async (req, res) => {
  const sellers = await User.find({ role: 'seller', sellerStatus: 'ACTIVE' })
    .select('name email storeName storeCity sellerRating sellerStatus createdAt')
    .sort({ createdAt: -1 })
    .lean();
  res.status(200).json(sellers);
});

/**
 * Get seller profile by email
 */
exports.getCurrentSeller = asyncHandler(async (req, res) => {
  const { email } = req.params;
  const seller = await User.findOne({ email: email.toLowerCase().trim(), role: 'seller' })
    .select('-password')
    .lean();
  if (!seller) {
    return res.status(404).json({ error: "Seller not found" });
  }
  res.status(200).json(seller);
});
