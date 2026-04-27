const Order = require('../models/Order');
const Cart = require('../models/Cart');
const Transaction = require('../models/Transaction');
const Product = require('../models/Product');
const User = require('../models/User');
const mongoose = require('mongoose');
const asyncHandler = require('../middleware/asyncHandler');

// Lazy-load queue to prevent crash if Redis is down
let emailQueue;
try {
  emailQueue = require('../services/queueService').emailQueue;
} catch (err) {
  console.warn('⚠️ Queue service unavailable:', err.message);
}

/**
 * Get User Order History
 */
exports.getMyOrders = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, parseInt(req.query.limit) || 10);
  const skip = (page - 1) * limit;

  const [orders, total] = await Promise.all([
    Order.find({ user_id: req.user._id })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Order.countDocuments({ user_id: req.user._id })
  ]);

  res.status(200).json({
    orders,
    pagination: { total, page, pages: Math.ceil(total / limit) }
  });
});

/**
 * Get Seller Specific Orders
 */
exports.getSellerOrders = asyncHandler(async (req, res) => {
  const sellerId = req.query.sellerId;
  if (!sellerId) return res.status(400).json({ error: "Seller ID required" });

  if (!mongoose.Types.ObjectId.isValid(sellerId)) {
    return res.status(400).json({ error: "Invalid seller ID format" });
  }

  // Find orders that contain items from this seller
  const orders = await Order.find({ "items.seller_id": sellerId })
    .sort({ createdAt: -1 })
    .lean();
  
  // Filter items in each order to only show those belonging to this seller
  const filteredOrders = orders.map(order => {
    order.items = order.items.filter(item => item.seller_id.toString() === sellerId);
    return order;
  });

  res.status(200).json(filteredOrders);
});

/**
 * Update Order Status (Seller or Admin only)
 */
exports.updateOrderStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, comment } = req.body;

  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid order ID format" });
  }

  if (!status) {
    return res.status(400).json({ error: "Status is required" });
  }

  const order = await Order.findById(id).populate('user_id', 'email name');
  if (!order) return res.status(404).json({ error: "Order not found" });

  // --- OWNERSHIP VALIDATION ---
  const isAdmin = req.user.role === 'admin' || req.user.is_admin;
  const isSeller = req.user.role === 'seller';
  
  if (!isAdmin) {
    if (!isSeller) {
      return res.status(403).json({ error: "Access denied: Buyers cannot update order status" });
    }
    
    const sellerOwnsAnItem = order.items.some(item => 
      item.seller_id.toString() === req.user._id.toString()
    );

    if (!sellerOwnsAnItem) {
      return res.status(403).json({ error: "Access denied: You do not own any products in this order" });
    }
  }

  order.status = status;
  order.timeline.push({ status, comment });
  await order.save();

  // Trigger Notification in Background
  if (emailQueue && order.user_id?.email) {
    emailQueue.add({
      type: 'STATUS_UPDATE',
      data: {
        email: order.user_id.email,
        orderId: order._id,
        status: status
      }
    }).catch(() => {});
  }

  res.status(200).json({ message: "Order status updated", order });
});

/**
 * Get Single Order Details
 */
exports.getOrderDetails = asyncHandler(async (req, res) => {
  const { id } = req.params;
  
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid order ID format" });
  }

  const order = await Order.findOne({ _id: id, user_id: req.user._id }).lean();
  if (!order) return res.status(404).json({ error: "Order not found" });
  res.status(200).json(order);
});

/**
 * Place Order (Checkout)
 */
exports.checkout = asyncHandler(async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { shipping_address, payment_method, coupon_code } = req.body;
    
    const cart = await Cart.findOne({ userId: req.user._id }).populate('items.productId');
    if (!cart || cart.items.length === 0) {
      throw new Error("Cart is empty");
    }

    let subtotal = 0;
    const orderItems = [];
    
    for (const item of cart.items) {
      const product = item.productId;
      if (!product) {
        throw new Error(`Product no longer available`);
      }
      if (product.stock < item.quantity) {
        throw new Error(`Insufficient stock for ${product.name}`);
      }
      
      subtotal += product.price * item.quantity;
      orderItems.push({
        product_id: product._id,
        seller_id: product.seller_id,
        name: product.name,
        price: product.price,
        quantity: item.quantity,
        status: 'CONFIRMED'
      });
    }

    // 🎟️ Handle Coupon Discount
    let discount_amount = 0;
    let applied_coupon = null;
    if (coupon_code) {
      const Coupon = require('../models/Coupon');
      const coupon = await Coupon.findOne({ code: coupon_code.toUpperCase(), isActive: true });
      
      if (coupon && (new Date() < coupon.expiryDate) && (subtotal >= coupon.minOrderAmount)) {
        if (!coupon.usageLimit || coupon.usedCount < coupon.usageLimit) {
          if (!coupon.usersUsed.includes(req.user._id)) {
            if (coupon.type === 'PERCENT') {
              discount_amount = (subtotal * coupon.value) / 100;
            } else {
              discount_amount = coupon.value;
            }
            // Ensure discount doesn't exceed subtotal
            discount_amount = Math.min(discount_amount, subtotal);
            applied_coupon = coupon;
          }
        }
      }
    }

    // 🚚 Calculate Delivery Fee (Free over ₹500)
    const delivery_fee = subtotal >= 500 ? 0 : 40;
    const totalAmount = subtotal - discount_amount + delivery_fee;

    const newOrder = new Order({
      user_id: req.user._id,
      items: orderItems,
      subtotal,
      discount_amount,
      coupon_code: applied_coupon ? applied_coupon.code : null,
      delivery_fee,
      total_amount: totalAmount,
      status: 'PLACED',
      payment_status: payment_method === 'COD' ? 'PENDING' : 'PAID',
      shipping_address,
      timeline: [{ status: 'PLACED', comment: 'Order placed via User Checkout' }]
    });

    await newOrder.save({ session });

    // Update Coupon count if used
    if (applied_coupon) {
      applied_coupon.usedCount += 1;
      applied_coupon.usersUsed.push(req.user._id);
      await applied_coupon.save({ session });
    }

    // Commission splitting & stock deduction
    const sellerGroups = orderItems.reduce((acc, item) => {
      const sid = item.seller_id.toString();
      if (!acc[sid]) acc[sid] = [];
      acc[sid].push(item);
      return acc;
    }, {});

    for (const [sellerId, items] of Object.entries(sellerGroups)) {
      const grossAmount = items.reduce((sum, i) => sum + (i.price * i.quantity), 0);
      const commissionAmount = grossAmount * 0.10;
      const netAmount = grossAmount - commissionAmount;

      await Transaction.create([{
        order_id: newOrder._id,
        seller_id: sellerId,
        type: 'SALE',
        gross_amount: grossAmount,
        commission_amount: commissionAmount,
        net_amount: netAmount,
        status: 'COMPLETED'
      }], { session });

      // Batch stock deduction
      const bulkOps = items.map(item => ({
        updateOne: {
          filter: { _id: item.product_id },
          update: { $inc: { stock: -item.quantity, totalSales: item.quantity } }
        }
      }));
      await Product.bulkWrite(bulkOps, { session });
    }

    cart.items = [];
    await cart.save({ session });

    await session.commitTransaction();

    // Remove abandoned cart job (non-blocking)
    if (emailQueue) {
      emailQueue.removeJobs(`abandoned-${req.user._id}`).catch(() => {});
    }

    // 📧 Offload Email to Background Queue (non-blocking)
    if (emailQueue) {
      const user = await User.findById(req.user._id).select('email').lean();
      if (user?.email) {
        emailQueue.add({
          type: 'ORDER_CONFIRMATION',
          data: { email: user.email, order: newOrder }
        }).catch(() => {});
      }
    }

    res.status(201).json({ message: "Order placed successfully", order_id: newOrder._id });

  } catch (error) {
    await session.abortTransaction();
    console.error("Checkout Error:", error.message);
    res.status(400).json({ error: error.message || "Checkout failed" });
  } finally {
    session.endSession();
  }
});

/**
 * Track recently viewed products (middleware for product detail route)
 * Uses atomic MongoDB operation instead of find-modify-save
 */
exports.trackRecentlyViewed = async (req, res, next) => {
  // Skip for unauthenticated users or missing product ID
  if (!req.user || !req.params.id) return next();
  
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return next();

  // Atomic operation: remove the product if it exists, then push to front with $slice limit
  User.updateOne(
    { _id: req.user._id },
    {
      $pull: { recently_viewed: req.params.id }
    }
  ).then(() => {
    return User.updateOne(
      { _id: req.user._id },
      {
        $push: {
          recently_viewed: {
            $each: [new mongoose.Types.ObjectId(req.params.id)],
            $position: 0,
            $slice: 5
          }
        }
      }
    );
  }).catch(() => {}); // Fire and forget — never block the response

  next();
};
