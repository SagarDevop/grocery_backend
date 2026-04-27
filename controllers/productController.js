const Product = require('../models/Product');
const User = require('../models/User');
const Order = require('../models/Order');
const mongoose = require('mongoose');
const asyncHandler = require('../middleware/asyncHandler');

/**
 * List all products
 * Query Params: page, limit, category, sort, search
 */
exports.getAllProducts = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 12));
  const skip = (page - 1) * limit;

  const query = {};
  if (req.query.category) query.category = req.query.category;
  if (req.query.search) {
    query.$text = { $search: req.query.search };
  }

  // Run count and find in parallel
  const [products, total] = await Promise.all([
    Product.find(query)
      .select('name price images category stock amount unit averageRating totalReviews')
      .sort({ created_at: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Product.countDocuments(query)
  ]);

  res.status(200).json({
    products,
    pagination: {
      total,
      page,
      pages: Math.ceil(total / limit)
    }
  });
});

/**
 * Get product by ID with seller info
 */
exports.getProductById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid product ID format" });
  }
  
  const product = await Product.findById(id)
    .populate('seller_id', 'name storeName storeCity sellerRating')
    .lean();
  
  if (!product) {
    return res.status(404).json({ error: "Product not found" });
  }

  const seller = product.seller_id;
  const formattedProduct = {
    _id: product._id,
    name: product.name,
    price: product.price,
    images: product.images,
    category: product.category,
    stock: product.stock,
    amount: product.amount,
    unit: product.unit,
    description: product.description,
    averageRating: product.averageRating,
    totalReviews: product.totalReviews,
    seller: seller ? {
      name: seller.name,
      store: seller.storeName,
      city: seller.storeCity,
      rating: seller.sellerRating
    } : null
  };

  res.status(200).json(formattedProduct);
});

/**
 * Filter products by category
 */
exports.getProductsByCategory = asyncHandler(async (req, res) => {
  const { category_name } = req.params;
  const products = await Product.find({ category: category_name })
    .select('name price images category stock amount unit averageRating totalReviews')
    .lean();

  res.status(200).json(products);
});

/**
 * Get unique categories
 */
exports.getAllCategories = asyncHandler(async (req, res) => {
  const categories = await Product.distinct("category");
  res.status(200).json(categories);
});

/**
 * Add a new product
 * Requires 'seller' role
 */
exports.addProduct = asyncHandler(async (req, res) => {
  const { seller_id, name, price, stock, amount, unit, category, images, description } = req.body;

  const requiredFields = ['seller_id', 'name', 'price', 'stock', 'amount', 'unit', 'category', 'images'];
  const missing = requiredFields.filter(field => req.body[field] === undefined || req.body[field] === '');
  if (missing.length > 0) {
    return res.status(400).json({ error: `Missing fields: ${missing.join(', ')}` });
  }

  if (!mongoose.Types.ObjectId.isValid(seller_id)) {
    return res.status(400).json({ error: "Invalid seller_id format" });
  }

  const newProduct = await Product.create({
    seller_id,
    name,
    price: parseFloat(price),
    stock: parseInt(stock),
    amount: parseFloat(amount),
    unit,
    category,
    images,
    description,
    created_at: new Date()
  });

  res.status(201).json({
    message: "Product added",
    product_id: newProduct._id.toString()
  });
});

/**
 * Get Popular Products (Best Sellers)
 * Uses total quantity sold in successful orders as a metric.
 */
exports.getPopularProducts = asyncHandler(async (req, res) => {
  // Aggregate orders to find top products
  const popularData = await Order.aggregate([
    { $match: { status: { $ne: 'CANCELLED' } } },
    { $unwind: '$items' },
    {
      $group: {
        _id: '$items.product_id',
        totalSold: { $sum: '$items.quantity' }
      }
    },
    { $sort: { totalSold: -1 } },
    { $limit: 8 }
  ]);

  const productIds = popularData.map(item => item._id);
  const products = await Product.find({ _id: { $in: productIds } })
    .select('name price images category stock amount unit averageRating totalReviews')
    .lean();

  res.status(200).json(products);
});

/**
 * Update a product
 */
exports.updateProduct = asyncHandler(async (req, res) => {
  const { id } = req.params;
  
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid product ID format" });
  }

  const updates = req.body;

  // Prevent overwriting critical fields
  delete updates._id;
  delete updates.seller_id;

  const product = await Product.findByIdAndUpdate(id, updates, { new: true, runValidators: true });
  if (!product) return res.status(404).json({ error: "Product not found" });

  res.status(200).json({ message: "Product updated", product });
});

/**
 * Delete a product
 */
exports.deleteProduct = asyncHandler(async (req, res) => {
  const { id } = req.params;
  
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({ error: "Invalid product ID format" });
  }

  const product = await Product.findByIdAndDelete(id);
  if (!product) return res.status(404).json({ error: "Product not found" });

  res.status(200).json({ message: "Product deleted" });
});
