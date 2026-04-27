const User = require('../models/User');
const bcrypt = require('bcryptjs');
const asyncHandler = require('../middleware/asyncHandler');

/**
 * Get full user profile
 */
exports.getProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id)
    .select('-password')
    .populate('recently_viewed', 'name price images category stock');
  if (!user) return res.status(404).json({ error: "User not found" });
  res.status(200).json(user);
});

/**
 * Update basic profile info
 */
exports.updateProfile = asyncHandler(async (req, res) => {
  const { name, phone, profileImage } = req.body;
  
  const updateFields = {};
  if (name) updateFields.name = name;
  if (phone) updateFields.phone = phone;
  if (profileImage) updateFields.profileImage = profileImage;

  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $set: updateFields },
    { new: true, runValidators: true }
  ).select('-password');

  res.status(200).json({ message: "Profile updated successfully", user });
});

/**
 * Manage Addresses (Add/Edit/Delete/SetDefault)
 */
exports.manageAddress = asyncHandler(async (req, res) => {
  const { action, addressId, addressData } = req.body;
  
  if (!action) {
    return res.status(400).json({ error: "Action is required (ADD, UPDATE, DELETE, SET_DEFAULT)" });
  }

  const user = await User.findById(req.user._id);

  if (action === 'ADD') {
    if (addressData.isDefault) {
      user.addresses.forEach(a => a.isDefault = false);
    }
    user.addresses.push(addressData);
  } else if (action === 'UPDATE') {
    const addr = user.addresses.id(addressId);
    if (!addr) return res.status(404).json({ error: "Address not found" });
    Object.assign(addr, addressData);
    if (addressData.isDefault) {
      user.addresses.forEach(a => {
        if (a._id.toString() !== addressId) a.isDefault = false;
      });
    }
  } else if (action === 'DELETE') {
    user.addresses.pull(addressId);
  } else if (action === 'SET_DEFAULT') {
    user.addresses.forEach(a => {
      a.isDefault = a._id.toString() === addressId;
    });
  } else {
    return res.status(400).json({ error: `Unknown action: ${action}` });
  }

  await user.save();
  res.status(200).json({ message: "Address book updated", addresses: user.addresses });
});

/**
 * Change User Password
 */
exports.changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: "Current password and new password are required" });
  }

  if (newPassword.length < 6) {
    return res.status(400).json({ error: "New password must be at least 6 characters" });
  }

  const user = await User.findById(req.user._id);

  if (!user.password) {
    return res.status(400).json({ error: "Account uses Google login. Password change not available." });
  }

  const isMatch = await bcrypt.compare(currentPassword, user.password);
  if (!isMatch) return res.status(400).json({ error: "Incorrect current password" });

  user.password = await bcrypt.hash(newPassword, 10);
  await user.save();

  res.status(200).json({ message: "Password updated successfully" });
});

/**
 * Get profile by email (used for refresh)
 */
exports.getProfileByEmail = asyncHandler(async (req, res) => {
  const { email } = req.params;
  const user = await User.findOne({ email: email.toLowerCase().trim() })
    .select('-password')
    .lean();
  if (!user) {
    return res.status(404).json({ error: "User not found" });
  }
  res.status(200).json(user);
});
