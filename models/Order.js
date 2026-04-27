const mongoose = require('mongoose');

/**
 * Order Schema
 * Tracks the lifecycle of a marketplace order involving multiple sellers.
 */
const OrderSchema = new mongoose.Schema({
  user_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  subtotal: { type: Number, required: true },
  discount_amount: { type: Number, default: 0 },
  coupon_code: { type: String, default: null },
  delivery_fee: { type: Number, default: 0 },
  items: [
    {
      product_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
      seller_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      name: String,
      price: Number,
      quantity: Number,
      status: {
        type: String,
        enum: ['PENDING', 'CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED'],
        default: 'PENDING'
      }
    }
  ],
  total_amount: {
    type: Number,
    required: true,
  },
  status: {
    type: String,
    enum: ['PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'],
    default: 'PLACED',
    index: true,
  },
  payment_status: {
    type: String,
    enum: ['PENDING', 'PAID', 'FAILED', 'REFUNDED'],
    default: 'PENDING',
  },
  shipping_address: {
    street: String,
    city: String,
    state: String,
    zip: String,
  },
  timeline: [
    {
      status: String,
      comment: String,
      timestamp: { type: Date, default: Date.now }
    }
  ],
  razorpay_order_id: String,
  razorpay_payment_id: String,
  razorpay_signature: String
}, { timestamps: true });

// Compound indexes for frequent query patterns
OrderSchema.index({ user_id: 1, createdAt: -1 });          // My orders (sorted)
OrderSchema.index({ 'items.seller_id': 1, createdAt: -1 }); // Seller orders
OrderSchema.index({ status: 1, createdAt: -1 });             // Admin filtered views
OrderSchema.index({ razorpay_order_id: 1 }, { sparse: true }); // Payment verification (sparse: many orders won't have this)

module.exports = mongoose.model('Order', OrderSchema);
