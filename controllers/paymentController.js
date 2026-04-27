const Razorpay = require('razorpay');
const crypto = require('crypto');
const Order = require('../models/Order');
const Transaction = require('../models/Transaction');
const Product = require('../models/Product');
const Cart = require('../models/Cart');
const mongoose = require('mongoose');
const asyncHandler = require('../middleware/asyncHandler');

// Initialize Razorpay
const razorpay = new Razorpay({
    key_id: process.env.RAZORPAY_KEY_ID,
    key_secret: process.env.RAZORPAY_KEY_SECRET,
});

/**
 * 1. Create Razorpay Order
 */
exports.createPaymentOrder = asyncHandler(async (req, res) => {
  const { amount, currency = 'INR', shipping_address, items } = req.body;

  if (!items || items.length === 0) {
    return res.status(400).json({ error: "Cannot create order with empty items" });
  }

  if (!amount || amount <= 0) {
    return res.status(400).json({ error: "Invalid amount" });
  }

  // Create the Razorpay Order
  const options = {
    amount: Math.round(amount * 100), // Razorpay expects paise
    currency,
    receipt: `receipt_${Date.now()}`,
  };

  const razorpayOrder = await razorpay.orders.create(options);

  // Calculate subtotal from items
  const subtotal = items.reduce((sum, item) => sum + (item.price * item.quantity), 0);

  // Save a PENDING order in our database to track it
  const newOrder = new Order({
    user_id: req.user._id,
    items: items.map(item => ({
      product_id: item._id,
      seller_id: item.seller_id,
      name: item.name,
      price: item.price,
      quantity: item.quantity,
      status: 'PENDING'
    })),
    subtotal,
    total_amount: amount,
    status: 'PLACED',
    payment_status: 'PENDING',
    shipping_address,
    razorpay_order_id: razorpayOrder.id,
    timeline: [{ status: 'PLACED', comment: 'Payment initiated via Razorpay' }]
  });

  await newOrder.save();

  res.status(200).json({
    success: true,
    key: process.env.RAZORPAY_KEY_ID,
    order: razorpayOrder,
    internal_order_id: newOrder._id
  });
});

/**
 * 2. Verify Razorpay Payment Signature
 */
exports.verifyPayment = asyncHandler(async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { 
      razorpay_order_id, 
      razorpay_payment_id, 
      razorpay_signature,
      internal_order_id 
    } = req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature || !internal_order_id) {
      throw new Error("Missing required payment verification fields");
    }

    // Verify HMAC Signature
    const body = razorpay_order_id + "|" + razorpay_payment_id;
    const expectedSignature = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(body.toString())
      .digest("hex");

    if (expectedSignature !== razorpay_signature) {
      throw new Error("Invalid payment signature. Potential fraud detected.");
    }

    // Update Order Status
    const order = await Order.findById(internal_order_id);
    if (!order) throw new Error("Order not found in registry");

    order.payment_status = 'PAID';
    order.razorpay_payment_id = razorpay_payment_id;
    order.razorpay_signature = razorpay_signature;
    order.timeline.push({ status: 'PAID', comment: `Payment verified via Razorpay ID: ${razorpay_payment_id}` });
    
    order.items.forEach(item => { item.status = 'CONFIRMED'; });
    await order.save({ session });

    // Handle Seller Commission Splitting (10%)
    const sellerGroups = order.items.reduce((acc, item) => {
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
        order_id: order._id,
        seller_id: sellerId,
        type: 'SALE',
        gross_amount: grossAmount,
        commission_amount: commissionAmount,
        net_amount: netAmount,
        status: 'COMPLETED',
        metadata: { razorpay_payment_id }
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

    // Clear User Cart
    await Cart.findOneAndUpdate({ userId: req.user._id }, { items: [] }, { session });

    await session.commitTransaction();

    res.status(200).json({ 
      success: true, 
      message: "Payment verified and order confirmed", 
      order_id: order._id 
    });

  } catch (error) {
    await session.abortTransaction();
    console.error("Razorpay Verification Error:", error.message);
    res.status(400).json({ error: error.message || "Payment verification failed" });
  } finally {
    session.endSession();
  }
});
