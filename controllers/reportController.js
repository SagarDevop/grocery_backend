const { Parser } = require('json2csv');
const Transaction = require('../models/Transaction');
const asyncHandler = require('../middleware/asyncHandler');

exports.exportAdminReport = asyncHandler(async (req, res) => {
  const transactions = await Transaction.find()
    .populate('order_id', 'status payment_status')
    .populate('seller_id', 'storeName name')
    .sort({ createdAt: -1 })
    .lean();

  const data = transactions.map(t => ({
    Date: t.createdAt?.toISOString().split('T')[0] || 'N/A',
    OrderID: t.order_id?._id || 'N/A',
    Store: t.seller_id?.storeName || 'N/A',
    Seller: t.seller_id?.name || 'N/A',
    Type: t.type,
    GrossAmount: t.gross_amount,
    Commission: t.commission_amount,
    NetAmount: t.net_amount,
    Status: t.status
  }));

  if (data.length === 0) {
    return res.status(200).json({ message: "No transaction data to export" });
  }

  const json2csvParser = new Parser();
  const csv = json2csvParser.parse(data);

  res.header('Content-Type', 'text/csv');
  res.attachment(`admin-full-report-${Date.now()}.csv`);
  return res.send(csv);
});

exports.exportSellerReport = asyncHandler(async (req, res) => {
  const { sellerId } = req.params;
  
  const transactions = await Transaction.find({ seller_id: sellerId })
    .populate('order_id', 'status')
    .sort({ createdAt: -1 })
    .lean();

  const data = transactions.map(t => ({
    Date: t.createdAt?.toISOString().split('T')[0] || 'N/A',
    OrderID: t.order_id?._id || 'N/A',
    Type: t.type,
    GrossAmount: t.gross_amount,
    Commission: t.commission_amount,
    Earnings: t.net_amount,
    Status: t.status
  }));

  if (data.length === 0) {
    return res.status(200).json({ message: "No transaction data to export" });
  }

  const json2csvParser = new Parser();
  const csv = json2csvParser.parse(data);

  res.header('Content-Type', 'text/csv');
  res.attachment(`seller-earnings-report-${Date.now()}.csv`);
  return res.send(csv);
});
