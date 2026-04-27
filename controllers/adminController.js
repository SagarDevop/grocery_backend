const mongoose = require('mongoose');
const User = require('../models/User');
const Product = require('../models/Product');
const Order = require('../models/Order');
const Transaction = require('../models/Transaction');
const asyncHandler = require('../middleware/asyncHandler');

/**
 * Get aggregated stats for the Admin Dashboard
 */
exports.getDashboardStats = asyncHandler(async (req, res) => {
  const [totalUsers, totalSellers, totalProducts, pendingRequests, totalOrders, financialSummary, salesTrend] = await Promise.all([
    User.countDocuments(),
    User.countDocuments({ role: 'seller' }),
    Product.countDocuments(),
    User.countDocuments({ sellerStatus: 'PENDING' }),
    Order.countDocuments(),
    Transaction.aggregate([
      {
        $group: {
          _id: null,
          gmv: { $sum: "$gross_amount" },
          commission: { $sum: "$commission_amount" }
        }
      }
    ]),
    (() => {
      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
      return Transaction.aggregate([
        { $match: { createdAt: { $gte: sevenDaysAgo }, type: 'SALE' } },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
            gmv: { $sum: "$gross_amount" },
            commission: { $sum: "$commission_amount" }
          }
        },
        { $sort: { "_id": 1 } }
      ]);
    })()
  ]);

  const platformGMV = financialSummary[0]?.gmv || 0;
  const platformComm = financialSummary[0]?.commission || 0;

  const salesData = salesTrend.map(item => ({
    name: item._id.split('-').slice(1).join('/'),
    gmv: item.gmv,
    commission: item.commission
  }));

  const defaultSalesData = [
    { name: 'Mon', gmv: 0, commission: 0 }, { name: 'Tue', gmv: 0, commission: 0 },
    { name: 'Wed', gmv: 0, commission: 0 }, { name: 'Thu', gmv: 0, commission: 0 },
    { name: 'Fri', gmv: 0, commission: 0 }, { name: 'Sat', gmv: 0, commission: 0 },
    { name: 'Sun', gmv: 0, commission: 0 },
  ];

  res.status(200).json({
    stats: [
      { id: 1, label: 'Platform GMV', value: `₹${platformGMV.toLocaleString()}`, trend: 0, type: 'currency' },
      { id: 2, label: 'Commission (10%)', value: `₹${platformComm.toLocaleString()}`, trend: 0, type: 'currency' },
      { id: 3, label: 'Vendor Network', value: totalSellers.toString(), trend: 0, type: 'number' },
      { id: 4, label: 'Pending Approvals', value: pendingRequests.toString(), trend: 0, type: 'number' },
    ],
    salesData: salesData.length > 0 ? salesData : defaultSalesData,
    totalProducts,
    systemHealth: {
      status: 'operational',
      uptime: `${Math.floor(process.uptime() / 3600)}h ${Math.floor((process.uptime() % 3600) / 60)}m`,
      dbState: ['disconnected', 'connected', 'connecting', 'disconnecting'][mongoose.connection.readyState]
    }
  });
});

/**
 * Get recent platform activity
 */
exports.getDashboardActivity = asyncHandler(async (req, res) => {
  const [recentUsers, recentProducts] = await Promise.all([
    User.find().select('name createdAt').sort({ createdAt: -1 }).limit(5).lean(),
    Product.find().select('name createdAt').sort({ createdAt: -1 }).limit(3).lean()
  ]);

  const activity = [
    ...recentUsers.map(u => ({
      id: u._id,
      type: 'USER_SIGNUP',
      message: `New user joined: ${u.name}`,
      time: u.createdAt,
    })),
    ...recentProducts.map(p => ({
      id: p._id,
      type: 'PRODUCT_ADDED',
      message: `New product added: ${p.name}`,
      time: p.createdAt,
    }))
  ].sort((a, b) => b.time - a.time).slice(0, 8);

  res.status(200).json(activity);
});

/**
 * List all active/verified sellers
 */
exports.getSellers = asyncHandler(async (req, res) => {
  const sellers = await User.find({ role: 'seller' })
    .select('-password')
    .sort({ createdAt: -1 })
    .lean();
  res.status(200).json(sellers);
});

/**
 * List all pending sellers
 */
exports.getPendingSellers = asyncHandler(async (req, res) => {
  const pending = await User.find({ sellerStatus: 'PENDING' })
    .select('-password')
    .lean();
  res.status(200).json(pending);
});

/**
 * Approve a pending seller
 */
exports.approveSeller = asyncHandler(async (req, res) => {
  const sellerId = req.params.id;
  
  if (!mongoose.Types.ObjectId.isValid(sellerId)) {
    return res.status(400).json({ error: "Invalid seller ID format" });
  }

  const user = await User.findById(sellerId);
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  user.role = 'seller';
  user.sellerStatus = 'ACTIVE';
  user.sellerApprovedAt = Date.now();
  await user.save();

  res.status(200).json({ message: "Seller approved successfully", id: sellerId });
});

/**
 * Reject a pending seller
 */
exports.rejectSeller = asyncHandler(async (req, res) => {
  const sellerId = req.params.id;
  
  if (!mongoose.Types.ObjectId.isValid(sellerId)) {
    return res.status(400).json({ error: "Invalid seller ID format" });
  }

  const user = await User.findById(sellerId);
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }

  user.sellerStatus = 'REJECTED';
  await user.save();

  res.status(200).json({ message: "Seller rejected", id: sellerId });
});

/**
 * List all users with pagination
 */
exports.getUsers = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, parseInt(req.query.limit) || 50);
  const skip = (page - 1) * limit;

  const [users, total] = await Promise.all([
    User.find().select('-password').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    User.countDocuments()
  ]);

  res.status(200).json({
    users,
    pagination: { total, page, pages: Math.ceil(total / limit) }
  });
});

/**
 * List all orders platform-wide with pagination
 */
exports.getAllOrders = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, parseInt(req.query.limit) || 50);
  const skip = (page - 1) * limit;

  const [orders, total] = await Promise.all([
    Order.find()
      .populate('user_id', 'name email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments()
  ]);

  res.status(200).json({
    orders,
    pagination: { total, page, pages: Math.ceil(total / limit) }
  });
});

/**
 * Fetch all platform security/audit logs
 */
exports.getActivityLogs = asyncHandler(async (req, res) => {
  const AuditLog = require('../models/AuditLog');
  const logs = await AuditLog.find()
    .populate('admin_id', 'name email')
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  res.status(200).json(logs);
});

/**
 * Update user role/admin status
 */
exports.updateUser = asyncHandler(async (req, res) => {
  const { id } = req.params;
  
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid user ID format" });
  }

  const { is_admin, role } = req.body;
  
  const user = await User.findByIdAndUpdate(
    id, 
    { is_admin, role }, 
    { new: true, runValidators: true }
  ).select('-password');
  
  if (!user) return res.status(404).json({ error: "User not found" });

  res.status(200).json({ message: "User updated", user });
});
