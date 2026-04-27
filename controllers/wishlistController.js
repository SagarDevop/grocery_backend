const Wishlist = require('../models/Wishlist');
const mongoose = require('mongoose');
const asyncHandler = require('../middleware/asyncHandler');

/**
 * Get Wishlist
 */
exports.getWishlist = asyncHandler(async (req, res) => {
  let wishlist = await Wishlist.findOne({ userId: req.user._id }).populate('products');
  if (!wishlist) {
    wishlist = await Wishlist.create({ userId: req.user._id, products: [] });
  }
  res.status(200).json(wishlist);
});

/**
 * Toggle Product in Wishlist
 */
exports.toggleWishlist = asyncHandler(async (req, res) => {
  const { productId } = req.body;
  
  if (!productId || !mongoose.Types.ObjectId.isValid(productId)) {
    return res.status(400).json({ error: "Valid product ID is required" });
  }

  let wishlist = await Wishlist.findOne({ userId: req.user._id });
  
  if (!wishlist) {
    wishlist = new Wishlist({ userId: req.user._id, products: [productId] });
  } else {
    const index = wishlist.products.findIndex(p => p.toString() === productId);
    if (index > -1) {
      wishlist.products.splice(index, 1);
    } else {
      wishlist.products.push(productId);
    }
  }

  await wishlist.save();
  await wishlist.populate('products');
  res.status(200).json({ message: "Wishlist updated", wishlist });
});
