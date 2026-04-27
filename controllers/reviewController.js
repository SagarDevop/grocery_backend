const Review = require('../models/Review');
const Product = require('../models/Product');
const User = require('../models/User');
const Order = require('../models/Order');
const mongoose = require('mongoose');
const asyncHandler = require('../middleware/asyncHandler');

/**
 * 1. Add a Review
 * Eligibility: User must have bought the product and the order status must be 'DELIVERED'.
 */
exports.addReview = asyncHandler(async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { product_id, order_id, rating, comment } = req.body;
    const user_id = req.user._id;

    // Validate rating
    const numRating = Number(rating);
    if (!Number.isInteger(numRating) || numRating < 1 || numRating > 5) {
      return res.status(400).json({ error: "Rating must be an integer between 1 and 5" });
    }

    if (!product_id || !order_id || !comment) {
      return res.status(400).json({ error: "product_id, order_id, rating, and comment are required" });
    }

    // 1. Check if order exists and belongs to user
    const order = await Order.findOne({ _id: order_id, user_id: user_id }).lean();
    if (!order) {
      return res.status(403).json({ error: "Order not found or access denied" });
    }

    // 2. Check if product is in that order and order is delivered
    const productExists = order.items.some(item => item.product_id.toString() === product_id);
    if (!productExists) {
      return res.status(400).json({ error: "Product was not part of this order" });
    }

    if (order.status !== 'DELIVERED') {
      return res.status(400).json({ error: "You can only review products after they are delivered" });
    }

    // 3. Check for existing review
    const existingReview = await Review.findOne({ user_id, product_id, order_id }).lean();
    if (existingReview) {
      return res.status(400).json({ error: "You have already reviewed this product for this order" });
    }

    // 4. Create Review
    const review = new Review({
      user_id,
      product_id,
      order_id,
      rating: numRating,
      comment
    });
    await review.save({ session });

    // 5. Recalculate product rating from all reviews (accurate aggregation)
    const ratingAgg = await Review.aggregate([
      { $match: { product_id: new mongoose.Types.ObjectId(product_id) } },
      { 
        $group: { 
          _id: null, 
          avgRating: { $avg: '$rating' }, 
          count: { $sum: 1 } 
        } 
      }
    ]).session(session);

    if (ratingAgg.length > 0) {
      await Product.findByIdAndUpdate(product_id, {
        averageRating: Math.round(ratingAgg[0].avgRating * 10) / 10,
        totalReviews: ratingAgg[0].count
      }, { session });
    }

    await session.commitTransaction();

    res.status(201).json({ success: true, message: "Review posted successfully", review });

  } catch (error) {
    await session.abortTransaction();
    console.error("Add Review Error:", error);
    res.status(500).json({ error: "Failed to post review" });
  } finally {
    session.endSession();
  }
});

/**
 * 2. Get Product Reviews
 */
exports.getProductReviews = asyncHandler(async (req, res) => {
  const { productId } = req.params;
  
  if (!mongoose.Types.ObjectId.isValid(productId)) {
    return res.status(400).json({ error: "Invalid product ID format" });
  }

  const reviews = await Review.find({ product_id: productId })
    .populate('user_id', 'name profileImage')
    .sort({ createdAt: -1 })
    .lean();

  // Calculate breakdown
  const breakdown = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  reviews.forEach(r => { breakdown[r.rating]++; });

  res.status(200).json({ reviews, breakdown });
});

/**
 * 3. Delete Review (recalculates product rating)
 */
exports.deleteReview = asyncHandler(async (req, res) => {
  const { id } = req.params;
  
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid review ID format" });
  }

  const review = await Review.findById(id);
  if (!review) return res.status(404).json({ error: "Review not found" });
  
  // Ownership check
  if (review.user_id.toString() !== req.user._id.toString() && !req.user.is_admin) {
    return res.status(403).json({ error: "Unauthorized" });
  }

  const productId = review.product_id;
  await Review.findByIdAndDelete(id);

  // Recalculate product rating after deletion
  const ratingAgg = await Review.aggregate([
    { $match: { product_id: productId } },
    { 
      $group: { 
        _id: null, 
        avgRating: { $avg: '$rating' }, 
        count: { $sum: 1 } 
      } 
    }
  ]);

  if (ratingAgg.length > 0) {
    await Product.findByIdAndUpdate(productId, {
      averageRating: Math.round(ratingAgg[0].avgRating * 10) / 10,
      totalReviews: ratingAgg[0].count
    });
  } else {
    // No reviews left — reset
    await Product.findByIdAndUpdate(productId, {
      averageRating: 0,
      totalReviews: 0
    });
  }

  res.status(200).json({ message: "Review deleted" });
});
